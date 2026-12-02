import asyncio
import base64
import binascii
import hmac
import io
import json
import logging
import threading
import time
import uuid
import wave
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http import HTTPStatus
from urllib.parse import parse_qs, urlsplit

from django.db import connections

from . import audio, calls, config, fillers, stt, tts
from .pipeline import VoiceAgent, detect_language

log = logging.getLogger("dialer")

FALLBACK_TEXT = "माफ़ कीजिए, कुछ तकनीकी समस्या हो गई है। कृपया दोबारा बताइए।"
STT_RATE = stt.SAMPLE_RATE
MIN_CHUNK = 3200
CHUNK_UNIT = 320

_pool = None


@dataclass
class Settings:
    path: str
    web_path: str
    listen_path: str
    user: str
    password: str
    default_rate: int
    vad_threshold: float
    silence_ms: float
    min_speech_ms: float
    max_utterance_ms: float
    preroll_ms: float
    barge_in: bool
    barge_threshold: float
    barge_ms: float
    idle_max: int


def load_settings():
    return Settings(
        path=config.value("DIALER_PATH", "/exotel/stream"),
        web_path=config.value("DIALER_WEB_PATH", "/web"),
        listen_path=config.value("DIALER_LISTEN_PATH", "/listen"),
        user=config.value("DIALER_USER", ""),
        password=config.value("DIALER_PASSWORD", ""),
        default_rate=config.value("DIALER_SAMPLE_RATE", 16000, int),
        vad_threshold=config.value("VAD_THRESHOLD", 500, float),
        silence_ms=config.value("VAD_SILENCE_MS", 900, float),
        min_speech_ms=config.value("VAD_MIN_SPEECH_MS", 120, float),
        max_utterance_ms=config.value("VAD_MAX_SECONDS", 20, float) * 1000,
        preroll_ms=300,
        barge_in=config.value("BARGE_IN", "true").lower() in ("1", "true", "yes", "on"),
        barge_threshold=config.value("BARGE_IN_THRESHOLD", 1200, float),
        barge_ms=config.value("BARGE_IN_MS", 300, float),
        idle_max=config.value("IDLE_MAX_PROMPTS", 2, int),
    )


def _in_thread(fn, *args):
    try:
        return fn(*args)
    finally:
        connections.close_all()


async def run(fn, *args):
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(_pool, _in_thread, fn, *args)


def level_of(pcm):
    import numpy as np

    usable = pcm[: len(pcm) // 2 * 2]
    if not usable:
        return 0.0
    samples = np.frombuffer(usable, dtype=np.int16).astype(np.float32)
    return float(np.sqrt(np.mean(samples ** 2)))


def authorized(cfg, headers):
    if not cfg.user:
        return True
    header = headers.get("Authorization", "")
    if not header.lower().startswith("basic "):
        return False
    try:
        given = base64.b64decode(header[6:].strip()).decode()
    except (binascii.Error, UnicodeDecodeError):
        return False
    return hmac.compare_digest(given, f"{cfg.user}:{cfg.password}")


def web_authorized(token):
    from rest_framework_simplejwt.tokens import AccessToken

    from ..models import User

    try:
        payload = AccessToken(token)
        user_id = payload.get("user_id")
    except Exception:
        return False
    return User.objects.filter(id=user_id, flags="c", is_active=True).exists()


class Recorder:
    """Keeps both sides of a call on one timeline and mixes them into a mono WAV at the end."""

    def __init__(self, rate):
        self.rate = rate
        self.t0 = time.monotonic()
        self.caller = bytearray()
        self.agent = bytearray()

    def _now(self):
        return int((time.monotonic() - self.t0) * self.rate) * 2

    def _put(self, track, pcm):
        pcm = pcm[: len(pcm) // 2 * 2]
        if not pcm:
            return
        gap = self._now() - len(track)
        if gap > 0:
            track.extend(b"\x00" * gap)
        track.extend(pcm)

    def add_caller(self, pcm):
        self._put(self.caller, pcm)

    def add_agent(self, pcm):
        self._put(self.agent, pcm)

    def cut_agent(self):
        """Caller barged in: what has not been played yet is dropped."""
        now = self._now()
        if len(self.agent) > now:
            del self.agent[now:]

    def wav(self):
        import numpy as np

        size = max(len(self.caller), len(self.agent)) // 2
        if not size:
            return b""
        mix = np.zeros(size, dtype=np.int32)
        for track in (self.caller, self.agent):
            samples = np.frombuffer(bytes(track[: len(track) // 2 * 2]), dtype=np.int16)
            mix[: samples.size] += samples
        out = np.clip(mix, -32768, 32767).astype(np.int16).tobytes()
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(self.rate)
            wf.writeframes(out)
        return buf.getvalue()


# provider_call_id -> sockets of supervisors listening to that call (same process as the call itself)
LISTENERS = {}


def listen_authorized(token, live_id):
    """Returns the provider call id when this user may listen to this live call, else None."""
    from rest_framework_simplejwt.tokens import AccessToken

    from ..models import LiveCall, User

    try:
        user = User.objects.filter(id=AccessToken(token).get("user_id"), flags="c", is_active=True).select_related("role").first()
        lc = LiveCall.objects.filter(id=int(live_id), flags="c").exclude(state="ended").first()
    except Exception:
        return None
    if user is None or lc is None or not user.has_permission("live", "listen"):
        return None
    if not user.all_branches and lc.branch_id not in set(user.branches.filter(flags="c").values_list("id", flat=True)):
        return None
    return lc.provider_call_id


def _listener_count(live_id, delta):
    from django.db.models import F

    from ..models import LiveCall

    LiveCall.objects.filter(id=live_id, listeners__gte=0 if delta > 0 else 1).update(listeners=F("listeners") + delta)


async def listen_loop(ws, provider_id, live_id):
    group = LISTENERS.setdefault(provider_id, set())
    group.add(ws)
    try:
        await ws.send(json.dumps({"event": "listening", "call_id": live_id}))
        async for _ in ws:
            pass
    except Exception:
        pass
    finally:
        group.discard(ws)
        if not group:
            LISTENERS.pop(provider_id, None)
        await run(_listener_count, live_id, -1)


class Session:
    def __init__(self, ws, cfg, web=False):
        self.ws = ws
        self.cfg = cfg
        self.web = web
        self.loop = asyncio.get_running_loop()
        self.stream_sid = None
        self.call_sid = None
        self.rate = cfg.default_rate
        self.live_id = None
        self.agent = None
        self.started = time.monotonic()
        self.speaking_until = 0.0
        self.responding = False
        self.interrupt = threading.Event()
        self.turn_seq = 0
        self.utter_q = None
        self.utter_task = None
        self.utter_len = 0.0
        self.utter_end = 0.0
        self.preroll = deque()
        self.preroll_len = 0.0
        self.loud = 0.0
        self.silent = 0.0
        self.turns = asyncio.Queue()
        self.last_activity = time.monotonic()
        self.idle_prompts = 0
        self.closing = False
        self.ended_by = "caller"
        self.reason = "Caller hung up"
        self.last_mark = None
        self.voice = None
        self.tasks = []
        self.rec = None

    def elapsed(self):
        return time.monotonic() - self.started

    def spawn(self, coro, label):
        task = asyncio.create_task(coro)
        task.add_done_callback(lambda t: self._task_done(t, label))
        return task

    def _task_done(self, task, label):
        if task.cancelled():
            return
        exc = task.exception()
        if exc is None:
            return
        log.error("%s failed for call %s", label, self.call_sid, exc_info=exc)
        if not self.closing:
            asyncio.ensure_future(self.emit({"event": "error", "message": f"{label} failed: {exc}"}))

    def speaking(self):
        return self.responding or time.monotonic() < self.speaking_until + 0.2

    async def send(self, payload):
        if self.closing:
            return
        try:
            await self.ws.send(json.dumps(payload))
        except Exception:
            self.closing = True

    async def emit(self, payload):
        if self.web:
            await self.send(payload)

    def emit_later(self, payload):
        if self.web and not self.closing:
            asyncio.run_coroutine_threadsafe(self.emit(payload), self.loop)

    def tap(self, who, pcm=None, event=None):
        group = LISTENERS.get(self.call_sid)
        if not group:
            return
        if event:
            text = json.dumps(event)
        else:
            text = json.dumps({"event": "audio", "who": who, "rate": self.rate, "payload": base64.b64encode(pcm).decode()})
        for sock in list(group):
            asyncio.ensure_future(self._tap_send(sock, group, text))

    async def _tap_send(self, sock, group, text):
        try:
            await sock.send(text)
        except Exception:
            group.discard(sock)

    async def send_pcm(self, pcm):
        if self.interrupt.is_set() or self.closing or not pcm:
            return
        size = max(MIN_CHUNK, int(self.rate * 2 * 0.2) // CHUNK_UNIT * CHUNK_UNIT)
        total = 0
        for i in range(0, len(pcm), size):
            if self.interrupt.is_set() or self.closing:
                break
            chunk = pcm[i:i + size]
            rem = len(chunk) % CHUNK_UNIT
            if rem:
                chunk += b"\x00" * (CHUNK_UNIT - rem)
            if len(chunk) < MIN_CHUNK:
                chunk += b"\x00" * (MIN_CHUNK - len(chunk))
            total += len(chunk)
            if self.rec is not None:
                self.rec.add_agent(chunk)
            self.tap("agent", chunk)
            await self.send({
                "event": "media", "stream_sid": self.stream_sid,
                "media": {"payload": base64.b64encode(chunk).decode()},
            })
        self.speaking_until = max(self.speaking_until, time.monotonic()) + total / 2 / self.rate

    async def send_mark(self):
        self.turn_seq += 1
        self.last_mark = f"m{self.turn_seq}"
        await self.send({"event": "mark", "stream_sid": self.stream_sid, "mark": {"name": self.last_mark}})

    async def barge_in(self):
        self.interrupt.set()
        self.speaking_until = 0.0
        if self.rec is not None:
            self.rec.cut_agent()
        self.tap("agent", event={"event": "clear"})
        await self.send({"event": "clear", "stream_sid": self.stream_sid})

    async def say(self, text):
        self.interrupt.clear()
        clip = await run(tts.synthesize, text, self.voice)
        pcm = await run(audio.to_pcm_rate, clip, self.rate)
        await self.emit({"event": "agent_text", "text": text, "kind": "system"})
        await self.send_pcm(pcm)
        await self.send_mark()
        await run(self.record_agent, text)

    def record_agent(self, text, latency=None, language=None):
        calls.add_line(self.live_id, "agent", text, self.elapsed(), language, latency)
        self.agent.store.add(self.call_sid, "assistant", text)

    async def on_start(self, msg):
        start = msg.get("start") or {}
        if self.web:
            self.call_sid = f"web-{uuid.uuid4().hex[:12]}"
            self.stream_sid = msg.get("stream_sid") or self.call_sid
        else:
            self.stream_sid = msg.get("stream_sid") or start.get("stream_sid")
            self.call_sid = start.get("call_sid") or self.stream_sid
        fmt = start.get("media_format") or {}
        try:
            self.rate = int(fmt.get("sample_rate") or self.cfg.default_rate)
        except (TypeError, ValueError):
            self.rate = self.cfg.default_rate
        custom = start.get("custom_parameters") or {}
        if isinstance(custom, str):
            try:
                custom = json.loads(custom)
            except ValueError:
                custom = {}
        if self.web and len(calls.digits(start.get("from"))) < 6:
            await self.emit({"event": "error", "message": "A caller phone number is required."})
            await self.hangup()
            return
        outbound = not self.web and str(custom.get("d", "")) == "out"
        called, caller = start.get("to"), start.get("from")
        number = (custom.get("n") or called) if outbound else caller
        direction = "outbound" if outbound else "inbound"

        def setup():
            branch = calls.get_branch(custom.get("b")) if custom.get("b") else None
            if not self.web:
                for candidate in (called, caller, custom.get("n")):
                    branch = branch or calls.resolve_branch(candidate)
                branch = branch or calls.default_branch()
            if branch is None:
                log.warning("No branch matches numbers to=%s from=%s custom=%s - add the ExoPhone as an inbound number "
                            "of the branch or set DEFAULT_BRANCH_ID", called, caller, custom)
            shown = number or ("Web test" if self.web else "")
            self.live_id = calls.open_live(self.call_sid, branch, shown, direction)
            agent = VoiceAgent(call_id=self.call_sid, branch_id=branch.id if branch else None, speak=True)
            agent.start(number or "")
            return agent

        try:
            self.agent = await run(setup)
        except Exception as exc:
            log.exception("Call setup failed for %s", self.call_sid)
            await self.emit({"event": "error", "message": f"Could not start the call: {exc}"})
            await self.hangup()
            return
        self.voice = self.agent.voice
        self.rec = Recorder(self.rate)
        log.info("Call %s started rate=%s direction=%s web=%s", self.call_sid, self.rate, direction, self.web)
        await self.emit({
            "event": "ready", "call_id": self.call_sid, "rate": self.rate,
            "branch": self.agent.branch_label, "branch_id": self.agent.branch_id,
        })
        self.tasks = [
            self.spawn(self.worker(), "Reply worker"),
            self.spawn(self.watch(), "Call watchdog"),
            self.spawn(self.greet(), "Greeting"),
            self.spawn(self.warm_llm(), "LLM warm-up"),
        ]

    async def warm_llm(self):
        # runs alongside the greeting so the first real turn hits a warm connection and prompt cache
        info = await run(self.agent.warm_llm)
        log.info("Call %s LLM warm-up: %s", self.call_sid, info)

    async def greet(self):
        turn = await run(self.agent.greet)
        await self.emit({"event": "agent_text", "text": turn.reply, "kind": "greeting"})
        pcm = await run(audio.to_pcm_rate, turn.audio[0], self.rate) if turn.audio else b""
        await self.send_pcm(pcm)
        await self.send_mark()
        await run(calls.add_line, self.live_id, "agent", turn.reply, self.elapsed(), "hi")

    async def on_media(self, msg):
        payload = (msg.get("media") or {}).get("payload")
        if not payload:
            return
        try:
            pcm = base64.b64decode(payload)
        except (binascii.Error, ValueError):
            return
        if self.rec is not None:
            self.rec.add_caller(pcm)
        self.tap("caller", pcm)
        ms = len(pcm) / 2 / self.rate * 1000
        level = level_of(pcm)
        speaking = self.speaking()
        if speaking and not self.cfg.barge_in:
            self.preroll.clear()
            self.preroll_len = 0.0
            self.loud = 0.0
            if self.utter_q is not None:
                self.end_utterance()
            return
        if self.utter_q is None:
            self.preroll.append((pcm, ms))
            self.preroll_len += ms
            while self.preroll and self.preroll_len > self.cfg.preroll_ms:
                self.preroll_len -= self.preroll.popleft()[1]
            threshold = self.cfg.barge_threshold if speaking else self.cfg.vad_threshold
            need = self.cfg.barge_ms if speaking else self.cfg.min_speech_ms
            self.loud = self.loud + ms if level >= threshold else 0.0
            if self.loud >= need:
                if speaking:
                    await self.barge_in()
                self.begin_utterance()
            return
        self.utter_q.put_nowait(pcm)
        self.utter_len += ms
        self.silent = self.silent + ms if level < self.cfg.vad_threshold else 0.0
        if self.silent >= self.cfg.silence_ms or self.utter_len >= self.cfg.max_utterance_ms:
            self.end_utterance()

    def begin_utterance(self):
        queue = asyncio.Queue()
        for pcm, ms in self.preroll:
            queue.put_nowait(pcm)
            self.utter_len += ms
        self.preroll.clear()
        self.preroll_len = 0.0
        self.loud = 0.0
        self.silent = 0.0
        self.utter_q = queue
        self.last_activity = time.monotonic()
        self.utter_task = self.spawn(self.transcribe(queue), "Speech recognition")

    def end_utterance(self):
        queue = self.utter_q
        self.utter_q = None
        self.utter_len = 0.0
        self.utter_end = time.monotonic()
        self.last_activity = self.utter_end
        if queue is not None:
            queue.put_nowait(None)

    async def transcribe(self, queue):
        rate = self.rate

        async def chunks():
            while True:
                pcm = await queue.get()
                if pcm is None:
                    return
                yield audio.resample(pcm, rate, STT_RATE)

        try:
            text = await stt.transcribe_chunks(chunks(), self.agent.settings["stt_language"] or None, on_partial=self.on_partial if self.web else None)
        except Exception as exc:
            log.exception("STT failed for call %s", self.call_sid)
            await self.emit({"event": "error", "message": f"Speech recognition failed: {exc}"})
            return
        stt_ms = round((time.monotonic() - self.utter_end) * 1000) if self.utter_end else None
        if text and text.strip():
            await self.turns.put((text.strip(), stt_ms))

    def on_partial(self, text):
        if text and not self.closing:
            asyncio.ensure_future(self.emit({"event": "partial", "text": text}))

    async def worker(self):
        while True:
            item = await self.turns.get()
            if item is None:
                return
            try:
                await self.run_turn(*item)
            except Exception as exc:
                log.exception("Turn failed for call %s", self.call_sid)
                await self.emit({"event": "error", "message": f"The reply failed: {exc}"})
                try:
                    await self.say(FALLBACK_TEXT)
                except Exception:
                    pass
            finally:
                self.responding = False
                self.last_activity = time.monotonic()

    async def run_turn(self, text, stt_ms):
        self.interrupt.clear()
        self.responding = True
        language = detect_language(text)
        await self.emit({"event": "transcript", "speaker": "caller", "text": text})
        await self.emit({"event": "state", "state": "thinking"})
        await run(calls.add_line, self.live_id, "caller", text, self.elapsed(), language)

        def speak(kind):
            def inner(sentence, clip):
                self.emit_later({"event": "agent_text", "text": sentence, "kind": kind})
                pcm = audio.to_pcm_rate(clip, self.rate)
                asyncio.run_coroutine_threadsafe(self.send_pcm(pcm), self.loop).result(timeout=30)
            return inner

        def on_tool(name, args, result):
            self.emit_later({"event": "tool", "name": name, "args": args, "result": result})

        turn = await run(lambda: self.agent.respond(
            text, stt_ms, speak("sentence"), self.interrupt.is_set, on_tool, speak("filler")))
        if not self.interrupt.is_set():
            await self.send_mark()
        spoken = " ".join(x for x in (turn.filler, turn.reply) if x)
        latency = (stt_ms or 0) + turn.metrics.get("rag_ms", 0) + turn.metrics.get("first_audio_ms", 0)
        tools_used = turn.metrics.get("tools") or []

        def save():
            for item in tools_used:
                brief = json.dumps(item["result"], ensure_ascii=False)[:300]
                calls.add_line(self.live_id, "tool", f"{item['name']}({json.dumps(item['args'], ensure_ascii=False)}) -> {brief}", self.elapsed())
            if spoken:
                calls.add_line(self.live_id, "agent", spoken, self.elapsed(), language, latency)

        await run(save)
        await self.emit({
            "event": "metrics",
            **{k: v for k, v in turn.metrics.items() if k not in ("tools", "_")},
            "sources": [{"title": h.get("title"), "category": h.get("category"), "distance": h.get("distance")}
                        for h in turn.sources],
        })
        self.responding = False
        if self.agent.ctx.end_requested:
            self.ended_by, self.reason = "agent", self.agent.ctx.end_reason or "Caller finished"
            if not turn.reply:
                await self.say(self.agent.say_text("closing"))
            await self.finish_speaking()
            await self.hangup()

    async def finish_speaking(self):
        deadline = time.monotonic() + 15
        while time.monotonic() < self.speaking_until + 0.5 and time.monotonic() < deadline:
            await asyncio.sleep(0.2)

    async def watch(self):
        while not self.closing:
            await asyncio.sleep(1)
            now = time.monotonic()
            if now - self.started > float(self.agent.settings["max_call_seconds"]):
                self.ended_by, self.reason = "agent", "Maximum call duration reached"
                await self.goodbye()
                return
            if await run(calls.is_ended, self.live_id):
                self.ended_by, self.reason = "admin", "Ended from the admin panel"
                await self.goodbye()
                return
            busy = self.speaking() or self.utter_q is not None or not self.turns.empty()
            quiet_since = max(self.last_activity, self.speaking_until)
            if not busy and now - quiet_since >= float(self.agent.settings["silence_timeout_sec"]):
                self.idle_prompts += 1
                if self.idle_prompts > self.cfg.idle_max:
                    self.ended_by, self.reason = "agent", "No response from caller"
                    await self.goodbye()
                    return
                await self.say(self.agent.say_text("silence_prompt"))
                self.last_activity = time.monotonic()

    async def goodbye(self):
        try:
            await self.say(self.agent.say_text("closing"))
            await self.finish_speaking()
        except Exception:
            log.exception("Goodbye failed for call %s", self.call_sid)
        await self.hangup()

    async def hangup(self):
        await self.emit({"event": "ended", "by": self.ended_by, "reason": self.reason})
        try:
            await self.ws.close()
        except Exception:
            pass

    async def run_loop(self):
        try:
            async for raw in self.ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                event = msg.get("event")
                if event == "start":
                    await self.on_start(msg)
                elif event == "media":
                    if self.agent is not None:
                        await self.on_media(msg)
                elif event == "mark":
                    if (msg.get("mark") or {}).get("name") == self.last_mark:
                        self.speaking_until = 0.0
                elif event == "text" and self.web and self.agent is not None:
                    typed = str(msg.get("text") or "").strip()
                    if typed:
                        if self.speaking():
                            await self.barge_in()
                        await self.turns.put((typed, None))
                elif event == "stop":
                    break
        except Exception as exc:
            if exc.__class__.__name__ != "ConnectionClosedError":
                log.exception("Connection error on call %s", self.call_sid)
                await self.emit({"event": "error", "message": f"Connection error: {exc}"})
        finally:
            await self.cleanup()

    async def cleanup(self):
        self.closing = True
        self.interrupt.set()
        self.turns.put_nowait(None)
        pending = [t for t in self.tasks + [self.utter_task] if t is not None and t is not asyncio.current_task()]
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        if self.live_id:
            bookings = list(self.agent.ctx.bookings) if self.agent is not None else []

            def close_out():
                made = calls.finalize(self.live_id, self.ended_by, self.reason, bookings=bookings)
                if made is None:
                    calls.link_bookings(calls.call_for(self.live_id), bookings)
                return made

            call_id = await run(close_out)
            log.info("Call %s finished, record %s", self.call_sid, call_id)
            self.tap("", event={"event": "ended"})
            for sock in list(LISTENERS.pop(self.call_sid, ())):
                try:
                    await sock.close()
                except Exception:
                    pass
            if self.rec is not None:
                try:
                    target = call_id or await run(calls.call_for, self.live_id)
                    wav = await run(self.rec.wav)
                    if target and wav:
                        await run(calls.save_recording, target, wav)
                except Exception:
                    log.exception("Could not save the recording for call %s", self.call_sid)
        if self.agent is not None:
            await run(self.agent.end)


async def serve_forever(host, port):
    global _pool
    from websockets.asyncio.server import serve

    cfg = load_settings()
    _pool = ThreadPoolExecutor(max_workers=config.value("DIALER_THREADS", 64, int))
    fillers.warm_async()

    async def process_request(connection, request):
        parts = urlsplit(request.path)
        if parts.path == "/health":
            return connection.respond(HTTPStatus.OK, "ok\n")
        if parts.path == cfg.web_path:
            token = (parse_qs(parts.query).get("token") or [""])[0]
            if not token or not await run(web_authorized, token):
                return connection.respond(HTTPStatus.UNAUTHORIZED, "unauthorized\n")
            return None
        if parts.path == cfg.listen_path:
            query = parse_qs(parts.query)
            if not await run(listen_authorized, (query.get("token") or [""])[0], (query.get("call") or [""])[0]):
                return connection.respond(HTTPStatus.UNAUTHORIZED, "unauthorized\n")
            return None
        if parts.path != cfg.path:
            return connection.respond(HTTPStatus.NOT_FOUND, "not found\n")
        if not authorized(cfg, request.headers):
            return connection.respond(HTTPStatus.UNAUTHORIZED, "unauthorized\n")
        return None

    async def handler(ws):
        parts = urlsplit(ws.request.path)
        if parts.path == cfg.listen_path:
            query = parse_qs(parts.query)
            live_id = (query.get("call") or [""])[0]
            provider_id = await run(listen_authorized, (query.get("token") or [""])[0], live_id)
            if provider_id:
                await run(_listener_count, int(live_id), 1)
                await listen_loop(ws, provider_id, int(live_id))
            return
        web = parts.path == cfg.web_path
        await Session(ws, cfg, web=web).run_loop()

    async with serve(handler, host, port, process_request=process_request, ping_interval=None, max_size=2 ** 20):
        log.info("Dialer listening on %s:%s (phone %s, web %s)", host, port, cfg.path, cfg.web_path)
        await asyncio.Future()


class ASGISocket:
    def __init__(self, receive, send):
        self.receive = receive
        self.send_raw = send
        self.alive = True

    def __aiter__(self):
        return self

    async def __anext__(self):
        while True:
            message = await self.receive()
            if message["type"] == "websocket.disconnect":
                self.alive = False
                raise StopAsyncIteration
            if message["type"] != "websocket.receive":
                continue
            data = message.get("text")
            if data is None and message.get("bytes"):
                data = message["bytes"].decode("utf-8", "ignore")
            if data is not None:
                return data

    async def send(self, data):
        if not self.alive:
            raise ConnectionError("closed")
        await self.send_raw({"type": "websocket.send", "text": data})

    async def close(self):
        if self.alive:
            self.alive = False
            await self.send_raw({"type": "websocket.close", "code": 1000})


_cfg = None


def ensure_ready():
    global _pool, _cfg
    if _cfg is None:
        _cfg = load_settings()
        _pool = ThreadPoolExecutor(max_workers=config.value("DIALER_THREADS", 64, int))
        fillers.warm_async()
    return _cfg


def websocket_paths():
    cfg = ensure_ready()
    return {cfg.path, cfg.web_path, cfg.listen_path}


async def asgi_websocket(scope, receive, send):
    cfg = ensure_ready()
    await receive()
    if scope["path"] == cfg.listen_path:
        query = parse_qs(scope.get("query_string", b"").decode())
        live_id = (query.get("call") or [""])[0]
        provider_id = await run(listen_authorized, (query.get("token") or [""])[0], live_id)
        if not provider_id:
            await send({"type": "websocket.close", "code": 4401})
            return
        await send({"type": "websocket.accept"})
        await run(_listener_count, int(live_id), 1)
        await listen_loop(ASGISocket(receive, send), provider_id, int(live_id))
        return
    web = scope["path"] == cfg.web_path
    if web:
        token = (parse_qs(scope.get("query_string", b"").decode()).get("token") or [""])[0]
        allowed = bool(token) and await run(web_authorized, token)
    else:
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        allowed = authorized(cfg, {"Authorization": headers.get("authorization", "")})
    if not allowed:
        await send({"type": "websocket.close", "code": 4401})
        return
    await send({"type": "websocket.accept"})
    await Session(ASGISocket(receive, send), cfg, web=web).run_loop()
