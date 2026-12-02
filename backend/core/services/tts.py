import requests

from . import config


class TTSError(Exception):
    pass


def voice_id(override=None):
    return override or config.value("TTS_VOICE_ID")


def synthesize_stream(text, chunk_size=4096, voice=None):
    payload = {
        "voice_id": voice_id(voice),
        "text": text,
        "locale": config.value("TTS_LOCALE", "hi-IN"),
        "model": config.value("TTS_MODEL", "falcon-2.1"),
        "format": config.value("TTS_FORMAT", "MP3"),
        "sampleRate": config.value("TTS_SAMPLE_RATE", 24000, int),
        "channelType": "MONO",
    }
    headers = {"api-key": config.value("TTS_API"), "Content-Type": "application/json"}
    url = config.value("TTS_URL", "https://global.api.murf.ai/v1/speech/stream")
    response = requests.post(url, headers=headers, json=payload, stream=True, timeout=30)
    if response.status_code != 200:
        raise TTSError(f"TTS failed with status {response.status_code}: {response.text[:200]}")
    for chunk in response.iter_content(chunk_size=chunk_size):
        if chunk:
            yield chunk


def synthesize(text, voice=None):
    return b"".join(synthesize_stream(text, voice=voice))
