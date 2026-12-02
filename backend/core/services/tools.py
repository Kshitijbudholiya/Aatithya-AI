import logging
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.db import transaction

from ..models import DiningTable, LiveCall, RoomReservation, RoomType, TableReservation
from . import config

log = logging.getLogger("tools")

MAX_NIGHTS = 30
ANONYMOUS = "Anonymous"
PLACEHOLDER_NAMES = {"anonymous", "anon", "unknown", "guest", "none", "na", "n/a", "no name", "customer", "अनाम", "अज्ञात", "गेस्ट"}
ALTERNATIVE_OFFSETS = (-60, 30, 60, -30, 90, 120)


@dataclass
class ToolContext:
    branch_id: int = None
    caller_number: str = ""
    call_id: str = ""
    caller_name: str = ""
    declined: bool = False
    bookings: list = field(default_factory=list)
    end_requested: bool = False
    end_reason: str = ""
    timezone: str = ""
    rules: dict = field(default_factory=dict)


def now_local(ctx=None):
    name = (ctx.timezone if ctx else "") or config.value("TIMEZONE", "Asia/Kolkata")
    try:
        zone = ZoneInfo(name)
    except Exception:
        zone = ZoneInfo("Asia/Kolkata")
    return datetime.now(zone)


def clock_text(ctx=None):
    return now_local(ctx).strftime("%A, %Y-%m-%d %H:%M")


def _limit(ctx, key):
    try:
        return int(ctx.rules.get(key) or 0)
    except (TypeError, ValueError):
        return 0


def digits(value):
    return re.sub(r"\D", "", str(value or ""))


def normalize_phone(value):
    text = str(value or "").strip()
    d = digits(text)
    if not d:
        return ""
    if text.startswith("+"):
        return "+" + d
    if len(d) == 10:
        return "+91" + d
    if len(d) == 11 and d[0] == "0":
        return "+91" + d[1:]
    if len(d) == 12 and d[:2] == "91":
        return "+" + d
    return ""


def tail(value):
    return digits(value)[-10:]


def _date(value):
    try:
        return datetime.strptime(str(value).strip(), "%Y-%m-%d").date()
    except ValueError:
        return None


def _time(value):
    text = str(value or "").strip()
    for fmt in ("%H:%M", "%H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).time()
        except ValueError:
            continue
    return None


def _minutes(t):
    return t.hour * 60 + t.minute


def _ops():
    from ..views import views_ops

    return views_ops


def real_name(value):
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if len(text) < 2 or text.lower() in PLACEHOLDER_NAMES:
        return ""
    return text[:150]


def _remember_name(ctx, name):
    ctx.caller_name = name
    ctx.declined = name == ANONYMOUS
    if ctx.call_id:
        LiveCall.objects.filter(provider_call_id=ctx.call_id).update(caller_name=name)


def profile_text(ctx):
    if ctx.caller_name and not ctx.declined:
        return f"Caller name: {ctx.caller_name}. Use it naturally in conversation and pass it to tools."
    if ctx.declined:
        return (
            "The caller declined to share personal details and is recorded as Anonymous. Do not ask again. "
            "Only if they want to book a room or table must you collect their real name and phone number."
        )
    return "The caller's name is not known yet. Once their purpose is clear, politely ask for their name."


def _booking_person(args, ctx):
    name = real_name(args.get("guest_name")) or (real_name(ctx.caller_name) if not ctx.declined else "")
    if not name:
        return None, None, {"error": "A booking needs the guest's real name. Ask for it; bookings cannot be anonymous."}
    phone = normalize_phone(args.get("phone")) or normalize_phone(ctx.caller_number)
    if not phone:
        return None, None, {"error": "A booking needs a valid contact phone number. Ask the caller for it."}
    if name != ctx.caller_name:
        _remember_name(ctx, name)
    return name, phone, None


def save_caller_name(args, ctx):
    name = real_name(args.get("name"))
    if not name:
        return {"error": "That is not a usable name. Ask the caller again."}
    _remember_name(ctx, name)
    return {"saved": True, "name": name}


def decline_details(args, ctx):
    _remember_name(ctx, ANONYMOUS)
    return {"recorded_as": ANONYMOUS, "note": "Continue helping without asking for personal details again."}


def _need_branch(ctx):
    if not ctx.branch_id:
        return {"error": "The branch for this call is not known, so bookings cannot be checked or made."}
    return None


def _room_dates(args, ctx):
    start, end = _date(args.get("check_in")), _date(args.get("check_out"))
    if not start or not end:
        return None, None, {"error": "check_in and check_out must be dates in YYYY-MM-DD format."}
    today = now_local(ctx).date()
    if start < today:
        return None, None, {"error": "check_in is in the past."}
    ahead = _limit(ctx, "max_advance_days")
    if ahead and (start - today).days > ahead:
        return None, None, {"error": f"Bookings can only be made up to {ahead} days ahead."}
    if end <= start:
        return None, None, {"error": "check_out must be after check_in."}
    if (end - start).days > MAX_NIGHTS:
        return None, None, {"error": f"Stays longer than {MAX_NIGHTS} nights need a human staff member."}
    return start, end, None


def check_room_availability(args, ctx):
    bad = _need_branch(ctx)
    if bad:
        return bad
    start, end, bad = _room_dates(args, ctx)
    if bad:
        return bad
    guests = max(1, int(args.get("guests") or 1))
    ops = _ops()
    rows = []
    for t in RoomType.objects.filter(flags="c", branch_id=ctx.branch_id).order_by("rate", "name"):
        rows.append({
            "room_type": t.name, "rate_per_night": float(t.rate), "capacity": t.capacity,
            "rooms_free": max(0, ops.room_free(t, start, end)), "fits_guests": t.capacity >= guests,
            "description": (t.description or "")[:120],
        })
    return {"check_in": start.isoformat(), "check_out": end.isoformat(), "nights": (end - start).days, "options": rows}


def _find_room_type(branch_id, name):
    text = str(name or "").strip()
    if not text:
        return None
    qs = RoomType.objects.filter(flags="c", branch_id=branch_id)
    return qs.filter(name__iexact=text).first() or qs.filter(name__icontains=text).first()


def book_room(args, ctx):
    bad = _need_branch(ctx)
    if bad:
        return bad
    start, end, bad = _room_dates(args, ctx)
    if bad:
        return bad
    guest, phone, bad = _booking_person(args, ctx)
    if bad:
        return bad
    if not args.get("guests"):
        return {"error": "Ask how many guests will stay before booking."}
    rt = _find_room_type(ctx.branch_id, args.get("room_type"))
    if rt is None:
        return {"error": "That room type does not exist at this branch. Check availability first."}
    guests = max(1, int(args.get("guests") or 1))
    if guests > rt.capacity:
        return {"error": f"{rt.name} holds at most {rt.capacity} guests."}
    nights = (end - start).days
    with transaction.atomic():
        if _ops().room_free(rt, start, end) <= 0:
            return {"booked": False, "error": f"No {rt.name} rooms are free for these dates."}
        r = RoomReservation.objects.create(
            branch_id=ctx.branch_id, room_type=rt, guest_name=guest[:150], phone=phone,
            email=str(args.get("email") or "").strip()[:254], check_in=start, check_out=end, guests=guests,
            rate=rt.rate, status="confirmed", source="ai", notes=str(args.get("notes") or "")[:500],
        )
    ctx.bookings.append(("room", r.id))
    return {
        "booked": True, "reference": f"R{r.id}", "room_type": rt.name, "check_in": start.isoformat(),
        "check_out": end.isoformat(), "nights": nights, "guests": guests,
        "rate_per_night": float(rt.rate), "total": float(rt.rate * nights),
    }


def _table_args(args, ctx):
    date, at = _date(args.get("date")), _time(args.get("time"))
    if not date or not at:
        return None, None, None, None, {"error": "date must be YYYY-MM-DD and time must be 24-hour HH:MM."}
    today = now_local(ctx).date()
    if date < today:
        return None, None, None, None, {"error": "The date is in the past."}
    ahead = _limit(ctx, "max_advance_days")
    if ahead and (date - today).days > ahead:
        return None, None, None, None, {"error": f"Bookings can only be made up to {ahead} days ahead."}
    party = max(1, int(args.get("party_size") or 1))
    biggest = _limit(ctx, "max_party_size")
    if biggest and party > biggest:
        return None, None, None, None, {"error": f"Tables for more than {biggest} guests cannot be booked by phone. Offer to take a message for the staff."}
    duration = max(15, int(args.get("duration_min") or 90))
    return date, at, party, duration, None


def _free_tables(branch_id, date, at, party, duration):
    start = _minutes(at)
    busy = set()
    qs = TableReservation.objects.filter(flags="c", branch_id=branch_id, date=date, table__isnull=False)
    for r in qs.exclude(status__in=_ops().INACTIVE_TABLE):
        if _minutes(r.time) < start + duration and _minutes(r.time) + r.duration_min > start:
            busy.add(r.table_id)
    tables = DiningTable.objects.filter(flags="c", branch_id=branch_id, is_active=True, seats__gte=party)
    return [t for t in tables.order_by("seats", "name") if t.id not in busy]


def check_table_availability(args, ctx):
    bad = _need_branch(ctx)
    if bad:
        return bad
    date, at, party, duration, bad = _table_args(args, ctx)
    if bad:
        return bad
    free = _free_tables(ctx.branch_id, date, at, party, duration)
    if free:
        return {
            "available": True, "date": date.isoformat(), "time": at.strftime("%H:%M"), "party_size": party,
            "tables_free": len(free), "zones": sorted({t.zone for t in free if t.zone}),
        }
    alternatives = []
    base = _minutes(at)
    for offset in ALTERNATIVE_OFFSETS:
        m = base + offset
        if m < 0 or m >= 24 * 60:
            continue
        slot = (datetime.min + timedelta(minutes=m)).time()
        if _free_tables(ctx.branch_id, date, slot, party, duration):
            alternatives.append(slot.strftime("%H:%M"))
        if len(alternatives) == 3:
            break
    return {"available": False, "date": date.isoformat(), "time": at.strftime("%H:%M"), "party_size": party,
            "alternative_times": sorted(alternatives)}


def book_table(args, ctx):
    bad = _need_branch(ctx)
    if bad:
        return bad
    date, at, party, duration, bad = _table_args(args, ctx)
    if bad:
        return bad
    guest, phone, bad = _booking_person(args, ctx)
    if bad:
        return bad
    if not args.get("party_size"):
        return {"error": "Ask how many people the table is for before booking."}
    zone = str(args.get("zone") or "").strip().lower()
    with transaction.atomic():
        free = _free_tables(ctx.branch_id, date, at, party, duration)
        if not free:
            return {"booked": False, "error": "No table is free at that time."}
        matched = [t for t in free if zone and zone in (t.zone or "").lower()]
        table = (matched or free)[0]
        r = TableReservation.objects.create(
            branch_id=ctx.branch_id, table=table, guest_name=guest[:150], phone=phone, date=date, time=at,
            party_size=party, duration_min=duration, occasion=str(args.get("occasion") or "")[:100],
            status="confirmed", source="ai", notes=str(args.get("notes") or "")[:500],
        )
    ctx.bookings.append(("table", r.id))
    return {
        "booked": True, "reference": f"T{r.id}", "date": date.isoformat(), "time": at.strftime("%H:%M"),
        "party_size": party, "zone": table.zone, "zone_matched": bool(matched) if zone else None,
    }


def find_bookings(args, ctx):
    key = tail(args.get("phone")) or tail(ctx.caller_number)
    if len(key) < 6:
        return {"error": "Ask the caller for the phone number the booking was made with."}
    ops = _ops()
    today = now_local(ctx).date()
    rooms = RoomReservation.objects.filter(
        flags="c", phone__icontains=key, check_out__gte=today).exclude(status__in=ops.INACTIVE_ROOM)
    tables = TableReservation.objects.filter(
        flags="c", phone__icontains=key, date__gte=today).exclude(status__in=ops.INACTIVE_TABLE)
    return {
        "rooms": [{"reference": f"R{r.id}", "guest": r.guest_name, "room_type": r.room_type.name,
                   "check_in": r.check_in.isoformat(), "check_out": r.check_out.isoformat(), "status": r.status}
                  for r in rooms.select_related("room_type").order_by("check_in")[:5]],
        "tables": [{"reference": f"T{r.id}", "guest": r.guest_name, "date": r.date.isoformat(),
                    "time": r.time.strftime("%H:%M"), "party_size": r.party_size, "status": r.status}
                   for r in tables.order_by("date", "time")[:5]],
    }


def cancel_booking(args, ctx):
    ref = str(args.get("reference") or "").strip().upper()
    match = re.fullmatch(r"([RT])\s*-?\s*(\d+)", ref)
    if not match:
        return {"error": "reference must look like R12 or T7."}
    key = tail(args.get("phone")) or tail(ctx.caller_number)
    if len(key) < 6:
        return {"error": "Ask the caller for the phone number the booking was made with."}
    model = RoomReservation if match.group(1) == "R" else TableReservation
    r = model.objects.filter(id=int(match.group(2)), flags="c").first()
    if r is None or tail(r.phone) != key:
        return {"cancelled": False, "error": "No booking with that reference matches this phone number."}
    if ctx.branch_id and r.branch_id != ctx.branch_id:
        return {"cancelled": False, "error": "That booking belongs to a different branch."}
    if r.status == "cancelled":
        return {"cancelled": True, "reference": ref, "note": "Already cancelled."}
    r.status = "cancelled"
    r.save()
    return {"cancelled": True, "reference": ref}


def end_call(args, ctx):
    ctx.end_requested = True
    ctx.end_reason = str(args.get("reason") or "Caller finished")[:200]
    return {"ok": True, "note": "The call is ending. The system plays the closing line itself; do not write any reply."}


HANDLERS = {
    "save_caller_name": save_caller_name,
    "decline_details": decline_details,
    "check_room_availability": check_room_availability,
    "book_room": book_room,
    "check_table_availability": check_table_availability,
    "book_table": book_table,
    "find_bookings": find_bookings,
    "cancel_booking": cancel_booking,
    "end_call": end_call,
}


def _spec(name, description, properties, required):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": properties, "required": required},
    }}


_S = {"type": "string"}
_I = {"type": "integer"}

SPECS = [
    _spec(
        "save_caller_name",
        "Record the caller's name as soon as they tell you. Call it every time they give or correct their name.",
        {"name": _S},
        ["name"],
    ),
    _spec(
        "decline_details",
        "Call when the caller refuses to share their name or personal details. They are then recorded as Anonymous.",
        {},
        [],
    ),
    _spec(
        "check_room_availability",
        "Check which room types are free for a stay at the caller's branch. Use before quoting availability or prices.",
        {"check_in": {**_S, "description": "YYYY-MM-DD"}, "check_out": {**_S, "description": "YYYY-MM-DD"},
         "guests": _I},
        ["check_in", "check_out"],
    ),
    _spec(
        "book_room",
        "Create a confirmed room reservation. Call only after the caller has given and confirmed room type, dates, guests, their real name and phone number. Anonymous bookings are not allowed.",
        {"room_type": _S, "check_in": {**_S, "description": "YYYY-MM-DD"},
         "check_out": {**_S, "description": "YYYY-MM-DD"}, "guests": _I, "guest_name": _S,
         "phone": {**_S, "description": "Only if different from the caller's number"}, "email": _S, "notes": _S},
        ["room_type", "check_in", "check_out", "guests", "guest_name"],
    ),
    _spec(
        "check_table_availability",
        "Check whether a restaurant table is free at a date and time for a party. Returns nearby times when full.",
        {"date": {**_S, "description": "YYYY-MM-DD"}, "time": {**_S, "description": "24-hour HH:MM"},
         "party_size": _I, "duration_min": _I},
        ["date", "time", "party_size"],
    ),
    _spec(
        "book_table",
        "Create a confirmed table reservation. Call only after the caller has given and confirmed date, time, party size, their real name and phone number. Anonymous bookings are not allowed.",
        {"date": {**_S, "description": "YYYY-MM-DD"}, "time": {**_S, "description": "24-hour HH:MM"},
         "party_size": _I, "guest_name": _S, "zone": {**_S, "description": "indoor, outdoor or private, if asked"},
         "occasion": _S, "notes": _S, "phone": _S},
        ["date", "time", "party_size", "guest_name"],
    ),
    _spec(
        "find_bookings",
        "List the caller's upcoming room and table bookings by phone number. Defaults to the number they called from.",
        {"phone": _S},
        [],
    ),
    _spec(
        "cancel_booking",
        "Cancel a booking after the caller clearly asks for it. The phone number must match the booking.",
        {"reference": {**_S, "description": "Like R12 for a room or T7 for a table"}, "phone": _S},
        ["reference"],
    ),
    _spec(
        "end_call",
        "End the phone call. Use only when the caller clearly says they are done or asks to hang up.",
        {"reason": _S},
        [],
    ),
]


GATES = {"book_room": "allow_book_room", "book_table": "allow_book_table", "cancel_booking": "allow_cancel"}


def enabled(name, rules):
    key = GATES.get(name)
    return not key or rules.get(key, True) is not False


def specs_for(rules):
    return [spec for spec in SPECS if enabled(spec["function"]["name"], rules or {})]


def run(name, args, ctx):
    handler = HANDLERS.get(name)
    if handler is None:
        return {"error": f"Unknown tool {name}"}
    if not enabled(name, ctx.rules):
        return {"error": "This action is switched off on this line. Offer to take the caller's details for the staff."}
    try:
        return handler(args if isinstance(args, dict) else {}, ctx)
    except Exception as exc:
        log.exception("Tool %s failed", name)
        return {"error": f"{name} failed: {exc.__class__.__name__}"}
