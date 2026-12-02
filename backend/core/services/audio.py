import io
import wave

from . import config


def to_pcm(data):
    fmt = config.value("TTS_FORMAT", "MP3").upper()
    rate = config.value("TTS_SAMPLE_RATE", 24000, int)
    if fmt == "MP3":
        import miniaudio

        decoded = miniaudio.decode(
            data, output_format=miniaudio.SampleFormat.SIGNED16, nchannels=1, sample_rate=rate
        )
        return decoded.samples.tobytes(), rate
    if fmt == "WAV":
        with wave.open(io.BytesIO(data), "rb") as wf:
            return wf.readframes(wf.getnframes()), wf.getframerate()
    if fmt == "PCM":
        return data, rate
    raise ValueError("Speaker playback supports TTS_FORMAT MP3, WAV or PCM")


def play(data):
    import numpy as np
    import sounddevice as sd

    pcm, rate = to_pcm(data)
    sd.play(np.frombuffer(pcm, dtype=np.int16), samplerate=rate)
    sd.wait()


def resample(pcm, src, dst):
    """Resample 16-bit mono PCM from src Hz to dst Hz."""
    if not pcm or src == dst:
        return pcm
    import numpy as np

    samples = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype=np.int16).astype(np.float32)
    if samples.size == 0:
        return b""
    count = max(1, int(round(samples.size * dst / src)))
    if samples.size == 1:
        out = np.full(count, samples[0], dtype=np.float32)
    else:
        positions = np.linspace(0, samples.size - 1, count)
        out = np.interp(positions, np.arange(samples.size), samples)
    return np.clip(out, -32768, 32767).astype(np.int16).tobytes()


def to_pcm_rate(data, rate):
    """Decode a TTS clip (MP3/WAV/PCM) into 16-bit mono PCM at the given sample rate."""
    if not data:
        return b""
    fmt = config.value("TTS_FORMAT", "MP3").upper()
    if fmt == "MP3":
        import miniaudio

        decoded = miniaudio.decode(
            data, output_format=miniaudio.SampleFormat.SIGNED16, nchannels=1, sample_rate=rate
        )
        return decoded.samples.tobytes()
    pcm, src = to_pcm(data)
    return resample(pcm, src, rate)
