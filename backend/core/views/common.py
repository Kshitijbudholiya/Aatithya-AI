import json
from datetime import datetime, timedelta
from functools import wraps

from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from ..models import AuditLog, Setting


class ApiError(Exception):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.message = message
        self.code = code


def endpoint(*methods):
    def deco(fn):
        @wraps(fn)
        def inner(request, *args, **kwargs):
            try:
                result = fn(request, *args, **kwargs)
            except ApiError as e:
                return Response({"success": False, "message": e.message}, status=e.code)
            if isinstance(result, Response) or hasattr(result, "status_code"):
                return result
            if isinstance(result, dict):
                result.setdefault("success", True)
            return Response(result, status=status.HTTP_200_OK)
        return api_view(list(methods))(permission_classes([IsAuthenticated])(inner))
    return deco


def need(user, module, action="view"):
    if not user.has_permission(module, action):
        raise ApiError("You do not have permission to do this", 403)


def can(user, module, action="view"):
    return user.has_permission(module, action)


def is_super(user):
    return user.role.key == "super_admin"


def allowed_ids(user):
    if user.all_branches:
        return None
    return set(user.branches.filter(flags="c").values_list("id", flat=True))


def scope(qs, user, field="branch_id"):
    ids = allowed_ids(user)
    if ids is None:
        return qs
    return qs.filter(**{f"{field}__in": ids})


def check_branch(user, branch_id):
    ids = allowed_ids(user)
    if ids is not None and branch_id not in ids:
        raise ApiError("You do not have access to this branch", 403)


def branch_param(request, qs, user, field="branch_id"):
    qs = scope(qs, user, field)
    raw = request.query_params.get("branch")
    if raw:
        try:
            qs = qs.filter(**{field: int(raw)})
        except ValueError:
            raise ApiError("Invalid branch")
    return qs


def to_int(value, default=None):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def to_num(value, name):
    if value is None or value == "" or isinstance(value, bool):
        raise ApiError(f"{name}: Enter a number.")
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ApiError(f"{name}: Enter a number.")


def parse_date(value):
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def parse_time(value):
    text = str(value or "")
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(text, fmt).time()
        except ValueError:
            continue
    return None


def hhmmss(t):
    return t.strftime("%H:%M:%S") if t else None


def mins(t):
    return t.hour * 60 + t.minute


def local(dt):
    return timezone.localtime(dt).isoformat() if dt else None


def paged(request, items, ser, default=25):
    p = request.query_params
    count = len(items) if isinstance(items, list) else items.count()
    if p.get("all") == "1":
        return {"success": True, "results": [ser(x) for x in items[:2000]], "count": count}
    page = max(1, to_int(p.get("page"), 1))
    size = min(200, max(1, to_int(p.get("page_size"), default)))
    rows = items[(page - 1) * size:page * size]
    return {"success": True, "results": [ser(x) for x in rows], "count": count, "page": page, "page_size": size}


def audit(user, action, target="", detail="", branch=None):
    branch_id = branch.id if hasattr(branch, "id") else branch
    AuditLog.objects.create(
        user=user, action=action, model_name=action.split(".")[0][:100], object_id=str(target)[:200],
        description=str(detail)[:2000], branch_id=branch_id,
    )


def get_setting(key, default=None):
    row = Setting.objects.filter(branch=None, key=key, flags="c").first()
    if row is None:
        return default
    try:
        return json.loads(row.value)
    except ValueError:
        return default


def put_setting(key, value):
    row, _ = Setting.objects.get_or_create(branch=None, key=key, defaults={"value": ""})
    row.flags = "c"
    row.value = json.dumps(value)
    row.save()


def drop_setting(key):
    Setting.objects.filter(branch=None, key=key).update(flags="d")


def body(request):
    data = request.data
    return data if isinstance(data, dict) else {}


def today():
    return timezone.localdate()


def day_range(start, end):
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def money(v):
    return round(float(v or 0), 2)


def pct(a, b):
    return round(100 * a / b, 1) if b else 0
