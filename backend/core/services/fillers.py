import re
import hashlib
import logging
import random
import threading
from pathlib import Path

from . import config, tts

log = logging.getLogger("fillers")

HINDI = [
    "जी, एक मिनट।",
    "जी बिल्कुल, देखता हूँ।",
    "ठीक है, मैं देखता हूँ।",
    "जी, बस एक सेकंड।",
    "अच्छा, ज़रा देखता हूँ।",
    "जी हाँ, एक पल।",
    "एक मिनट, मैं चेक करता हूँ।",
    "जी ज़रूर, देखता हूँ।",
    "हम्म, एक सेकंड दीजिए।",
    "जी, बस अभी देखता हूँ।",
]

ENGLISH = [
    "Sure, one moment.",
    "Let me check that for you.",
    "Of course, just a second.",
    "Alright, let me see.",
    "Okay, give me a moment.",
    "Sure thing, checking now.",
    "One moment please.",
    "Let me look into that.",
    "Certainly, bear with me a second.",
    "Right, let me have a look.",
]

_memory = {}
_lock = threading.Lock()


def _listed(name, default):
    raw = config.value(name, "")
    items = [x.strip() for x in raw.split("|") if x.strip()]
    return items or default


def pool(group):
    return _listed("FILLERS_EN", ENGLISH) if group == "en" else _listed("FILLERS_HI", HINDI)


def group_for(language):
    return "en" if language == "en" else "hi"


def enabled():
    return config.value("FILLER_ENABLED", "true").lower() in ("1", "true", "yes", "on")


HANGUP = re.compile(
    r"कॉल\s*(कट|बंद|समाप्त)|कट\s*कर|फ़?ोन\s*(रख|कट)|रख\s*(दो|दीजिए|दीजिये|रहा|रही)|बंद\s*कर|बाय|अलविदा|बस\s*इतना|"
    r"hang\s*up|end\s*(the|this)?\s*call|disconnect|bye|that'?s\s*all|that\s*is\s*all",
    re.IGNORECASE,
)


def needed(text):
    if HANGUP.search(text or ""):
        return False
    return enabled() and len(text.split()) >= config.value("FILLER_MIN_WORDS", 2, int)


class FillerPicker:
    def __init__(self):
        self.used = {"hi": set(), "en": set()}
        self.last = None

    def pick(self, language):
        group = group_for(language)
        options = pool(group)
        fresh = [x for x in options if x not in self.used[group]]
        if not fresh:
            self.used[group].clear()
            fresh = [x for x in options if x != self.last] or options
        choice = random.choice(fresh)
        self.used[group].add(choice)
        self.last = choice
        return choice


def _folder():
    path = Path(config.value("FILLER_CACHE_DIR", str(config.BASE_DIR / "filler_cache")))
    path.mkdir(parents=True, exist_ok=True)
    return path


def _key(text, voice=None):
    parts = [
        voice or config.value("TTS_VOICE_ID", ""), config.value("TTS_LOCALE", "hi-IN"),
        config.value("TTS_MODEL", "falcon-2.1"), config.value("TTS_FORMAT", "MP3"),
        str(config.value("TTS_SAMPLE_RATE", 24000, int)), text,
    ]
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()


def clip(text, voice=None):
    key = _key(text, voice)
    with _lock:
        cached = _memory.get(key)
    if cached:
        return cached
    path = _folder() / f"{key}.bin"
    if path.exists():
        data = path.read_bytes()
    else:
        data = tts.synthesize(text, voice=voice)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
    with _lock:
        _memory[key] = data
    return data


def warm():
    done = 0
    try:
        from . import agent_config

        voice = agent_config.published()["tts_voice"] or None
    except Exception:
        voice = None
    for group in ("hi", "en"):
        for text in pool(group):
            try:
                clip(text, voice)
                done += 1
            except Exception as exc:
                log.warning("Filler warm-up failed for %r: %s", text, exc)
    return done


def warm_async():
    thread = threading.Thread(target=warm, name="filler-warm", daemon=True)
    thread.start()
    return thread
