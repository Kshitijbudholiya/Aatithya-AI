import asyncio
import time
import wave
from collections import deque

from . import config

SAMPLE_RATE = 16000
BLOCK_FRAMES = 512


async def transcribe_chunks(chunks, language=None, on_partial=None):
    from gnani.stt import GnaniSTTStreamClient, StreamTranscriptEvent

    async with GnaniSTTStreamClient(
        api_key=config.value("STT_API"),
        language_code=language or config.value("STT_LANGUAGE", "hi-IN"),
        sample_rate=SAMPLE_RATE,
    ) as stream:

        async def receive():
            async for event in stream:
                if isinstance(event, StreamTranscriptEvent) and on_partial:
                    on_partial(event.text)

        receiver = asyncio.create_task(receive())
        segments = []
        try:
            async for chunk in chunks:
                await stream.send_audio(chunk)
        finally:
            try:
                segments = await stream.close()
            finally:
                receiver.cancel()
                await asyncio.gather(receiver, return_exceptions=True)
    return " ".join(s.text for s in segments).strip()


async def wav_chunks(path):
    with wave.open(str(path), "rb") as wf:
        if wf.getframerate() != SAMPLE_RATE or wf.getnchannels() != 1 or wf.getsampwidth() != 2:
            raise ValueError(f"{path} must be 16 kHz, mono, 16-bit PCM WAV")
        pace = config.value("STT_FILE_PACE", 0.0, float)
        while True:
            data = wf.readframes(BLOCK_FRAMES)
            if not data:
                break
            yield data
            await asyncio.sleep(pace * BLOCK_FRAMES / SAMPLE_RATE)


def transcribe_wav(path, language=None, on_partial=None):
    return asyncio.run(transcribe_chunks(wav_chunks(path), language, on_partial))


async def microphone_chunks(stop_event):
    import sounddevice as sd

    loop = asyncio.get_running_loop()
    queue = asyncio.Queue(maxsize=200)

    def callback(indata, frames, time_info, status):
        data = bytes(indata)
        loop.call_soon_threadsafe(lambda: queue.put_nowait(data) if not queue.full() else None)

    with sd.RawInputStream(samplerate=SAMPLE_RATE, blocksize=BLOCK_FRAMES, channels=1, dtype="int16", callback=callback):
        while not stop_event.is_set() or not queue.empty():
            try:
                yield await asyncio.wait_for(queue.get(), timeout=0.2)
            except asyncio.TimeoutError:
                continue


async def transcribe_microphone(language=None, on_partial=None):
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()

    async def wait_for_enter():
        await loop.run_in_executor(None, input, "Speak now. Press Enter when you finish... ")
        stop.set()

    waiter = asyncio.create_task(wait_for_enter())
    try:
        return await transcribe_chunks(microphone_chunks(stop), language, on_partial)
    finally:
        stop.set()
        await asyncio.gather(waiter, return_exceptions=True)


async def vad_chunks(state):
    import numpy as np
    import sounddevice as sd

    threshold = config.value("VAD_THRESHOLD", 500, float)
    silence_ms = config.value("VAD_SILENCE_MS", 900, float)
    max_seconds = config.value("VAD_MAX_SECONDS", 20, float)
    wait_seconds = config.value("VAD_WAIT_SECONDS", 30, float)
    block_ms = BLOCK_FRAMES / SAMPLE_RATE * 1000
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue(maxsize=400)

    def callback(indata, frames, time_info, status):
        data = bytes(indata)
        loop.call_soon_threadsafe(lambda: queue.put_nowait(data) if not queue.full() else None)

    preroll = deque(maxlen=int(300 / block_ms))
    began = None
    silent = 0.0
    listening_since = time.monotonic()
    with sd.RawInputStream(samplerate=SAMPLE_RATE, blocksize=BLOCK_FRAMES, channels=1, dtype="int16", callback=callback):
        while True:
            try:
                data = await asyncio.wait_for(queue.get(), timeout=0.5)
            except asyncio.TimeoutError:
                data = None
            now = time.monotonic()
            if data is None:
                if began is None and now - listening_since > wait_seconds:
                    state["timeout"] = True
                    return
                continue
            level = float(np.sqrt(np.mean(np.frombuffer(data, dtype=np.int16).astype(np.float32) ** 2)))
            if began is None:
                preroll.append(data)
                if level >= threshold:
                    began = now
                    state["heard"] = True
                    for block in preroll:
                        yield block
                    preroll.clear()
                elif now - listening_since > wait_seconds:
                    state["timeout"] = True
                    return
                continue
            yield data
            silent = silent + block_ms if level < threshold else 0.0
            if silent >= silence_ms or now - began > max_seconds:
                return


async def listen_until_silence(language=None, on_partial=None):
    state = {"heard": False, "timeout": False}
    text = await transcribe_chunks(vad_chunks(state), language, on_partial)
    return text if state["heard"] else ""
