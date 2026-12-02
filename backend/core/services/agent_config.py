import json
import re

from .prompt import PERSONA

DEFAULT_AGENT = {
    "system_prompt": PERSONA.strip(),
    "greeting": "नमस्कार! {{branch}} में आपका स्वागत है। मैं वेंकट बोल रहा हूँ। बताइए, मैं आपकी क्या सहायता कर सकता हूँ?",
    "closing": "आपके कॉल के लिए धन्यवाद। नमस्कार!",
    "silence_prompt": "क्या आप लाइन पर हैं?",
    "fallback_phrase": "माफ़ कीजिए, मैं समझ नहीं पाया। क्या आप दोबारा बता सकते हैं?",
    "llm_model": "",
    "temperature": 0.3,
    "max_tokens": 400,
    "tts_voice": "",
    "stt_language": "",
    "allow_book_room": True,
    "allow_book_table": True,
    "allow_cancel": True,
    "require_confirmation": True,
    "max_party_size": 12,
    "max_advance_days": 90,
    "max_call_seconds": 600,
    "silence_timeout_sec": 20,
    "blocked_topics": "politics, medical advice, legal advice",
}

DEFAULT_ORGANIZATION = {"name": "Aatithya Hospitality", "timezone": "Asia/Kolkata"}


def merged(raw):
    data = dict(DEFAULT_AGENT)
    if isinstance(raw, dict):
        data.update({k: v for k, v in raw.items() if k in DEFAULT_AGENT})
    return data


def published():
    from ..models import AgentVersion

    row = AgentVersion.objects.filter(flags="c").order_by("-version").first()
    if row is None:
        return merged(None)
    try:
        return merged(json.loads(row.data))
    except ValueError:
        return merged(None)


def organization():
    from ..models import Setting

    row = Setting.objects.filter(branch=None, key="settings.organization", flags="c").first()
    data = dict(DEFAULT_ORGANIZATION)
    if row is not None:
        try:
            saved = json.loads(row.value)
        except ValueError:
            saved = {}
        if isinstance(saved, dict):
            data.update({k: v for k, v in saved.items() if k in DEFAULT_ORGANIZATION and v not in (None, "")})
    return data


def render(template, branch="", hotel="", today=""):
    values = {"branch": branch or hotel or "हमारे होटल", "hotel_name": hotel, "today": today}

    def swap(match):
        return str(values.get(match.group(1).lower(), match.group(0)))

    return re.sub(r"\{\{\s*(\w+)\s*\}\}", swap, str(template or ""))
