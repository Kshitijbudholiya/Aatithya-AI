import re
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from ..models import Branch, Call, InboundNumber, LiveCall, LiveCallLine, RoomReservation, TableReservation, TranscriptLine


def digits(value):
    return re.sub(r"\D", "", str(value or ""))


def tail(value):
    return digits(value)[-10:]


def resolve_branch(number):
    key = tail(number)
    if not key:
        return None
    for row in InboundNumber.objects.filter(flags="c", is_active=True).select_related("branch"):
        if tail(row.number) == key and row.branch.flags == "c":
            return row.branch
    return None


def default_branch():
    """Used when no branch can be matched from the numbers: DEFAULT_BRANCH_ID, else the only branch."""
    from . import config

    wanted = config.value("DEFAULT_BRANCH_ID", "").strip()
    if wanted.isdigit():
        found = get_branch(int(wanted))
        if found:
            return found
    rows = list(Branch.objects.filter(flags="c")[:2])
    return rows[0] if len(rows) == 1 else None


def save_recording(call_id, wav_bytes):
    from django.core.files.base import ContentFile

    call = Call.objects.filter(id=call_id).first()
    if call is None or not wav_bytes:
        return False
    call.recording.save(f"call-{call_id}.wav", ContentFile(wav_bytes), save=True)
    return True


def get_branch(branch_id):
    if not branch_id:
        return None
    return Branch.objects.filter(id=branch_id, flags="c").first()


def open_live(provider_call_id, branch, caller_number, direction="inbound"):
    now = timezone.now()
    lc, created = LiveCall.objects.get_or_create(
        provider_call_id=provider_call_id,
        defaults={
            "branch": branch, "caller_number": caller_number, "direction": direction, "state": "active",
            "language": "hi", "started_at": now, "last_activity_at": now,
        },
    )
    if not created and lc.flags != "c":
        lc.flags = "c"
        lc.save()
    return lc.id


def add_line(live_id, speaker, text, seconds, language=None, latency_ms=None):
    LiveCallLine.objects.create(live_call_id=live_id, speaker=speaker, text=text, t=round(seconds, 1))
    lc = LiveCall.objects.filter(id=live_id).first()
    if lc is None:
        return
    lc.last_utterance = text[:500]
    lc.last_activity_at = timezone.now()
    if language:
        lc.language = language[:10]
    if latency_ms:
        lc.avg_latency_ms = latency_ms if not lc.avg_latency_ms else round((lc.avg_latency_ms + latency_ms) / 2)
    lc.save()


def is_ended(live_id):
    lc = LiveCall.objects.filter(id=live_id).only("state", "flags", "call").first()
    return lc is None or lc.flags != "c" or lc.state == "ended" or lc.call_id is not None


def call_for(live_id):
    lc = LiveCall.objects.filter(id=live_id).only("call").first()
    return lc.call_id if lc else None


def link_bookings(call_id, bookings):
    if not call_id or not bookings:
        return
    rooms = [i for kind, i in bookings if kind == "room"]
    tables = [i for kind, i in bookings if kind == "table"]
    if rooms:
        RoomReservation.objects.filter(id__in=rooms).update(call_id=call_id)
    if tables:
        TableReservation.objects.filter(id__in=tables).update(call_id=call_id)
    outcome = "room_booked" if rooms else "table_booked"
    Call.objects.filter(id=call_id).update(outcome=outcome)


def finalize(live_id, ended_by="caller", reason="", status="completed", bookings=None):
    from ..views.views_ops import RATES

    with transaction.atomic():
        lc = LiveCall.objects.select_for_update().filter(id=live_id).first()
        if lc is None or lc.state == "ended" or lc.call_id:
            return None
        now = timezone.now()
        seconds = max(0, int((now - lc.started_at).total_seconds()))
        lines = list(lc.lines.filter(flags="c").order_by("t", "id"))
        total_rate = sum(RATES.values())
        cost = total_rate * seconds
        heard = any(x.speaker == "caller" for x in lines)
        test = lc.provider_call_id.startswith("web-")
        call = Call.objects.create(
            branch=lc.branch, caller_number=lc.caller_number, caller_name=lc.caller_name or "Anonymous", direction=lc.direction,
            status=status, outcome="enquiry" if heard else "abandoned", intent=lc.intent, language=lc.language,
            started_at=lc.started_at, ended_at=now, duration_sec=seconds, ended_by=ended_by[:20],
            end_reason=reason[:200], sentiment=lc.sentiment, avg_latency_ms=lc.avg_latency_ms,
            is_flagged=lc.is_flagged, tags="web-test" if test else "",
            summary=(lc.last_utterance or "")[:200],
            **{f"cost_{k}": (Decimal(cost) * v / total_rate).quantize(Decimal("0.0001")) for k, v in RATES.items()},
        )
        for x in lines:
            TranscriptLine.objects.create(call=call, speaker=x.speaker, text=x.text, t=x.t)
        lc.state, lc.ended_at, lc.call, lc.cost_so_far = "ended", now, call, Decimal(cost).quantize(Decimal("0.0001"))
        lc.save()
    link_bookings(call.id, bookings)
    return call.id
