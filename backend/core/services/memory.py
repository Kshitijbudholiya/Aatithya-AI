import json
import time

from . import config

_client = None


def redis_client():
    global _client
    if _client is None:
        import redis
        _client = redis.Redis.from_url(config.value("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)
    return _client


class ConversationStore:
    def __init__(self):
        self.ttl = config.value("CONVERSATION_TTL_SEC", 3600, int)
        self.max_messages = config.value("CONVERSATION_MAX_MESSAGES", 40, int)

    def ping(self):
        return redis_client().ping()

    def _messages_key(self, call_id):
        return f"call:{call_id}:messages"

    def _meta_key(self, call_id):
        return f"call:{call_id}:meta"

    def start(self, call_id, meta=None):
        r = redis_client()
        r.delete(self._messages_key(call_id), self._meta_key(call_id))
        data = {"started_at": time.time(), **(meta or {})}
        r.hset(self._meta_key(call_id), mapping={k: json.dumps(v) for k, v in data.items()})
        r.expire(self._meta_key(call_id), self.ttl)

    def set_meta(self, call_id, **fields):
        r = redis_client()
        r.hset(self._meta_key(call_id), mapping={k: json.dumps(v) for k, v in fields.items()})
        r.expire(self._meta_key(call_id), self.ttl)

    def meta(self, call_id):
        return {k: json.loads(v) for k, v in redis_client().hgetall(self._meta_key(call_id)).items()}

    def add(self, call_id, role, content, **extra):
        r = redis_client()
        key = self._messages_key(call_id)
        r.rpush(key, json.dumps({"role": role, "content": content, "ts": time.time(), **extra}))
        r.ltrim(key, -self.max_messages, -1)
        r.expire(key, self.ttl)

    def history(self, call_id, with_meta=False):
        rows = [json.loads(x) for x in redis_client().lrange(self._messages_key(call_id), 0, -1)]
        if with_meta:
            return rows
        return [{"role": x["role"], "content": x["content"]} for x in rows]

    def end(self, call_id):
        redis_client().delete(self._messages_key(call_id), self._meta_key(call_id))
