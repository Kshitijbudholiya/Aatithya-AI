import asyncio
import re
import time
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from ...models import Branch, Call, TranscriptLine
from ...services import audio as speaker
from ...services import llm, rag, stt, tts
from ...services.memory import ConversationStore
from ...services.pipeline import VoiceAgent, detect_language


def line(label, text):
    print(f"{label:<9}{text}")


class Command(BaseCommand):
    help = "Simulate an inbound call end to end: STT -> RAG (Chroma) -> LLM -> TTS, with Redis holding the conversation"

    def add_arguments(self, parser):
        parser.add_argument("--branch", type=int, help="Branch id the call is routed to")
        parser.add_argument("--text", action="append", default=[], help="Caller line as text (repeatable); skips STT")
        parser.add_argument("--audio", action="append", default=[], help="Caller turn as a 16 kHz mono 16-bit WAV file (repeatable); uses STT")
        parser.add_argument("--mic", action="store_true", help="Speak through the microphone, one turn per Enter press")
        parser.add_argument("--voice", action="store_true", help="Live spoken call: microphone in, speaker out, hands free")
        parser.add_argument("--max-silence", type=int, default=3, help="Hang up after this many silent turns in --voice mode")
        parser.add_argument("--no-tts", action="store_true", help="Skip text to speech")
        parser.add_argument("--no-sync", action="store_true", help="Do not rebuild the Chroma index before the call")
        parser.add_argument("--out", help="Folder to save the agent's audio replies")
        parser.add_argument("--save", action="store_true", help="Save the finished call and transcript so it appears in the Calls page")
        parser.add_argument("--keep", action="store_true", help="Keep the conversation in Redis after the call")
        parser.add_argument("--call-id", help="Reuse a call id (continue a conversation held in Redis)")
        parser.add_argument("--language", help="STT language code, for example hi-IN or en-IN")
        parser.add_argument("--check", action="store_true", help="Test Redis, RAG, LLM, TTS (and STT with --audio) one by one and exit")

    def handle(self, *args, **opts):
        if opts["branch"] and not Branch.objects.filter(id=opts["branch"], flags="c").exists():
            raise CommandError(f"Branch {opts['branch']} does not exist")
        if opts["voice"] and opts["no_tts"]:
            raise CommandError("--voice needs text to speech; remove --no-tts")
        if opts["check"]:
            return self.run_checks(opts)
        self.run_call(opts)

    def run_checks(self, opts):
        results = []

        def check(name, fn):
            started = time.perf_counter()
            try:
                detail = fn()
                results.append((name, True, f"{detail} ({round((time.perf_counter() - started) * 1000)} ms)"))
            except Exception as exc:
                results.append((name, False, f"{type(exc).__name__}: {exc}"))

        check("redis", lambda: "pong" if ConversationStore().ping() else "no reply")
        check("rag sync", lambda: str(rag.sync_all()))

        def rag_query(q):
            hits = rag.search(q, opts["branch"])
            return f"{len(hits)} hits; best: {hits[0]['title']} ({hits[0]['distance']})" if hits else "0 hits"

        check("rag english", lambda: rag_query("What time is check-in?"))
        check("rag hindi", lambda: rag_query("चेक-इन का समय क्या है?"))

        def llm_ping():
            metrics = {}
            text = "".join(llm.stream_chat([{"role": "user", "content": "Say hello in one short sentence."}], metrics))
            return f"{text.strip()[:60]!r} ttft={metrics.get('llm_ttft_ms')} ms"

        check("llm", llm_ping)
        check("tts", lambda: f"{len(tts.synthesize('नमस्कार, आपका स्वागत है।'))} bytes of audio")
        if opts["audio"]:
            check("stt", lambda: repr(stt.transcribe_wav(opts["audio"][0], opts["language"])))
        else:
            results.append(("stt", None, "skipped, pass --audio file.wav to test it"))
        for name, ok, detail in results:
            mark = "SKIP" if ok is None else ("PASS" if ok else "FAIL")
            print(f"[{mark}] {name:<12}{detail}")
        if any(ok is False for _, ok, _ in results):
            raise CommandError("One or more checks failed")

    def caller_turns(self, opts):
        for path in opts["audio"]:
            yield "audio", path
        for text in opts["text"]:
            yield "text", text
        if opts["voice"]:
            while True:
                yield "voice", None
        if opts["mic"]:
            while True:
                answer = input("\nPress Enter to speak (or type q to hang up): ").strip().lower()
                if answer in ("q", "quit", "exit"):
                    return
                yield "mic", None
        if not (opts["audio"] or opts["text"] or opts["mic"] or opts["voice"]):
            while True:
                try:
                    text = input("\nCaller: ").strip()
                except EOFError:
                    return
                if text.lower() in ("", "q", "quit", "exit"):
                    return
                yield "typed", text

    def run_call(self, opts):
        agent = VoiceAgent(call_id=opts["call_id"], branch_id=opts["branch"], speak=not opts["no_tts"])
        out = Path(opts["out"]) if opts["out"] else None
        if out:
            out.mkdir(parents=True, exist_ok=True)

        if not opts["no_sync"]:
            print(f"Knowledge index: {rag.sync_all()}")
        started_at = timezone.now()
        caller = "+91 98000 12345"
        if not opts["call_id"]:
            agent.start(caller)
        print(f"\nIncoming call {agent.call_id}" + (f" to {agent.branch_label}" if agent.branch_label else ""))
        print("-" * 60)

        counter = 0
        ttfts = []

        voice = opts["voice"]
        play_failed = []

        def play(clip):
            if not clip or play_failed:
                return
            try:
                speaker.play(clip)
            except Exception as exc:
                play_failed.append(exc)
                print(f"(Speaker playback failed: {exc})")

        def speak_line(sentence, clip):
            line("Venkat:", sentence)
            play(clip)

        def show(turn, name):
            nonlocal counter
            if not voice:
                if turn.filler:
                    line("  filler", turn.filler)
                line(name, turn.reply)
            for item in turn.metrics.get("tools", []):
                line("  tool", f"{item['name']}({item['args']}) -> {item['result']}")
            if turn.sources:
                line("  RAG", "; ".join(f"{h['title']} [{h['distance']}]" for h in turn.sources))
            line("  time", ", ".join(f"{k}={v}" for k, v in turn.metrics.items() if not k.startswith("_") and not isinstance(v, (list, dict))))
            if out and turn.audio:
                counter += 1
                path = out / f"{agent.call_id}_{counter:02d}.mp3"
                path.write_bytes(b"".join(turn.audio))
                line("  audio", str(path))
            if "llm_ttft_ms" in turn.metrics:
                ttfts.append(turn.metrics["llm_ttft_ms"])

        if voice:
            print("Voice call connected. Speak after the greeting; stop talking to let Venkat answer. Say bye or press Ctrl+C to hang up.")
        if not opts["call_id"]:
            greeting = agent.greet()
            if voice:
                speak_line(greeting.reply, greeting.audio[0] if greeting.audio else b"")
            show(greeting, "Venkat:")

        idle = 0
        try:
            for kind, payload in self.caller_turns(opts):
                stt_ms = None
                if kind == "audio":
                    began = time.perf_counter()
                    text = stt.transcribe_wav(payload, opts["language"])
                    stt_ms = round((time.perf_counter() - began) * 1000)
                elif kind == "voice":
                    print("  listening...", flush=True)
                    text = asyncio.run(stt.listen_until_silence(opts["language"]))
                elif kind == "mic":
                    began = time.perf_counter()
                    text = asyncio.run(stt.transcribe_microphone(opts["language"]))
                    stt_ms = round((time.perf_counter() - began) * 1000)
                else:
                    text = payload
                if not text:
                    idle += 1
                    print("(nothing was heard)")
                    if voice and idle >= opts["max_silence"]:
                        print("No response from the caller, hanging up.")
                        break
                    continue
                idle = 0
                line("Caller:", f"{text}  [{detect_language(text)}]")
                show(agent.respond(text, stt_ms, speak_line if voice else None), "Venkat:")
                if voice and re.search(r"\b(bye|goodbye|good bye)\b|अलविदा|बाय", text.lower()):
                    break
        except KeyboardInterrupt:
            print("\nCaller hung up.")

        rows = agent.transcript()
        print("-" * 60)
        print(f"Call ended. {len(rows)} messages held in Redis for {agent.call_id}.")
        if opts["save"]:
            self.save_call(agent, rows, started_at, caller, ttfts)
        if not opts["keep"]:
            agent.end()

    def save_call(self, agent, rows, started_at, caller, ttfts):
        ended = timezone.now()
        branch = Branch.objects.filter(id=agent.branch_id, flags="c").first() if agent.branch_id else None
        first_ts = rows[0]["ts"] if rows else time.time()
        call = Call.objects.create(
            branch=branch, caller_number=caller, direction="inbound", status="completed", outcome="enquiry",
            intent="simulated", language=(agent.store.meta(agent.call_id).get("language") or "hi")[:10],
            started_at=started_at, ended_at=ended, duration_sec=int((ended - started_at).total_seconds()),
            ended_by="caller", avg_latency_ms=round(sum(ttfts) / len(ttfts)) if ttfts else 0,
            summary="Simulated call from the command line", tags="simulated",
        )
        for row in rows:
            TranscriptLine.objects.create(
                call=call, speaker="agent" if row["role"] == "assistant" else "caller",
                text=row["content"], t=round(row["ts"] - first_ts, 1),
            )
        print(f"Saved as call #{call.id}")
