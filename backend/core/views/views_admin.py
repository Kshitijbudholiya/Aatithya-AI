from datetime import datetime

from django.db.models import Q
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework import status
from django.http import FileResponse
from ..models import Call
from .common import ApiError, audit, body, endpoint, need

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100
NEGATIVE_SENTIMENT = -0.2


def forbidden(message):
    return Response({
        "success": False,
        "message": message,
    }, status=status.HTTP_403_FORBIDDEN)


def bad_request(message):
    return Response({
        "success": False,
        "message": message,
    }, status=status.HTTP_400_BAD_REQUEST)


def visible_calls(user):
    calls = Call.objects.filter(flags="c").select_related("branch")

    if not user.all_branches:
        calls = calls.filter(branch__in=user.branches.all())

    return calls


def parse_int(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def parse_date(value):
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def serialize_call_row(call):
    return {
        "id": call.id,
        "branch": call.branch_id,
        "branch_name": call.branch.name if call.branch else "",
        "caller_number": call.caller_number,
        "caller_name": call.caller_name,
        "status": call.status,
        "outcome": call.outcome,
        "started_at": call.started_at,
        "duration_sec": call.duration_sec,
        "sentiment": call.sentiment,
        "flagged": call.is_flagged,
        "has_recording": bool(call.recording),
        "cost": float(call.total_cost),
    }


def serialize_call_detail(call):
    transcript = [
        {"speaker": line.speaker, "text": line.text, "t": line.t}
        for line in call.transcript.filter(flags="c").order_by("t")
    ]
    rooms = [
        {
            "id": r.id,
            "guest_name": r.guest_name,
            "check_in": r.check_in.isoformat(),
            "check_out": r.check_out.isoformat(),
            "status": r.status,
        }
        for r in call.room_reservations.filter(flags="c")
    ]
    tables = [
        {
            "id": r.id,
            "guest_name": r.guest_name,
            "date": r.date.isoformat(),
            "time": r.time.strftime("%H:%M:%S"),
            "status": r.status,
        }
        for r in call.table_reservations.filter(flags="c")
    ]

    data = serialize_call_row(call)
    data.update({
        "direction": call.direction,
        "intent": call.intent,
        "language": call.language,
        "ended_at": call.ended_at,
        "ended_by": call.ended_by,
        "end_reason": call.end_reason,
        "avg_latency_ms": call.avg_latency_ms,
        "summary": call.summary,
        "notes": call.notes,
        "tags": call.tags,
        "cost_breakdown": {
            "llm": float(call.cost_llm),
            "stt": float(call.cost_stt),
            "tts": float(call.cost_tts),
            "telephony": float(call.cost_telephony),
        },
        "transcript": transcript,
        "reservations": {"rooms": rooms, "tables": tables},
    })
    return data


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def fetch_calls(request):
    user = request.user

    if not user.has_permission("calls", "view"):
        return forbidden("You do not have permission to view calls")

    params = request.query_params
    calls = visible_calls(user)

    branch = params.get("branch")
    if branch:
        branch_id = parse_int(branch, None)
        if branch_id is None:
            return bad_request("Invalid branch")
        calls = calls.filter(branch_id=branch_id)

    query = (params.get("q") or "").strip()
    if query:
        calls = calls.filter(
            Q(caller_number__icontains=query)
            | Q(caller_name__icontains=query)
            | Q(summary__icontains=query)
            | Q(tags__icontains=query)
            | Q(transcript__text__icontains=query)
        ).distinct()

    if params.get("status"):
        calls = calls.filter(status=params["status"])

    if params.get("outcome"):
        calls = calls.filter(outcome=params["outcome"])

    date_from = parse_date(params.get("from"))
    if date_from:
        calls = calls.filter(started_at__date__gte=date_from)

    date_to = parse_date(params.get("to"))
    if date_to:
        calls = calls.filter(started_at__date__lte=date_to)

    if params.get("flagged") == "1":
        calls = calls.filter(is_flagged=True)

    if params.get("sentiment") == "negative":
        calls = calls.filter(sentiment__lt=NEGATIVE_SENTIMENT)

    page_size = min(MAX_PAGE_SIZE, max(1, parse_int(params.get("page_size"), DEFAULT_PAGE_SIZE)))
    page = max(1, parse_int(params.get("page"), 1))
    count = calls.count()
    start = (page - 1) * page_size
    rows = calls.order_by("-started_at", "-id")[start:start + page_size]

    return Response({
        "success": True,
        "message": "Calls fetched successfully",
        "results": [serialize_call_row(call) for call in rows],
        "count": count,
        "page": page,
        "page_size": page_size,
    }, status=status.HTTP_200_OK)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def fetch_call_detail(request, call_id):
    user = request.user

    if not user.has_permission("calls", "view"):
        return forbidden("You do not have permission to view calls")

    call = visible_calls(user).filter(id=call_id).first()

    if call is None:
        return Response({
            "success": False,
            "message": "Call not found",
        }, status=status.HTTP_404_NOT_FOUND)

    data = serialize_call_detail(call)
    data["success"] = True
    return Response(data, status=status.HTTP_200_OK)


def call_or_404(request, call_id):
    need(request.user, "calls")
    call = visible_calls(request.user).filter(id=call_id).first()
    if call is None:
        raise ApiError("Call not found", 404)
    return call


@endpoint("POST")
def update_call(request, call_id):
    call = call_or_404(request, call_id)
    need(request.user, "calls", "edit")
    d = body(request)
    for field in ("notes", "tags"):
        if field in d:
            setattr(call, field, str(d[field] or "")[:2000])
    if "flagged" in d:
        call.is_flagged = bool(d["flagged"])
    call.save()
    audit(request.user, "call.update", f"call #{call.id}", ", ".join(d.keys()), call.branch_id)
    data = serialize_call_detail(call)
    data["success"] = True
    return Response(data, status=status.HTTP_200_OK)


@endpoint("POST")
def delete_call(request, call_id):
    call = call_or_404(request, call_id)
    need(request.user, "calls", "delete")
    call.flags = "d"
    call.save()
    audit(request.user, "call.delete", f"call #{call.id}", call.caller_number, call.branch_id)
    return {"ok": True}


@endpoint("GET")
def call_recording(request, call_id):
    call = call_or_404(request, call_id)
    if not call.recording:
        raise ApiError("This call has no recording", 404)
    try:
        handle = call.recording.open("rb")
    except (FileNotFoundError, ValueError):
        raise ApiError("The recording file is missing", 404)
    kind = "audio/wav" if call.recording.name.lower().endswith(".wav") else "audio/mpeg"
    return FileResponse(handle, content_type=kind)
