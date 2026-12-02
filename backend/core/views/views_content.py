from django.db import transaction
from django.db.models import Q

from ..models import AgentVersion, Branch, Call, KnowledgeEntry, KnowledgeVersion
from ..services import rag
from ..services.agent_config import DEFAULT_AGENT, DEFAULT_ORGANIZATION, merged
from .common import (
    ApiError, allowed_ids, audit, body, can, check_branch, endpoint, get_setting, is_super, local,
    need, paged, put_setting, to_int,
)

KB_CATEGORIES = ["faq", "menu", "room", "amenity", "policy", "offer", "directions", "other"]

DEFAULT_SETTINGS = {"organization": dict(DEFAULT_ORGANIZATION)}
SUPER_ONLY = {"organization"}


def email_of(user):
    return user.email if user else ""


def kb_dict(e):
    return {
        "id": e.id, "branch": e.branch_id, "category": e.category, "title": e.title, "content": e.content, "tags": e.tags,
        "enabled": e.is_enabled, "status": "live" if e.status == "published" else "indexing",
        "updated_at": local(e.updated_at), "updated_by": email_of(e.updated_by),
        "branch_name": e.branch.name if e.branch else "All branches",
    }


def kb_visible(user):
    qs = KnowledgeEntry.objects.filter(flags="c").select_related("branch", "updated_by")
    ids = allowed_ids(user)
    if ids is not None:
        qs = qs.filter(Q(branch__isnull=True) | Q(branch_id__in=ids))
    return qs


def kb_or_404(request, pk, action="view"):
    need(request.user, "kb", action)
    e = kb_visible(request.user).filter(id=pk).first()
    if e is None:
        raise ApiError("Not found", 404)
    return e


def kb_validate(e):
    if not str(e.title or "").strip():
        raise ApiError("title: This field cannot be blank.")
    if not str(e.content or "").strip():
        raise ApiError("content: This field cannot be blank.")
    if not str(e.category or "").strip():
        raise ApiError("category: This field cannot be blank.")


def kb_branch(user, raw, allow_group_msg):
    branch_id = to_int(raw) if raw else None
    if branch_id:
        if not Branch.objects.filter(id=branch_id, flags="c").exists():
            raise ApiError("branch: Branch does not exist")
        check_branch(user, branch_id)
    elif allowed_ids(user) is not None:
        raise ApiError(allow_group_msg, 403)
    return branch_id


def kb_snapshot(e, user):
    KnowledgeVersion.objects.create(entry=e, title=e.title, content=e.content, created_by=user)


def kb_index(e):
    e.status = "published" if rag.safe_upsert(e) else "draft"
    e.save(update_fields=["status", "updated_at"])


@endpoint("GET")
def list_kb(request):
    need(request.user, "kb")
    p = request.query_params
    qs = kb_visible(request.user)
    if p.get("branch"):
        b = to_int(p["branch"], 0)
        qs = qs.filter(Q(branch_id=b) | Q(branch__isnull=True))
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(Q(title__icontains=q) | Q(content__icontains=q) | Q(tags__icontains=q))
    if p.get("category"):
        qs = qs.filter(category=p["category"])
    if p.get("status"):
        qs = qs.filter(status="published" if p["status"] == "live" else "draft")
    return paged(request, qs.order_by("-updated_at", "-id"), kb_dict)


@endpoint("POST")
def create_kb(request):
    need(request.user, "kb", "edit")
    d = body(request)
    branch_id = kb_branch(request.user, d.get("branch"), "Only a Super Admin can create group-wide entries")
    e = KnowledgeEntry(
        branch_id=branch_id, category=d.get("category") or "faq", title=str(d.get("title") or ""),
        content=str(d.get("content") or ""), tags=str(d.get("tags") or ""), is_enabled=bool(d.get("enabled", True)),
        updated_by=request.user,
    )
    kb_validate(e)
    e.save()
    kb_snapshot(e, request.user)
    kb_index(e)
    audit(request.user, "KB.create", f"KB #{e.id}", e.title, branch_id)
    return kb_dict(kb_visible(request.user).get(id=e.id))


@endpoint("POST")
def update_kb(request, pk):
    e = kb_or_404(request, pk, "edit")
    d = body(request)
    old = (e.title, e.content)
    if "branch" in d:
        e.branch_id = kb_branch(request.user, d["branch"], "Only a Super Admin can make entries group-wide")
    for f in ["category", "title", "content", "tags"]:
        if f in d:
            setattr(e, f, d[f] if d[f] is not None else "")
    if "enabled" in d:
        e.is_enabled = bool(d["enabled"])
    kb_validate(e)
    e.updated_by = request.user
    e.save()
    if "title" in d or "content" in d or (e.title, e.content) != old:
        kb_snapshot(e, request.user)
    kb_index(e)
    audit(request.user, "KB.update", f"KB #{e.id}", ", ".join(d.keys()), e.branch_id)
    return kb_dict(kb_visible(request.user).get(id=e.id))


@endpoint("POST")
def delete_kb(request, pk):
    e = kb_or_404(request, pk, "delete")
    e.flags = "d"
    e.save()
    e.versions.filter(flags="c").update(flags="d")
    rag.safe_remove(e.id)
    audit(request.user, "KB.delete", f"KB #{e.id}", e.title, e.branch_id)
    return {"ok": True}


@endpoint("POST")
def import_kb(request):
    need(request.user, "kb", "edit")
    d = body(request)
    branch_id = kb_branch(request.user, d.get("branch"), "Only a Super Admin can add group-wide entries")
    created = 0
    with transaction.atomic():
        for it in (d.get("entries") or [])[:500]:
            if not isinstance(it, dict) or not it.get("title") or not it.get("content"):
                continue
            cat = it.get("category") if it.get("category") in KB_CATEGORIES else "faq"
            e = KnowledgeEntry.objects.create(
                branch_id=branch_id, category=cat, title=str(it["title"])[:200], content=str(it["content"]),
                tags=str(it.get("tags") or "")[:200], updated_by=request.user,
            )
            kb_snapshot(e, request.user)
            kb_index(e)
            created += 1
    audit(request.user, "KB.import", f"{created} entries")
    return {"created": created}


@endpoint("POST")
def reindex_kb(request):
    need(request.user, "kb", "edit")
    try:
        result = rag.sync_all()
    except Exception as exc:
        raise ApiError(f"Re-index failed: {exc}", 503)
    audit(request.user, "KB.reindex", f"{result['indexed']} entries")
    return result


@endpoint("GET")
def list_unanswered(request):
    need(request.user, "kb")
    qs = Call.objects.filter(flags="c", intent="unanswered").select_related("branch")
    ids = allowed_ids(request.user)
    if ids is not None:
        qs = qs.filter(branch_id__in=ids)
    if request.query_params.get("branch"):
        qs = qs.filter(branch_id=to_int(request.query_params["branch"], 0))
    rows = []
    for c in qs.order_by("-started_at")[:50]:
        first = c.transcript.filter(flags="c", speaker="caller").order_by("t").first()
        rows.append({"call_id": c.id, "question": first.text if first else c.summary, "branch": c.branch_id, "at": local(c.started_at)})
    return {"results": rows}


@endpoint("GET")
def list_kb_versions(request, pk):
    e = kb_or_404(request, pk)
    return {"results": [
        {"id": v.id, "title": v.title, "content": v.content, "created_by": email_of(v.created_by), "created_at": local(v.created_at)}
        for v in e.versions.filter(flags="c").select_related("created_by")[:30]
    ]}


@endpoint("POST")
def restore_kb_version(request, pk, version_id):
    e = kb_or_404(request, pk, "edit")
    v = e.versions.filter(id=version_id, flags="c").first()
    if v is None:
        raise ApiError("Not found", 404)
    e.title, e.content, e.updated_by = v.title, v.content, request.user
    e.save()
    kb_snapshot(e, request.user)
    kb_index(e)
    audit(request.user, "KB.restore", f"KB #{e.id}", f"version {v.id}", e.branch_id)
    return kb_dict(kb_visible(request.user).get(id=e.id))


def clean_agent(data):
    if not isinstance(data, dict):
        raise ApiError("Invalid agent configuration")
    out = dict(DEFAULT_AGENT)
    for k, default in DEFAULT_AGENT.items():
        if k not in data:
            continue
        v = data[k]
        if isinstance(default, bool):
            v = bool(v)
        elif isinstance(default, (int, float)):
            if v == "" or v is None:
                raise ApiError(f"{k} must be a number")
            try:
                n = float(v)
            except (TypeError, ValueError):
                raise ApiError(f"{k} must be a number")
            v = int(n) if isinstance(default, int) else n
        else:
            v = str(v if v is not None else "").strip()
        out[k] = v
    if not 0 <= out["temperature"] <= 1.5:
        raise ApiError("temperature must be between 0 and 1.5")
    if not 50 <= out["max_tokens"] <= 4000:
        raise ApiError("max_tokens must be between 50 and 4000")
    if out["max_call_seconds"] < 30:
        raise ApiError("max_call_seconds must be at least 30")
    if out["silence_timeout_sec"] < 3:
        raise ApiError("silence_timeout_sec must be at least 3")
    if out["max_party_size"] < 1 or out["max_advance_days"] < 1:
        raise ApiError("max_party_size and max_advance_days must be at least 1")
    for key in ("system_prompt", "greeting", "closing", "silence_prompt", "fallback_phrase"):
        if not out[key]:
            raise ApiError(f"{key.replace('_', ' ').capitalize()} cannot be empty")
    return out


def latest_agent():
    import json
    v = AgentVersion.objects.filter(flags="c").order_by("-version").first()
    if v is None:
        v = AgentVersion.objects.create(version=1, data=json.dumps(DEFAULT_AGENT), note="Initial version")
    return v


def agent_data(v):
    import json
    return merged(json.loads(v.data))


@endpoint("GET")
def get_agent(request):
    need(request.user, "agent")
    a = latest_agent()
    versions = AgentVersion.objects.filter(flags="c").select_related("created_by").order_by("-version")[:30]
    return {
        "published": {"version": a.version, "data": agent_data(a), "updated_at": local(a.created_at), "updated_by": email_of(a.created_by)},
        "defaults": DEFAULT_AGENT,
        "versions": [{"version": v.version, "created_at": local(v.created_at), "created_by": email_of(v.created_by), "note": v.note} for v in versions],
        "can_edit": can(request.user, "agent", "edit"),
    }


@endpoint("POST")
def publish_agent(request):
    import json
    need(request.user, "agent", "edit")
    d = body(request)
    data = clean_agent(d.get("data") or {})
    note = str(d.get("note") or "")[:200]
    with transaction.atomic():
        version = latest_agent().version + 1
        AgentVersion.objects.create(version=version, data=json.dumps(data), note=note, created_by=request.user)
    audit(request.user, "agent.publish", f"v{version}", note)
    return {"version": version}


@endpoint("POST")
def rollback_agent(request, version):
    import json
    need(request.user, "agent", "edit")
    v = AgentVersion.objects.filter(flags="c", version=version).first()
    if v is None:
        raise ApiError("Version not found", 404)
    with transaction.atomic():
        new = latest_agent().version + 1
        AgentVersion.objects.create(version=new, data=json.dumps(merged(json.loads(v.data))), note=f"Rollback to v{v.version}", created_by=request.user)
    audit(request.user, "agent.rollback", f"v{v.version}", f"new version v{new}")
    return {"version": new}


@endpoint("GET", "POST")
def settings_section(request, name):
    need(request.user, "settings")
    if name not in DEFAULT_SETTINGS:
        raise ApiError("Unknown settings section", 404)
    sup = is_super(request.user)
    writing = request.method == "POST"
    if writing:
        need(request.user, "settings", "edit")
    if name in SUPER_ONLY and not sup and writing:
        raise ApiError("Only a Super Admin can change this", 403)
    key = f"settings.{name}"
    saved = get_setting(key) or {}
    current = {k: saved.get(k) or default for k, default in DEFAULT_SETTINGS[name].items()}
    if writing:
        d = body(request)
        if name == "organization" and d.get("timezone"):
            from zoneinfo import ZoneInfo

            try:
                ZoneInfo(str(d["timezone"]).strip())
            except Exception:
                raise ApiError("timezone must be a valid name such as Asia/Kolkata")
        for k in DEFAULT_SETTINGS[name]:
            if k not in d:
                continue
            current[k] = str(d[k] if d[k] is not None else "").strip() or DEFAULT_SETTINGS[name][k]
        put_setting(key, current)
        audit(request.user, f"settings.{name}", name, ", ".join(k for k in d if k in DEFAULT_SETTINGS[name]))
    return current
