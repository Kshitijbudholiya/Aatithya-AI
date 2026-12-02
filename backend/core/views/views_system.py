import io
import random
import zipfile
from collections import Counter
from datetime import timedelta
from decimal import Decimal
from xml.sax.saxutils import escape

from django.contrib.auth.hashers import check_password, make_password
from django.db import IntegrityError
from django.db.models import Q
from django.http import HttpResponse
from django.utils import timezone

from ..models import (
    AuditLog, Branch, Call, DiningTable, Role, RoomReservation, RoomType, ServiceHealthCheck, ServiceProvider,
    TableReservation, User,
)
from .common import (
    ApiError, allowed_ids, audit, body, branch_param, day_range, endpoint, is_super, local, mins, money, need, paged,
    parse_date, pct, to_int, today,
)
from .views import user_payload
from .views_ops import INACTIVE_ROOM, INACTIVE_TABLE

OUTCOME_LABELS = {
    "room_booked": "Room booked", "table_booked": "Table booked", "cancelled": "Cancelled", "rescheduled": "Rescheduled",
    "enquiry": "Enquiry", "transferred": "Transferred to human", "escalated": "Transferred to human",
    "abandoned": "Abandoned", "": "Pending",
}
MAX_DAYS = 366


def parse_range(p):
    t = today()
    r = p.get("range") or "7d"
    if r == "today":
        return t, t
    if r == "7d":
        return t - timedelta(days=6), t
    if r == "30d":
        return t - timedelta(days=29), t
    if r == "custom":
        a, b = parse_date(p.get("from")), parse_date(p.get("to"))
        if not a or not b:
            raise ApiError("Custom range needs from and to dates (YYYY-MM-DD)")
        if b < a:
            raise ApiError("The end date must be on or after the start date")
        if (b - a).days >= MAX_DAYS:
            raise ApiError(f"Custom range cannot exceed {MAX_DAYS} days")
        return a, b
    raise ApiError("range must be today, 7d, 30d or custom")


def ldate(dt):
    return timezone.localtime(dt).date()


def in_range(d, a, b):
    return a <= d <= b


def call_cost(c):
    return float(c.cost_llm + c.cost_stt + c.cost_tts + c.cost_telephony)


def build_report(request, start, end):
    user = request.user
    calls_all = list(branch_param(request, Call.objects.filter(flags="c").select_related("branch"), user))
    rooms = list(branch_param(request, RoomReservation.objects.filter(flags="c").select_related("branch", "room_type"), user))
    tables = list(branch_param(request, TableReservation.objects.filter(flags="c").select_related("branch", "table"), user))

    calls = [c for c in calls_all if in_range(ldate(c.started_at), start, end)]
    rooms_created = [r for r in rooms if in_range(ldate(r.created_at), start, end)]
    tables_created = [r for r in tables if in_range(ldate(r.created_at), start, end)]

    def cancelled(xs, a, b):
        return [r for r in xs if r.status == "cancelled" and in_range(ldate(r.updated_at), a, b)]

    room_cancel, table_cancel = cancelled(rooms, start, end), cancelled(tables, start, end)
    answered = [c for c in calls if c.status == "completed"]
    cost = sum(call_cost(c) for c in calls)
    bookings = sum(1 for c in calls if c.outcome in ("room_booked", "table_booked"))
    transferred = sum(1 for c in answered if c.outcome in ("transferred", "escalated"))
    lat = [c.avg_latency_ms for c in answered if c.avg_latency_ms]
    sent = [c.sentiment for c in answered]
    kpis = {
        "total_calls": len(calls), "answered": len(answered),
        "missed": sum(1 for c in calls if c.status == "missed"), "failed": sum(1 for c in calls if c.status == "failed"),
        "avg_duration_sec": round(sum(c.duration_sec for c in answered) / len(answered)) if answered else 0,
        "total_cost": money(cost), "cost_per_call": money(cost / len(calls)) if calls else 0,
        "cost_per_booking": money(cost / bookings) if bookings else 0,
        "room_reservations": len(rooms_created), "table_reservations": len(tables_created),
        "cancellations": len(room_cancel) + len(table_cancel),
        "reschedules": sum(1 for c in calls if c.outcome == "rescheduled"),
        "automation_rate": pct(len(answered) - transferred, len(answered)), "escalation_rate": pct(transferred, len(answered)),
        "avg_latency_ms": round(sum(lat) / len(lat)) if lat else 0,
        "avg_sentiment": money(sum(sent) / len(sent)) if sent else 0, "ai_bookings": bookings,
    }

    days = day_range(start, end)
    by_day = {d: {"date": d.isoformat(), "total": 0, "answered": 0, "missed": 0} for d in days}
    cost_day = {d: {"date": d.isoformat(), "llm": 0.0, "stt": 0.0, "tts": 0.0, "telephony": 0.0} for d in days}
    heat = [[0] * 24 for _ in range(7)]
    outcomes, intents = [], []
    for c in calls:
        local_dt = timezone.localtime(c.started_at)
        d = local_dt.date()
        row = by_day[d]
        row["total"] += 1
        if c.status == "completed":
            row["answered"] += 1
            outcomes.append(c.outcome or "enquiry")
        elif c.status == "missed":
            row["missed"] += 1
        heat[local_dt.weekday()][local_dt.hour] += 1
        cd = cost_day[d]
        cd["llm"] += float(c.cost_llm)
        cd["stt"] += float(c.cost_stt)
        cd["tts"] += float(c.cost_tts)
        cd["telephony"] += float(c.cost_telephony)
        if c.intent:
            intents.append(c.intent)
    for cd in cost_day.values():
        for k in ("llm", "stt", "tts", "telephony"):
            cd[k] = money(cd[k])

    per = {}

    def pb(branch):
        name = branch.name if branch else "Unassigned"
        return per.setdefault(name, {"rooms": 0, "tables": 0, "cancellations": 0, "calls": 0, "cost": 0.0})

    for r in rooms_created:
        pb(r.branch)["rooms"] += 1
    for r in tables_created:
        pb(r.branch)["tables"] += 1
    for c in calls:
        if c.branch:
            p = pb(c.branch)
            p["calls"] += 1
            p["cost"] = money(p["cost"] + call_cost(c))
    for r in room_cancel + table_cancel:
        pb(r.branch)["cancellations"] += 1

    types = list(branch_param(request, RoomType.objects.filter(flags="c").select_related("branch"), user))
    total_rooms = sum(t.total_rooms for t in types)
    stays = [r for r in rooms if r.check_in <= end and r.check_out > start and r.status not in INACTIVE_ROOM]
    trend = []
    for d in days:
        used = sum(1 for r in stays if r.check_in <= d < r.check_out)
        trend.append({"date": d.isoformat(), "occupied": used, "total": total_rooms, "pct": pct(used, total_rooms)})
    ref = min(end, today())
    ref = max(ref, start)
    used_today = sum(1 for r in stays if r.check_in <= ref < r.check_out)
    all_branches = not request.query_params.get("branch")
    by_type = [{
        "name": f"{t.branch.name} · {t.name}" if all_branches else t.name, "total": t.total_rooms,
        "occupied": sum(1 for r in stays if r.room_type_id == t.id and r.check_in <= ref < r.check_out),
    } for t in types]
    tbls = list(branch_param(request, DiningTable.objects.filter(flags="c", is_active=True), user))
    day_res = [r for r in tables if r.date == ref and r.status not in INACTIVE_TABLE]
    table_ids = {t.id for t in tbls}
    booked = {r.table_id for r in day_res if r.table_id in table_ids}
    slots = []
    for hour in range(11, 23):
        n = sum(1 for r in day_res if (mins(r.time) <= hour * 60 < mins(r.time) + r.duration_min) or mins(r.time) // 60 == hour)
        slots.append({"time": f"{hour:02d}:00", "booked": min(n, len(tbls)), "total": len(tbls)})

    span = (end - start).days + 1
    pstart, pend = start - timedelta(days=span), start - timedelta(days=1)
    prev_calls = [c for c in calls_all if in_range(ldate(c.started_at), pstart, pend)]
    previous = {
        "total_calls": len(prev_calls), "total_cost": money(sum(call_cost(c) for c in prev_calls)),
        "room_reservations": sum(1 for r in rooms if in_range(ldate(r.created_at), pstart, pend)),
        "table_reservations": sum(1 for r in tables if in_range(ldate(r.created_at), pstart, pend)),
        "cancellations": len(cancelled(rooms, pstart, pend)) + len(cancelled(tables, pstart, pend)),
    }
    provider = {k: money(sum(float(getattr(c, f"cost_{k}")) for c in calls)) for k in ("llm", "stt", "tts", "telephony")}
    outcome_rows = [{"key": k, "label": OUTCOME_LABELS.get(k, k), "count": n} for k, n in Counter(outcomes).most_common()]
    intent_rows = [{"intent": k, "count": n} for k, n in Counter(intents).most_common(8)]
    return {
        "range": {"start": start.isoformat(), "end": end.isoformat(), "days": span,
                  "previous_start": pstart.isoformat(), "previous_end": pend.isoformat()},
        "kpis": kpis, "previous": previous, "calls_by_day": list(by_day.values()), "heatmap": heat,
        "outcomes": outcome_rows, "intents": intent_rows, "cost_by_day": list(cost_day.values()),
        "cost_by_provider": provider,
        "branches": [{"branch": k, **v} for k, v in sorted(per.items())],
        "occupancy": {
            "reference_date": ref.isoformat(),
            "rooms": {"total": total_rooms, "occupied": used_today, "vacant": max(0, total_rooms - used_today),
                      "pct": pct(used_today, total_rooms), "by_type": by_type, "trend": trend},
            "tables": {"total": len(tbls), "booked": len(booked), "empty": max(0, len(tbls) - len(booked)),
                       "reservations": len(day_res), "seats_total": sum(t.seats for t in tbls),
                       "seats_booked": sum(r.party_size for r in day_res), "by_slot": slots},
        },
        "_calls": calls, "_rooms": rooms_created, "_tables": tables_created,
    }


def public(report):
    return {k: v for k, v in report.items() if not k.startswith("_")}


@endpoint("GET")
def get_dashboard(request):
    need(request.user, "dashboard")
    start, end = parse_range(request.query_params)
    return public(build_report(request, start, end))


@endpoint("GET")
def get_billing(request):
    need(request.user, "billing")
    start, end = parse_range(request.query_params)
    rep = build_report(request, start, end)
    by = {}
    for c in rep["_calls"]:
        name = c.branch.name if c.branch else "Unassigned"
        e = by.setdefault(name, {"cost": 0.0, "calls": 0, "minutes": 0.0})
        e["cost"] = money(e["cost"] + call_cost(c))
        e["calls"] += 1
        e["minutes"] = round(e["minutes"] + c.duration_sec / 60, 1)
    t = today()
    month_start = t.replace(day=1)
    mtd_calls = branch_param(request, Call.objects.filter(flags="c", started_at__date__gte=month_start, started_at__date__lte=t), request.user)
    mtd = sum(call_cost(c) for c in mtd_calls)
    next_month = (month_start + timedelta(days=32)).replace(day=1)
    dim = (next_month - month_start).days
    days_in = (t - month_start).days + 1
    return {
        "range": rep["range"], "total": rep["kpis"]["total_cost"], "by_provider": rep["cost_by_provider"],
        "by_day": rep["cost_by_day"], "by_branch": [{"branch": k, **v} for k, v in by.items()],
        "month_to_date": money(mtd), "forecast_month": money(mtd / days_in * dim),
        "cost_per_call": rep["kpis"]["cost_per_call"], "cost_per_booking": rep["kpis"]["cost_per_booking"],
    }


def col_letter(i):
    s = ""
    i += 1
    while i:
        i, rem = divmod(i - 1, 26)
        s = chr(65 + rem) + s
    return s


def sheet_xml(headers, rows, widths):
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
           '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
           "<cols>"]
    for i, w in enumerate(widths):
        out.append(f'<col min="{i + 1}" max="{i + 1}" width="{w}" customWidth="1"/>')
    out.append("</cols><sheetData>")
    for r, row in enumerate([headers] + rows):
        out.append(f'<row r="{r + 1}">')
        for c, v in enumerate(row):
            ref = f"{col_letter(c)}{r + 1}"
            style = ' s="1"' if r == 0 else ""
            if v is None or v == "":
                continue
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out.append(f'<c r="{ref}"{style}><v>{v}</v></c>')
            else:
                out.append(f'<c r="{ref}" t="inlineStr"{style}><is><t xml:space="preserve">{escape(str(v))}</t></is></c>')
        out.append("</row>")
    out.append("</sheetData></worksheet>")
    return "".join(out)


def build_xlsx(sheets):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        n = len(sheets)
        z.writestr("[Content_Types].xml",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                   '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                   + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(n))
                   + "</Types>")
        z.writestr("_rels/.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr("xl/workbook.xml",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                   + "".join(f'<sheet name="{escape(s[0][:31])}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, s in enumerate(sheets))
                   + "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(n))
                   + f'<Relationship Id="rId{n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
        z.writestr("xl/styles.xml",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                   '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
                   '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
                   '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
                   '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
                   '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
                   "</styleSheet>")
        for i, (name, headers, rows, widths) in enumerate(sheets):
            z.writestr(f"xl/worksheets/sheet{i + 1}.xml", sheet_xml(headers, rows, widths))
    return buf.getvalue()


def auto_widths(headers, rows):
    out = []
    for i, h in enumerate(headers):
        longest = max([len(str(h))] + [len(str(r[i])) for r in rows[:200] if i < len(r) and r[i] is not None])
        out.append(min(60, max(10, longest + 2)))
    return out


@endpoint("GET")
def export_dashboard(request):
    need(request.user, "dashboard", "export")
    start, end = parse_range(request.query_params)
    rep = build_report(request, start, end)
    k, prev, occ = rep["kpis"], rep["previous"], rep["occupancy"]
    bid = to_int(request.query_params.get("branch"))
    bname = (Branch.objects.filter(id=bid).values_list("name", flat=True).first() if bid else None) or "All branches"
    generated = timezone.localtime().strftime("%Y-%m-%d %H:%M")
    summary = [["Report period", f"{start} to {end}", ""], ["Branch", bname, ""], ["Generated", generated, ""], ["", "", ""]]
    for label, key in [("Total calls", "total_calls"), ("Answered calls", "answered"), ("Missed calls", "missed"),
                       ("Failed calls", "failed"), ("Average call duration (sec)", "avg_duration_sec"),
                       ("Total call cost (INR)", "total_cost"), ("Cost per call (INR)", "cost_per_call"),
                       ("Cost per AI booking (INR)", "cost_per_booking"), ("Room reservations made", "room_reservations"),
                       ("Table reservations made", "table_reservations"), ("Cancellations", "cancellations"),
                       ("Reschedules", "reschedules"), ("Automation rate (%)", "automation_rate"),
                       ("Escalation rate (%)", "escalation_rate"), ("Average latency (ms)", "avg_latency_ms"),
                       ("Average sentiment", "avg_sentiment")]:
        summary.append([label, k[key], prev.get(key, "")])
    summary += [["", "", ""], [f"Rooms occupied on {occ['reference_date']}", f"{occ['rooms']['occupied']} of {occ['rooms']['total']}", ""],
                [f"Tables booked on {occ['reference_date']}", f"{occ['tables']['booked']} of {occ['tables']['total']}", ""]]

    def stamp(dt):
        return timezone.localtime(dt).strftime("%Y-%m-%d %H:%M")

    specs = [
        ("Summary", ["Metric", "This period", f"Previous period ({rep['range']['previous_start']} to {rep['range']['previous_end']})"], summary, [38, 28, 40]),
        ("Calls by day", ["Date", "Total", "Answered", "Missed"], [[d["date"], d["total"], d["answered"], d["missed"]] for d in rep["calls_by_day"]], None),
        ("Costs by day", ["Date", "LLM", "STT", "TTS", "Telephony", "Total"],
         [[d["date"], d["llm"], d["stt"], d["tts"], d["telephony"], money(d["llm"] + d["stt"] + d["tts"] + d["telephony"])] for d in rep["cost_by_day"]], None),
        ("Branches", ["Branch", "Calls", "Cost (INR)", "Room reservations", "Table reservations", "Cancellations"],
         [[b["branch"], b["calls"], b["cost"], b["rooms"], b["tables"], b["cancellations"]] for b in rep["branches"]], None),
        ("Occupancy", ["Date", "Rooms occupied", "Total rooms", "Occupancy %"],
         [[d["date"], d["occupied"], d["total"], d["pct"]] for d in occ["rooms"]["trend"]], None),
        ("Calls", ["ID", "Started", "Branch", "Caller", "Status", "Outcome", "Intent", "Duration (sec)", "Cost (INR)", "Latency (ms)", "Sentiment"],
         [[c.id, stamp(c.started_at), c.branch.name if c.branch else "", c.caller_number, c.status, OUTCOME_LABELS.get(c.outcome, c.outcome),
           c.intent, c.duration_sec, money(call_cost(c)), c.avg_latency_ms, money(c.sentiment)] for c in sorted(rep["_calls"], key=lambda x: x.started_at)], None),
        ("Room reservations", ["ID", "Created", "Branch", "Guest", "Room type", "Check-in", "Check-out", "Guests", "Status", "Source", "Rate (INR)"],
         [[r.id, stamp(r.created_at), r.branch.name, r.guest_name, r.room_type.name, r.check_in.isoformat(), r.check_out.isoformat(),
           r.guests, r.status, r.source, float(r.rate)] for r in rep["_rooms"]], None),
        ("Table reservations", ["ID", "Created", "Branch", "Guest", "Date", "Time", "Party", "Table", "Status", "Source"],
         [[r.id, stamp(r.created_at), r.branch.name, r.guest_name, r.date.isoformat(), r.time.strftime("%H:%M"), r.party_size,
           r.table.name if r.table else "", r.status, r.source] for r in rep["_tables"]], None),
    ]
    sheets = [(n, h, rows, w or auto_widths(h, rows)) for n, h, rows, w in specs]
    audit(request.user, "dashboard.export", f"{start} to {end}", bname)
    resp = HttpResponse(build_xlsx(sheets), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    resp["Content-Disposition"] = f'attachment; filename="aatithya-report-{start}-to-{end}.xlsx"'
    return resp


BASE_LAT = {"llm": 780, "stt": 190, "tts": 240, "telephony": 90, "dialer": 90, "database": 2, "storage": 3, "jobs": 5}


def percentile(vals, p):
    if not vals:
        return 0
    v = sorted(vals)
    return v[min(len(v) - 1, round(p / 100 * (len(v) - 1)))]


def svc_dict(svc):
    since = timezone.now() - timedelta(hours=24)
    all_checks = list(svc.checks.filter(flags="c").order_by("checked_at"))
    checks = [c for c in all_checks if c.checked_at >= since]
    lat = [c.latency_ms for c in checks if c.is_ok]
    latest = all_checks[-1] if all_checks else None
    recent = all_checks[-10:]
    latency = latest.latency_ms if latest else 0
    credits_pct = None
    if svc.credits_total and svc.credits_remaining is not None:
        credits_pct = round(float(100 * svc.credits_remaining / svc.credits_total), 1)
    threshold = float(svc.low_credit_threshold)
    alerts = []
    if svc.status in ("down", "degraded"):
        alerts.append({"level": "critical" if svc.status == "down" else "warning", "text": f"{svc.name} is {svc.status}"})
    if latency > svc.latency_threshold_ms:
        alerts.append({"level": "warning", "text": f"{svc.name} latency {latency} ms is above {svc.latency_threshold_ms} ms"})
    if credits_pct is not None and credits_pct < threshold:
        alerts.append({"level": "critical" if credits_pct < threshold / 2 else "warning", "text": f"{svc.name} credits low: {credits_pct}% remaining"})
    step = max(1, len(checks) // 48)
    return {
        "key": svc.key, "kind": svc.kind, "name": svc.name, "provider": svc.provider, "status": svc.status,
        "latency_ms": latency, "p50_ms": percentile(lat, 50), "p95_ms": percentile(lat, 95),
        "error_rate": round(100 * sum(1 for c in recent if not c.is_ok) / len(recent), 1) if recent else 0,
        "uptime_pct": money(100 * sum(1 for c in checks if c.is_ok) / len(checks)) if checks else None,
        "credits_remaining": float(svc.credits_remaining) if svc.credits_remaining is not None else None,
        "credits_total": float(svc.credits_total) if svc.credits_total is not None else None,
        "credits_unit": svc.credits_unit, "credits_pct": credits_pct, "low_credit_threshold": threshold,
        "latency_threshold_ms": svc.latency_threshold_ms, "last_checked": local(svc.last_checked),
        "detail": latest.detail if latest and not latest.is_ok else "",
        "history": [{"ts": local(c.checked_at), "latency_ms": c.latency_ms, "ok": c.is_ok} for c in checks[::step]],
        "alerts": alerts,
    }


def incidents():
    since = timezone.now() - timedelta(days=7)
    out = []
    for svc in ServiceProvider.objects.filter(flags="c"):
        run = None
        for x in svc.checks.filter(flags="c", checked_at__gte=since).order_by("checked_at"):
            bad = (not x.is_ok) or x.latency_ms > svc.latency_threshold_ms
            if bad and run is None:
                run = {"service": svc.name, "start": x.checked_at, "end": x.checked_at, "checks": 1, "type": "slow" if x.is_ok else "down"}
            elif bad:
                run["end"] = x.checked_at
                run["checks"] += 1
                if not x.is_ok:
                    run["type"] = "down"
            elif run:
                out.append(run)
                run = None
        if run:
            out.append(run)
    out.sort(key=lambda r: r["start"], reverse=True)
    return [{"service": r["service"], "type": r["type"], "start": local(r["start"]), "end": local(r["end"]),
             "checks": r["checks"], "minutes": max(1, int((r["end"] - r["start"]).total_seconds() // 60))} for r in out[:20]]


def health_payload():
    services = [svc_dict(s) for s in ServiceProvider.objects.filter(flags="c").order_by("id")]
    alerts = [{**a, "service": s["name"]} for s in services for a in s["alerts"]]
    if any(s["status"] == "down" for s in services):
        overall = "down"
    elif any(s["status"] in ("degraded", "unknown") for s in services):
        overall = "degraded"
    else:
        overall = "up"
    return {"overall": overall, "services": services, "alerts": alerts, "incidents": incidents(), "checked_at": timezone.now().isoformat()}


@endpoint("GET")
def get_health(request):
    need(request.user, "health")
    return health_payload()


@endpoint("POST")
def probe_health(request):
    need(request.user, "health", "edit")
    now = timezone.now()
    for svc in ServiceProvider.objects.filter(flags="c"):
        base = BASE_LAT.get(svc.kind, 100)
        lat = max(1, round(random.gauss(base, base * 0.18)))
        ok = random.random() > 0.01
        ServiceHealthCheck.objects.create(service=svc, checked_at=now, latency_ms=lat if ok else 0, is_ok=ok, detail="" if ok else "Timeout")
        svc.checks.filter(flags="c", checked_at__lt=now - timedelta(days=8)).update(flags="d")
        errs = sum(1 for c in svc.checks.filter(flags="c").order_by("-checked_at")[:10] if not c.is_ok)
        if not ok:
            svc.status = "down" if errs >= 3 else "degraded"
        else:
            svc.status = "degraded" if lat > svc.latency_threshold_ms else "up"
        svc.last_checked = now
        svc.save()
    audit(request.user, "health.probe", "all services")
    return health_payload()


@endpoint("POST")
def update_health(request, key):
    need(request.user, "health", "edit")
    svc = ServiceProvider.objects.filter(key=key, flags="c").first()
    if svc is None:
        raise ApiError("Not found", 404)
    d = body(request)
    for f in ("provider", "credits_unit"):
        if f in d:
            setattr(svc, f, str(d[f] or ""))
    for f in ("credits_remaining", "credits_total"):
        if f in d:
            if d[f] in ("", None):
                setattr(svc, f, None)
            else:
                try:
                    setattr(svc, f, Decimal(str(d[f])))
                except Exception:
                    raise ApiError(f"{f} is invalid")
    for f, cast in (("low_credit_threshold", Decimal), ("latency_threshold_ms", int)):
        if f in d:
            try:
                setattr(svc, f, cast(str(d[f]) if cast is Decimal else int(float(d[f]))))
            except Exception:
                raise ApiError(f"{f} is invalid")
    if svc.credits_total is not None and svc.credits_remaining is not None and svc.credits_remaining > svc.credits_total:
        svc.credits_total = svc.credits_remaining
    svc.save()
    audit(request.user, "health.update", svc.name, ", ".join(d.keys()))
    return svc_dict(svc)


def user_row(u):
    status = "active" if u.is_active else "disabled"
    if u.is_active and not u.last_login:
        status = "invited"
    return {
        "id": u.id, "email": u.email, "first_name": u.firstName, "last_name": u.lastName,
        "name": f"{u.firstName} {u.lastName}".strip(), "role": u.role.key, "role_label": u.role.name,
        "phone": str(u.phone) if u.phone else "", "branches": list(u.branches.filter(flags="c").values_list("id", flat=True)),
        "is_active": u.is_active, "status": status, "last_login": local(u.last_login), "date_joined": local(u.created_at),
    }


def visible_users(me):
    qs = User.objects.filter(flags="c").select_related("role")
    if is_super(me):
        return qs
    ids = allowed_ids(me)
    if ids is None:
        return qs.exclude(role__key="super_admin") | qs.filter(id=me.id)
    return qs.filter(Q(id=me.id) | (~Q(role__key="super_admin") & Q(branches__id__in=ids))).distinct()


def manager_limits(me, role_key, branch_ids):
    if is_super(me):
        return
    if role_key not in ("front_desk", "analyst"):
        raise ApiError("You can only assign the Front Desk or Analyst role", 403)
    mine = allowed_ids(me)
    if not branch_ids or (mine is not None and not set(branch_ids) <= mine):
        raise ApiError("You can only assign branches you manage", 403)


def user_or_404(request, pk):
    need(request.user, "users")
    u = visible_users(request.user).filter(id=pk).first()
    if u is None:
        raise ApiError("Not found", 404)
    return u


def clean_phone(value):
    text = str(value or "").strip()
    return text or None


def valid_branches(ids):
    return list(Branch.objects.filter(id__in=ids, flags="c").values_list("id", flat=True))


@endpoint("GET")
def list_users(request):
    need(request.user, "users")
    p = request.query_params
    qs = visible_users(request.user)
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(email__icontains=q) | Q(firstName__icontains=q) | Q(lastName__icontains=q))
    if p.get("role"):
        qs = qs.filter(role__key=p["role"])
    return paged(request, qs.order_by("email"), user_row)


@endpoint("GET")
def list_roles(request):
    need(request.user, "users")
    from ..models import Permission
    pages = [m for m, _ in Permission.MODULES]
    actions = [a for a, _ in Permission.ACTIONS]
    rows = []
    for r in Role.objects.filter(flags="c").order_by("id"):
        perms = {m: [] for m in pages}
        for pm in r.permissions.filter(flags="c"):
            perms.setdefault(pm.module, []).append(pm.action)
        rows.append({"key": r.key, "label": r.name, "permissions": {m: sorted(a) for m, a in perms.items()}})
    return {"results": rows, "pages": pages, "actions": actions}


@endpoint("POST")
def create_user(request):
    need(request.user, "users", "edit")
    d = body(request)
    email = str(d.get("email") or "").strip()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise ApiError("Enter a valid email address")
    if User.objects.filter(email__iexact=email).exists():
        raise ApiError("That email is already in use")
    role = Role.objects.filter(key=d.get("role") or "front_desk", flags="c").first()
    if role is None:
        raise ApiError("Unknown role")
    branch_ids = valid_branches([to_int(b) for b in (d.get("branches") or []) if to_int(b)])
    manager_limits(request.user, role.key, branch_ids)
    if len(str(d.get("password") or "")) < 8:
        raise ApiError("Password must be at least 8 characters")
    phone = clean_phone(d.get("phone"))
    try:
        u = User.objects.create(
            firstName=d.get("first_name") or "", lastName=d.get("last_name") or "", email=email, phone=phone, role=role,
            password=make_password(d["password"]),
        )
    except IntegrityError:
        raise ApiError("That phone number is already in use")
    u.branches.set(branch_ids)
    audit(request.user, "user.create", email, f"role={role.key}")
    return user_row(u)


@endpoint("POST")
def update_user(request, pk):
    u = user_or_404(request, pk)
    need(request.user, "users", "edit")
    d = body(request)
    me = request.user
    is_self = u.id == me.id
    if is_self and (d.get("is_active") is False or ("role" in d and d["role"] != u.role.key)):
        raise ApiError("You cannot change your own role or disable yourself")
    role = Role.objects.filter(key=d.get("role", u.role.key), flags="c").first()
    if role is None:
        raise ApiError("Unknown role")
    if "branches" in d:
        branch_ids = valid_branches([to_int(b) for b in (d["branches"] or []) if to_int(b)])
    else:
        branch_ids = list(u.branches.filter(flags="c").values_list("id", flat=True))
    if not is_self or is_super(me):
        manager_limits(me, role.key, branch_ids)
    if u.role.key == "super_admin" and role.key != "super_admin" and not User.objects.filter(flags="c", is_active=True, role__key="super_admin").exclude(id=u.id).exists():
        raise ApiError("There must be at least one active Super Admin")
    if "email" in d:
        email = str(d["email"] or "").strip()
        if User.objects.filter(email__iexact=email).exclude(id=u.id).exists():
            raise ApiError("That email is already in use")
        u.email = email
    if "first_name" in d:
        u.firstName = d["first_name"] or ""
    if "last_name" in d:
        u.lastName = d["last_name"] or ""
    if "phone" in d:
        u.phone = clean_phone(d["phone"])
    if "is_active" in d:
        u.is_active = bool(d["is_active"])
    if d.get("password"):
        if len(d["password"]) < 8:
            raise ApiError("Password must be at least 8 characters")
        u.password = make_password(d["password"])
    u.role = role
    try:
        u.save()
    except IntegrityError:
        raise ApiError("That phone number is already in use")
    if "branches" in d:
        u.branches.set(branch_ids)
    audit(request.user, "user.update", u.email, ", ".join(k for k in d if k != "password") + (" password" if d.get("password") else ""))
    return user_row(u)


@endpoint("GET")
def list_audit(request):
    need(request.user, "audit")
    p = request.query_params
    qs = AuditLog.objects.filter(flags="c").select_related("user", "branch")
    ids = allowed_ids(request.user)
    if ids is not None:
        qs = qs.filter(Q(branch_id__in=ids) | Q(user=request.user))
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(action__icontains=q) | Q(object_id__icontains=q) | Q(description__icontains=q) | Q(user__email__icontains=q))
    if p.get("user"):
        qs = qs.filter(user__email=p["user"])
    if parse_date(p.get("from")):
        qs = qs.filter(created_at__date__gte=parse_date(p["from"]))
    if parse_date(p.get("to")):
        qs = qs.filter(created_at__date__lte=parse_date(p["to"]))
    return paged(request, qs.order_by("-created_at", "-id"), lambda a: {
        "id": a.id, "user": a.user.email if a.user else "", "action": a.action, "target": a.object_id,
        "detail": a.description, "branch": a.branch.name if a.branch else "", "created_at": local(a.created_at),
    }, 50)


@endpoint("POST")
def update_profile(request):
    u = request.user
    d = body(request)
    if "email" in d:
        email = str(d["email"] or "").strip()
        if "@" not in email:
            raise ApiError("Enter a valid email address")
        if User.objects.filter(email__iexact=email).exclude(id=u.id).exists():
            raise ApiError("That email is already in use")
        u.email = email
    if "first_name" in d:
        u.firstName = d["first_name"] or ""
    if "last_name" in d:
        u.lastName = d["last_name"] or ""
    if "phone" in d:
        u.phone = clean_phone(d["phone"])
    if "language" in d:
        u.language = d["language"] or "en"
    if "timezone" in d:
        u.timezone = d["timezone"] or "Asia/Kolkata"
    try:
        u.save()
    except IntegrityError:
        raise ApiError("That phone number is already in use")
    audit(request.user, "profile.update", u.email, ", ".join(d.keys()))
    return {"user": user_payload(u)}


@endpoint("POST")
def change_password(request):
    u = request.user
    d = body(request)
    if not check_password(str(d.get("current_password") or ""), u.password):
        raise ApiError("Current password is incorrect")
    new = str(d.get("new_password") or "")
    if len(new) < 8:
        raise ApiError("Password must be at least 8 characters")
    u.password = make_password(new)
    u.must_change_password = False
    u.save()
    audit(request.user, "profile.password", u.email)
    return {"ok": True}
