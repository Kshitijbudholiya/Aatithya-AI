from datetime import timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from ..models import (
    Branch, Call, DiningTable, InboundNumber, LiveCall, LiveCallLine, Room, RoomReservation, RoomType,
    TableReservation, TranscriptLine,
)
from .common import (
    ApiError, audit, body, branch_param, can, check_branch, endpoint, hhmmss, is_super, local, mins, need,
    paged, parse_date, parse_time, scope, to_int, to_num, allowed_ids,
)

INACTIVE_ROOM = ["cancelled", "no_show", "checked_out"]
INACTIVE_TABLE = ["cancelled", "no_show", "completed"]
KINDS = ["hotel", "restaurant", "both"]
BRANCH_STATUS = ["active", "paused", "archived"]
RATES = {"llm": Decimal("0.013"), "stt": Decimal("0.006"), "tts": Decimal("0.0085"), "telephony": Decimal("0.01")}


def phone_text(value):
    return str(value) if value else ""


def branch_dict(b):
    types = list(b.room_types.filter(flags="c"))
    numbers = b.inbound_numbers.filter(flags="c").order_by("id")
    return {
        "id": b.id, "name": b.name, "kind": b.kind, "status": b.status, "region": b.region, "city": b.city,
        "state": b.state, "address": b.address,
        "latitude": float(b.latitude) if b.latitude is not None else None,
        "longitude": float(b.longitude) if b.longitude is not None else None,
        "timezone": b.timezone, "phone": phone_text(b.phone), "contact_person": b.contact_person,
        "opening_time": hhmmss(b.opening_time), "closing_time": hhmmss(b.closing_time),
        "languages": b.languages, "inbound_numbers": ", ".join(phone_text(n.number) for n in numbers),
        "room_types": len(types), "rooms": sum(t.total_rooms for t in types),
        "tables": b.tables.filter(flags="c", is_active=True).count(),
    }


def branch_or_404(request, branch_id):
    need(request.user, "branches")
    b = Branch.objects.filter(id=branch_id, flags="c").first()
    if b is None:
        raise ApiError("Not found", 404)
    check_branch(request.user, b.id)
    return b


def apply_branch(b, d):
    for f in ["name", "region", "city", "state", "address", "timezone", "phone", "contact_person", "kind", "status", "languages"]:
        if f in d:
            setattr(b, f, d[f] if d[f] is not None else "")
    for f in ["latitude", "longitude"]:
        if f in d:
            v = d[f]
            setattr(b, f, None if v in ("", None) else round(to_num(v, f), 6))
    for f in ["opening_time", "closing_time"]:
        if f in d:
            v = d[f]
            t = parse_time(v) if v else None
            if v and t is None:
                raise ApiError(f"{f}: Enter a valid time.")
            setattr(b, f, t)
    if not str(b.name or "").strip():
        raise ApiError("name: This field cannot be blank.")
    if not str(b.city or "").strip():
        raise ApiError("city: This field cannot be blank.")
    if b.kind not in KINDS:
        raise ApiError("kind: Value is not a valid choice.")
    if b.status not in BRANCH_STATUS:
        raise ApiError("status: Value is not a valid choice.")


def sync_numbers(b, text):
    wanted = []
    for part in str(text or "").replace("\n", ",").split(","):
        part = part.strip()
        if part and part not in wanted:
            wanted.append(part)
    existing = {phone_text(n.number): n for n in b.inbound_numbers.all()}
    for num, row in existing.items():
        if num not in wanted and row.flags == "c":
            row.flags = "d"
            row.save()
    for num in wanted:
        row = existing.get(num)
        if row is not None:
            if row.flags != "c":
                row.flags = "c"
                row.save()
            continue
        other = InboundNumber.objects.filter(number=num).first()
        if other is None:
            InboundNumber.objects.create(branch=b, number=num, label="Reservations")
        elif other.flags == "c":
            raise ApiError(f"{num} is already assigned to another branch")
        else:
            other.branch, other.flags = b, "c"
            other.save()


@endpoint("GET")
def list_branches(request):
    need(request.user, "branches")
    qs = Branch.objects.filter(flags="c")
    ids = allowed_ids(request.user)
    if ids is not None:
        qs = qs.filter(id__in=ids)
    q = (request.query_params.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(name__icontains=q) | Q(city__icontains=q) | Q(state__icontains=q))
    items = list(qs.order_by("name"))
    return {"results": [branch_dict(b) for b in items], "count": len(items)}


@endpoint("POST")
def create_branch(request):
    need(request.user, "branches", "edit")
    if not is_super(request.user):
        raise ApiError("Only a Super Admin can create branches", 403)
    d = body(request)
    b = Branch(kind="both", status="active", timezone="Asia/Kolkata", languages="English, Hindi")
    apply_branch(b, d)
    try:
        with transaction.atomic():
            b.save()
            sync_numbers(b, d.get("inbound_numbers"))
    except IntegrityError:
        raise ApiError("Could not save the branch")
    audit(request.user, "branch.create", b.name, "", b)
    return branch_dict(b)


@endpoint("POST")
def update_branch(request, branch_id):
    b = branch_or_404(request, branch_id)
    need(request.user, "branches", "edit")
    d = body(request)
    apply_branch(b, d)
    try:
        with transaction.atomic():
            b.save()
            if "inbound_numbers" in d:
                sync_numbers(b, d["inbound_numbers"])
    except IntegrityError:
        raise ApiError("Could not save the branch")
    audit(request.user, "branch.update", b.name, ", ".join(d.keys()), b)
    return branch_dict(b)


@endpoint("POST")
def archive_branch(request, branch_id):
    b = branch_or_404(request, branch_id)
    need(request.user, "branches", "edit")
    if not is_super(request.user):
        raise ApiError("Only a Super Admin can delete branches", 403)
    b.status = "archived"
    b.save()
    audit(request.user, "branch.archive", b.name, "", b)
    return {"ok": True, "archived": True}


def room_type_dict(t):
    return {"id": t.id, "branch": t.branch_id, "name": t.name, "rate": float(t.rate), "total_rooms": t.total_rooms,
            "capacity": t.capacity, "description": t.description}


def table_dict(t):
    return {"id": t.id, "branch": t.branch_id, "name": t.name, "seats": t.seats, "zone": t.zone, "active": t.is_active}


def inventory_list(request, model, ser):
    need(request.user, "branches")
    qs = branch_param(request, model.objects.filter(flags="c"), request.user)
    q = (request.query_params.get("q") or "").strip()
    if q:
        qs = qs.filter(name__icontains=q)
    items = sorted(qs, key=lambda x: (x.branch_id, [int(p) if p.isdigit() else p.lower() for p in __import__("re").split(r"(\d+)", x.name)]))
    return paged(request, items, ser)


def inventory_branch(request, d, current=None):
    raw = d.get("branch", current)
    branch_id = to_int(raw)
    if not branch_id:
        raise ApiError("branch is required")
    if not Branch.objects.filter(id=branch_id, flags="c").exists():
        raise ApiError("branch: Branch does not exist")
    check_branch(request.user, branch_id)
    return branch_id


@endpoint("GET")
def list_room_types(request):
    return inventory_list(request, RoomType, room_type_dict)


def save_room_type(request, t, d):
    t.branch_id = inventory_branch(request, d, t.branch_id)
    if "name" in d:
        t.name = str(d["name"] or "").strip()
    if "description" in d:
        t.description = d["description"] or ""
    for f, cast in (("rate", float), ("total_rooms", int), ("capacity", int)):
        if f in d:
            v = to_num(d[f], f)
            if v < 0:
                raise ApiError("Values cannot be negative")
            setattr(t, f, cast(v))
    if not t.name:
        raise ApiError("name: This field cannot be blank.")
    if RoomType.objects.filter(branch_id=t.branch_id, name__iexact=t.name, flags="c").exclude(id=t.id).exists():
        raise ApiError("A room type with this name already exists in the branch")
    t.save()


@endpoint("POST")
def create_room_type(request):
    need(request.user, "branches", "edit")
    t = RoomType()
    save_room_type(request, t, body(request))
    audit(request.user, "RoomType.create", f"RoomType #{t.id}", t.name, t.branch_id)
    return room_type_dict(t)


def room_type_or_404(request, pk):
    need(request.user, "branches")
    t = RoomType.objects.filter(id=pk, flags="c").first()
    if t is None:
        raise ApiError("Not found", 404)
    check_branch(request.user, t.branch_id)
    return t


@endpoint("POST")
def update_room_type(request, pk):
    t = room_type_or_404(request, pk)
    need(request.user, "branches", "edit")
    d = body(request)
    save_room_type(request, t, d)
    audit(request.user, "RoomType.update", f"RoomType #{t.id}", ", ".join(d.keys()), t.branch_id)
    return room_type_dict(t)


@endpoint("POST")
def delete_room_type(request, pk):
    t = room_type_or_404(request, pk)
    need(request.user, "branches", "delete")
    if t.reservations.filter(flags="c").exists():
        raise ApiError("This room type has reservations and cannot be deleted", 409)
    t.flags = "d"
    t.save()
    audit(request.user, "RoomType.delete", f"RoomType #{t.id}", t.name, t.branch_id)
    return {"ok": True}


@endpoint("GET")
def list_tables(request):
    return inventory_list(request, DiningTable, table_dict)


def save_table(request, t, d):
    t.branch_id = inventory_branch(request, d, t.branch_id)
    if "name" in d:
        t.name = str(d["name"] or "").strip()
    if "zone" in d:
        t.zone = str(d["zone"] or "")
    if "active" in d:
        t.is_active = bool(d["active"])
    if "seats" in d:
        t.seats = int(to_num(d["seats"], "seats"))
    if not t.name:
        raise ApiError("name: This field cannot be blank.")
    if t.seats < 1:
        raise ApiError("seats: Must be at least 1")
    if DiningTable.objects.filter(branch_id=t.branch_id, name__iexact=t.name, flags="c").exclude(id=t.id).exists():
        raise ApiError("A table with this name already exists in the branch")
    t.save()


@endpoint("POST")
def create_table(request):
    need(request.user, "branches", "edit")
    t = DiningTable()
    save_table(request, t, body(request))
    audit(request.user, "Table.create", f"Table #{t.id}", t.name, t.branch_id)
    return table_dict(t)


def table_or_404(request, pk):
    need(request.user, "branches")
    t = DiningTable.objects.filter(id=pk, flags="c").first()
    if t is None:
        raise ApiError("Not found", 404)
    check_branch(request.user, t.branch_id)
    return t


@endpoint("POST")
def update_table(request, pk):
    t = table_or_404(request, pk)
    need(request.user, "branches", "edit")
    d = body(request)
    save_table(request, t, d)
    audit(request.user, "Table.update", f"Table #{t.id}", ", ".join(d.keys()), t.branch_id)
    return table_dict(t)


@endpoint("POST")
def delete_table(request, pk):
    t = table_or_404(request, pk)
    need(request.user, "branches", "delete")
    t.flags = "d"
    t.save()
    t.reservations.update(table=None)
    audit(request.user, "Table.delete", f"Table #{t.id}", t.name, t.branch_id)
    return {"ok": True}


def room_res_dict(r):
    return {
        "id": r.id, "branch": r.branch_id, "room_type": r.room_type_id, "room_number": r.room.number if r.room else "",
        "guest_name": r.guest_name, "phone": phone_text(r.phone), "email": r.email, "check_in": r.check_in.isoformat(),
        "check_out": r.check_out.isoformat(), "guests": r.guests, "status": r.status, "source": r.source,
        "rate": float(r.rate), "notes": r.notes, "call": r.call_id, "created_at": local(r.created_at),
        "branch_name": r.branch.name, "room_type_name": r.room_type.name, "nights": r.nights,
    }


def room_free(rt, start, end, exclude=None):
    res = list(RoomReservation.objects.filter(
        flags="c", room_type=rt, check_in__lt=end, check_out__gt=start,
    ).exclude(status__in=INACTIVE_ROOM).exclude(id=exclude))
    worst = rt.total_rooms
    d = start
    while d < end:
        used = sum(1 for r in res if r.check_in <= d < r.check_out)
        worst = min(worst, rt.total_rooms - used)
        d += timedelta(days=1)
    return worst


def room_res_or_404(request, pk):
    need(request.user, "room_res")
    r = RoomReservation.objects.filter(id=pk, flags="c").select_related("branch", "room_type", "room").first()
    if r is None:
        raise ApiError("Not found", 404)
    check_branch(request.user, r.branch_id)
    return r


def apply_room_res(request, r, d):
    for f in ["guest_name", "phone", "email", "status", "source", "notes"]:
        if f in d:
            setattr(r, f, d[f] if d[f] is not None else "")
    if "branch" in d:
        r.branch_id = to_int(d["branch"])
    if "room_type" in d:
        r.room_type_id = to_int(d["room_type"])
    if "call" in d:
        r.call_id = to_int(d["call"])
    for f in ["check_in", "check_out"]:
        if f in d:
            v = parse_date(d[f])
            if v is None:
                raise ApiError("check_in / check_out: Enter valid dates (YYYY-MM-DD).")
            setattr(r, f, v)
    if "guests" in d:
        r.guests = int(to_num(d["guests"], "guests"))
    if "rate" in d:
        r.rate = Decimal(str(to_num(d["rate"], "rate")))
    if not r.branch_id:
        raise ApiError("branch is required")
    check_branch(request.user, r.branch_id)
    if not str(r.guest_name or "").strip():
        raise ApiError("guest_name: This field cannot be blank.")
    if not r.check_in or not r.check_out:
        raise ApiError("check_in / check_out: Enter valid dates (YYYY-MM-DD).")
    if r.status not in [c[0] for c in RoomReservation.STATUS]:
        raise ApiError("status: Value is not a valid choice.")
    if r.source not in [c[0] for c in RoomReservation.SOURCE]:
        raise ApiError("source: Value is not a valid choice.")
    if r.guests < 1:
        raise ApiError("guests: Must be at least 1")
    rt = RoomType.objects.filter(id=r.room_type_id, flags="c").first()
    if rt is None:
        raise ApiError("room_type: This field cannot be null.")
    if r.check_out <= r.check_in:
        raise ApiError("Check-out must be after check-in")
    if rt.branch_id != r.branch_id:
        raise ApiError("Room type does not belong to this branch")
    if "room_number" in d:
        number = str(d["room_number"] or "").strip()
        r.room = Room.objects.filter(branch_id=r.branch_id, number=number, flags="c").first() if number else None
    if r.status not in INACTIVE_ROOM and room_free(rt, r.check_in, r.check_out, r.id) <= 0:
        raise ApiError(f"No {rt.name} rooms available for these dates", 409)
    r.save()


@endpoint("GET")
def list_room_res(request):
    need(request.user, "room_res")
    p = request.query_params
    qs = branch_param(request, RoomReservation.objects.filter(flags="c").select_related("branch", "room_type", "room"), request.user)
    if p.get("room_type"):
        qs = qs.filter(room_type_id=to_int(p["room_type"], 0))
    if p.get("source"):
        qs = qs.filter(source=p["source"])
    if p.get("status"):
        qs = qs.filter(status=p["status"])
    if parse_date(p.get("from")):
        qs = qs.filter(check_out__gte=parse_date(p["from"]))
    if parse_date(p.get("to")):
        qs = qs.filter(check_in__lte=parse_date(p["to"]))
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(guest_name__icontains=q) | Q(phone__icontains=q) | Q(room__number__icontains=q))
    return paged(request, qs.order_by("check_in", "id"), room_res_dict)


@endpoint("POST")
def create_room_res(request):
    need(request.user, "room_res", "edit")
    r = RoomReservation(status="confirmed", source="ai")
    apply_room_res(request, r, body(request))
    audit(request.user, "RoomReservation.create", f"RoomReservation #{r.id}", r.guest_name, r.branch_id)
    return room_res_dict(RoomReservation.objects.select_related("branch", "room_type", "room").get(id=r.id))


@endpoint("POST")
def update_room_res(request, pk):
    r = room_res_or_404(request, pk)
    need(request.user, "room_res", "edit")
    d = body(request)
    apply_room_res(request, r, d)
    audit(request.user, "RoomReservation.update", f"RoomReservation #{r.id}", ", ".join(d.keys()), r.branch_id)
    return room_res_dict(RoomReservation.objects.select_related("branch", "room_type", "room").get(id=r.id))


@endpoint("POST")
def delete_room_res(request, pk):
    r = room_res_or_404(request, pk)
    need(request.user, "room_res", "delete")
    r.flags = "d"
    r.save()
    audit(request.user, "RoomReservation.delete", f"RoomReservation #{r.id}", r.guest_name, r.branch_id)
    return {"ok": True}


@endpoint("GET")
def room_availability(request):
    need(request.user, "room_res")
    p = request.query_params
    start, end = parse_date(p.get("from")), parse_date(p.get("to"))
    if not start or not end:
        raise ApiError("from and to dates (YYYY-MM-DD) are required")
    if end <= start:
        raise ApiError("to must be after from")
    types = branch_param(request, RoomType.objects.filter(flags="c"), request.user).order_by("branch_id", "name")
    exclude = to_int(p.get("exclude"))
    return {"results": [
        {"room_type": t.id, "name": t.name, "branch": t.branch_id, "total": t.total_rooms,
         "free": room_free(t, start, end, exclude), "rate": float(t.rate)} for t in types
    ]}


def table_res_dict(r):
    return {
        "id": r.id, "branch": r.branch_id, "table": r.table_id, "guest_name": r.guest_name, "phone": phone_text(r.phone),
        "date": r.date.isoformat(), "time": hhmmss(r.time), "party_size": r.party_size, "duration_min": r.duration_min,
        "status": r.status, "source": r.source, "occasion": r.occasion, "notes": r.notes, "call": r.call_id,
        "created_at": local(r.created_at), "branch_name": r.branch.name, "table_name": r.table.name if r.table else "",
    }


def table_clash(table_id, date, start_time, duration, exclude=None):
    a = mins(start_time)
    others = TableReservation.objects.filter(flags="c", table_id=table_id, date=date).exclude(status__in=INACTIVE_TABLE).exclude(id=exclude)
    for o in others:
        if mins(o.time) < a + duration and mins(o.time) + o.duration_min > a:
            return o
    return None


def table_res_or_404(request, pk):
    need(request.user, "table_res")
    r = TableReservation.objects.filter(id=pk, flags="c").select_related("branch", "table").first()
    if r is None:
        raise ApiError("Not found", 404)
    check_branch(request.user, r.branch_id)
    return r


def apply_table_res(request, r, d):
    for f in ["guest_name", "phone", "status", "source", "occasion", "notes"]:
        if f in d:
            setattr(r, f, d[f] if d[f] is not None else "")
    if "branch" in d:
        r.branch_id = to_int(d["branch"])
    if "table" in d:
        r.table_id = to_int(d["table"])
    if "call" in d:
        r.call_id = to_int(d["call"])
    if "date" in d:
        r.date = parse_date(d["date"])
    if "time" in d:
        r.time = parse_time(d["time"])
    if "party_size" in d:
        r.party_size = int(to_num(d["party_size"], "party_size"))
    if "duration_min" in d:
        r.duration_min = int(to_num(d["duration_min"], "duration_min"))
    if not r.branch_id:
        raise ApiError("branch is required")
    check_branch(request.user, r.branch_id)
    if not str(r.guest_name or "").strip():
        raise ApiError("guest_name: This field cannot be blank.")
    if not r.date:
        raise ApiError("date: Enter a valid date (YYYY-MM-DD).")
    if not r.time:
        raise ApiError("time: Enter a valid time.")
    if r.status not in [c[0] for c in TableReservation.STATUS]:
        raise ApiError("status: Value is not a valid choice.")
    if r.source not in [c[0] for c in TableReservation.SOURCE]:
        raise ApiError("source: Value is not a valid choice.")
    if r.party_size < 1:
        raise ApiError("party_size: Must be at least 1")
    if r.duration_min < 15:
        raise ApiError("duration_min: Must be at least 15")
    t = None
    if r.table_id:
        t = DiningTable.objects.filter(id=r.table_id, flags="c").first()
        if t is None:
            raise ApiError("table: Table does not exist")
        if t.branch_id != r.branch_id:
            raise ApiError("Table does not belong to this branch")
        if t.seats < r.party_size:
            raise ApiError(f"{t.name} seats {t.seats}; party is {r.party_size}")
    if t and r.status not in INACTIVE_TABLE:
        o = table_clash(t.id, r.date, r.time, r.duration_min, r.id)
        if o:
            raise ApiError(f"{t.name} is already booked then ({o.guest_name})", 409)
    r.save()


@endpoint("GET")
def list_table_res(request):
    need(request.user, "table_res")
    p = request.query_params
    qs = branch_param(request, TableReservation.objects.filter(flags="c").select_related("branch", "table"), request.user)
    if p.get("table"):
        qs = qs.filter(table_id=to_int(p["table"], 0))
    if p.get("source"):
        qs = qs.filter(source=p["source"])
    if p.get("status"):
        qs = qs.filter(status=p["status"])
    if parse_date(p.get("from")):
        qs = qs.filter(date__gte=parse_date(p["from"]))
    if parse_date(p.get("to")):
        qs = qs.filter(date__lte=parse_date(p["to"]))
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(guest_name__icontains=q) | Q(phone__icontains=q) | Q(occasion__icontains=q))
    return paged(request, qs.order_by("date", "time", "id"), table_res_dict)


@endpoint("POST")
def create_table_res(request):
    need(request.user, "table_res", "edit")
    r = TableReservation(status="confirmed", source="ai", party_size=2, duration_min=90)
    apply_table_res(request, r, body(request))
    audit(request.user, "TableReservation.create", f"TableReservation #{r.id}", r.guest_name, r.branch_id)
    return table_res_dict(TableReservation.objects.select_related("branch", "table").get(id=r.id))


@endpoint("POST")
def update_table_res(request, pk):
    r = table_res_or_404(request, pk)
    need(request.user, "table_res", "edit")
    d = body(request)
    apply_table_res(request, r, d)
    audit(request.user, "TableReservation.update", f"TableReservation #{r.id}", ", ".join(d.keys()), r.branch_id)
    return table_res_dict(TableReservation.objects.select_related("branch", "table").get(id=r.id))


@endpoint("POST")
def delete_table_res(request, pk):
    r = table_res_or_404(request, pk)
    need(request.user, "table_res", "delete")
    r.flags = "d"
    r.save()
    audit(request.user, "TableReservation.delete", f"TableReservation #{r.id}", r.guest_name, r.branch_id)
    return {"ok": True}


@endpoint("POST")
def move_table_res(request, pk):
    need(request.user, "table_res", "edit")
    r = table_res_or_404(request, pk)
    d = body(request)
    date = parse_date(d.get("date")) if "date" in d else r.date
    time = parse_time(d.get("time")) if "time" in d else r.time
    table_id = (to_int(d.get("table")) if d.get("table") else None) if "table" in d else r.table_id
    if not date or not time:
        raise ApiError("Invalid date or time")
    if table_id:
        t = DiningTable.objects.filter(id=table_id, flags="c").first()
        if t is None or t.branch_id != r.branch_id:
            raise ApiError("Table does not belong to this branch")
        o = table_clash(table_id, date, time, r.duration_min, r.id)
        if o:
            raise ApiError(f"Table is already booked at that time ({o.guest_name})", 409)
    r.date, r.time, r.table_id = date, time, table_id
    r.save()
    audit(request.user, "TableReservation.move", f"#{r.id}", f"{date} {time}", r.branch_id)
    return table_res_dict(TableReservation.objects.select_related("branch", "table").get(id=r.id))


@endpoint("GET")
def table_availability(request):
    need(request.user, "table_res")
    p = request.query_params
    branch_id = to_int(p.get("branch"))
    date, time = parse_date(p.get("date")), parse_time(p.get("time"))
    if not branch_id or not date or not time:
        raise ApiError("branch, date and time are required")
    check_branch(request.user, branch_id)
    party, dur = to_int(p.get("party"), 1), to_int(p.get("duration"), 90)
    exclude = to_int(p.get("exclude"))
    a = mins(time)
    busy = set()
    for r in TableReservation.objects.filter(flags="c", branch_id=branch_id, date=date, table__isnull=False).exclude(status__in=INACTIVE_TABLE).exclude(id=exclude):
        if mins(r.time) < a + dur and mins(r.time) + r.duration_min > a:
            busy.add(r.table_id)
    tables = DiningTable.objects.filter(flags="c", branch_id=branch_id, is_active=True)
    rows = sorted(tables, key=lambda t: [int(x) if x.isdigit() else x.lower() for x in __import__("re").split(r"(\d+)", t.name)])
    return {"results": [{"table": t.id, "name": t.name, "seats": t.seats, "zone": t.zone, "free": t.id not in busy, "fits": t.seats >= party} for t in rows]}


def live_cost(lc, seconds):
    if lc.cost_so_far and lc.cost_so_far > 0:
        return lc.cost_so_far
    return sum(RATES.values()) * seconds


def live_dict(lc):
    seconds = lc.duration_sec
    lines = lc.lines.filter(flags="c").order_by("t")
    shown = [{"speaker": x.speaker, "text": x.text, "t": x.t} for x in lines]
    state = lc.state
    cost = float(round(live_cost(lc, seconds), 4))
    return {
        "id": lc.id, "branch": lc.branch_id, "branch_name": lc.branch.name if lc.branch else "",
        "caller_number": lc.caller_number, "caller_name": lc.caller_name, "direction": lc.direction,
        "started_at": local(lc.started_at), "ended_at": local(lc.ended_at), "duration_sec": seconds,
        "status": "live", "state": state, "outcome": "", "intent": lc.intent, "language": lc.language,
        "sentiment": lc.sentiment, "cost": cost, "avg_latency_ms": lc.avg_latency_ms, "tags": "", "flagged": lc.is_flagged,
        "has_recording": False, "summary": "", "notes": "", "ended_by": "", "end_reason": "",
        "cost_breakdown": {k: float(round(v * seconds, 4)) for k, v in RATES.items()},
        "transcript": shown, "reservations": {"rooms": [], "tables": []},
    }


def live_open(user):
    return scope(LiveCall.objects.filter(flags="c").exclude(state="ended").select_related("branch"), user)


@endpoint("GET")
def list_live(request):
    need(request.user, "live")
    qs = branch_param(request, live_open(request.user), request.user).order_by("started_at")
    rows = [live_dict(x) for x in qs]
    return {"results": rows, "active": len(rows), "capacity": 20,
            "can_listen": can(request.user, "live", "listen"), "can_end": can(request.user, "live", "end")}


def live_or_404(request, pk):
    lc = live_open(request.user).filter(id=pk).first()
    if lc is None:
        raise ApiError("This call is not live (it may have already ended)", 404)
    return lc


@endpoint("POST")
def end_live(request, pk):
    need(request.user, "live", "end")
    lc = live_or_404(request, pk)
    d = body(request)
    reason = str(d.get("reason") or "").strip()
    if not reason:
        raise ApiError("Please give a reason for ending the call")
    now = timezone.now()
    seconds = lc.duration_sec
    if d.get("play_closing"):
        from ..services import agent_config

        closing = agent_config.render(agent_config.published()["closing"], branch=lc.branch.name if lc.branch else "",
                                      hotel=agent_config.organization()["name"])
        LiveCallLine.objects.create(live_call=lc, speaker="agent", text=closing, t=seconds)
    lines = list(lc.lines.filter(flags="c").order_by("t"))
    cost = live_cost(lc, seconds)
    total_rate = sum(RATES.values())
    with transaction.atomic():
        call = Call.objects.create(
            branch=lc.branch, caller_number=lc.caller_number, caller_name=lc.caller_name, direction=lc.direction,
            status="completed", outcome="abandoned", intent=lc.intent, language=lc.language, started_at=lc.started_at,
            ended_at=now, duration_sec=seconds, ended_by=request.user.email, end_reason=reason[:200],
            sentiment=lc.sentiment, avg_latency_ms=lc.avg_latency_ms, is_flagged=lc.is_flagged,
            summary=f"Ended by {request.user.email}: {reason[:150]}",
            **{f"cost_{k}": (Decimal(cost) * v / total_rate).quantize(Decimal("0.0001")) for k, v in RATES.items()},
        )
        for x in lines:
            TranscriptLine.objects.create(call=call, speaker=x.speaker, text=x.text, t=x.t)
        lc.state, lc.ended_at, lc.call, lc.end_requested_by = "ended", now, call, request.user
        lc.save()
    audit(request.user, "live.end", f"call #{lc.id}", reason, lc.branch_id)
    return {"ok": True, "call_id": call.id}


@endpoint("POST")
def listen_live(request, pk):
    need(request.user, "live", "listen")
    lc = live_or_404(request, pk)
    lc.monitored_by = request.user
    lc.save()
    audit(request.user, "live.listen", f"call #{lc.id}", "", lc.branch_id)
    return {"stream": "ws", "call_id": lc.id, "one_way": True}
