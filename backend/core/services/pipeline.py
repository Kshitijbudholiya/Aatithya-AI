import re
import time
import uuid
from dataclasses import dataclass, field

from ..models import Branch
from . import agent_config, fillers, llm, rag, tools, tts
from .memory import ConversationStore

SENTENCE_BREAK = re.compile(r"(?<=[।.?!])\s+")


@dataclass
class Turn:
    reply: str
    audio: list = field(default_factory=list)
    sources: list = field(default_factory=list)
    metrics: dict = field(default_factory=dict)
    filler: str = ""


def detect_language(text):
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return "unknown"
    deva = sum(1 for c in letters if "ऀ" <= c <= "ॿ")
    ratio = deva / len(letters)
    if ratio > 0.7:
        return "hi"
    if ratio > 0.05:
        return "hinglish"
    return "en"


class VoiceAgent:
    def __init__(self, call_id=None, branch_id=None, speak=True, store=None, settings=None):
        self.call_id = call_id or uuid.uuid4().hex[:12]
        self.branch_id = branch_id
        self.speak = speak
        self.store = store or ConversationStore()
        self.settings = settings or agent_config.published()
        organization = agent_config.organization()
        self.hotel = organization["name"]
        self.voice = self.settings["tts_voice"] or None
        self.branch_label = ""
        self.branch_name = ""
        self.fillers = fillers.FillerPicker()
        self.ctx = tools.ToolContext(branch_id=branch_id, call_id=self.call_id, timezone=organization["timezone"],
                                     rules=self.settings)
        if branch_id:
            branch = Branch.objects.filter(id=branch_id, flags="c").first()
            if branch:
                self.branch_name = branch.name
                self.branch_label = f"{branch.name}, {branch.city}".strip(", ")

    def say_text(self, key):
        return agent_config.render(self.settings[key], branch=self.branch_name, hotel=self.hotel,
                                   today=tools.clock_text(self.ctx))

    def start(self, caller_number=""):
        self.ctx.caller_number = caller_number
        self.store.start(self.call_id, {"branch_id": self.branch_id, "caller_number": caller_number, "language": "hi"})

    def greet(self):
        metrics = {}
        greeting = self.say_text("greeting")
        started = time.perf_counter()
        audio = tts.synthesize(greeting, voice=self.voice) if self.speak else b""
        if self.speak:
            metrics["tts_ms"] = round((time.perf_counter() - started) * 1000)
        self.store.add(self.call_id, "assistant", greeting, language="hi")
        return Turn(greeting, [audio] if audio else [], [], metrics)

    def warm_llm(self):
        """Prime the LLM with this call's real prompt and tools; safe to run in parallel with the greeting."""
        messages = llm.build_messages(
            [{"role": "user", "content": "Hello"}], [], self.branch_label,
            clock=tools.clock_text(self.ctx), caller_number=self.ctx.caller_number,
            profile=tools.profile_text(self.ctx), persona=self.say_text("system_prompt"), rules=self.settings,
        )
        return llm.warm_up(messages, tools.specs_for(self.settings), self.settings)

    def respond(self, text, stt_ms=None, on_sentence=None, should_stop=None, on_tool=None, on_filler=None):
        metrics = {}
        if stt_ms is not None:
            metrics["stt_ms"] = stt_ms
        language = detect_language(text)
        self.store.add(self.call_id, "user", text, language=language)
        self.store.set_meta(self.call_id, language=language)
        audio = []

        filler = ""
        if fillers.needed(text) and not (should_stop and should_stop()):
            filler = self.fillers.pick(language)
            mark = time.perf_counter()
            try:
                clip = fillers.clip(filler, self.voice) if self.speak else b""
                metrics["filler"] = filler
                metrics["filler_ms"] = round((time.perf_counter() - mark) * 1000)
                if clip:
                    audio.append(clip)
                notify = on_filler or on_sentence
                if notify:
                    notify(filler, clip)
            except Exception as exc:
                filler = ""
                metrics["filler_error"] = str(exc)[:160]

        mark = time.perf_counter()
        try:
            hits = rag.search(text, self.branch_id)
        except Exception as exc:
            hits = []
            metrics["rag_error"] = str(exc)
        metrics["rag_ms"] = round((time.perf_counter() - mark) * 1000)

        messages = llm.build_messages(
            self.store.history(self.call_id), hits, self.branch_label,
            filler=filler, clock=tools.clock_text(self.ctx), caller_number=self.ctx.caller_number,
            profile=tools.profile_text(self.ctx), persona=self.say_text("system_prompt"), rules=self.settings,
        )
        tool_log = []

        def run_tool(name, args):
            result = tools.run(name, args, self.ctx)
            if name in ("save_caller_name", "decline_details") or (name.startswith("book_") and result.get("booked")):
                self.store.set_meta(self.call_id, caller_name=self.ctx.caller_name)
            tool_log.append({"name": name, "args": args, "result": result})
            if on_tool:
                try:
                    on_tool(name, args, result)
                except Exception:
                    pass
            return result

        started = time.perf_counter()
        buffer, spoken = "", []
        tts_total = 0.0

        def flush(sentence):
            nonlocal tts_total
            sentence = sentence.strip()
            if not sentence or (should_stop and should_stop()):
                return
            spoken.append(sentence)
            clip = b""
            if self.speak:
                t0 = time.perf_counter()
                clip = tts.synthesize(sentence, voice=self.voice)
                audio.append(clip)
                tts_total += time.perf_counter() - t0
                metrics.setdefault("first_audio_ms", round((time.perf_counter() - started) * 1000))
            if on_sentence:
                on_sentence(sentence, clip)

        stream = llm.stream_chat(messages, metrics, tools.specs_for(self.settings), run_tool, options=self.settings,
                                 done=lambda: self.ctx.end_requested)
        interrupted = False
        try:
            for token in stream:
                if should_stop and should_stop():
                    interrupted = True
                    break
                buffer += token
                parts = SENTENCE_BREAK.split(buffer)
                if len(parts) > 1:
                    for sentence in parts[:-1]:
                        flush(sentence)
                    buffer = parts[-1]
        except Exception as exc:
            metrics["llm_error"] = str(exc)[:200]
        finally:
            close = getattr(stream, "close", None)
            if close:
                close()
        if not interrupted:
            if self.ctx.end_requested:
                # the caller asked to hang up: say the configured closing line and nothing else
                buffer = ""
                flush(self.say_text("closing"))
            flush(buffer)
            if not spoken and not self.ctx.end_requested:
                flush(self.say_text("fallback_phrase"))
        metrics["interrupted"] = interrupted or bool(should_stop and should_stop())
        if tool_log:
            metrics["tools"] = tool_log

        reply = " ".join(spoken).strip()
        if self.speak:
            metrics["tts_ms"] = round(tts_total * 1000)
        if reply:
            self.store.add(self.call_id, "assistant", reply, language=language)
        return Turn(reply, audio, hits, metrics, filler)

    def transcript(self):
        return self.store.history(self.call_id, with_meta=True)

    def end(self):
        self.store.end(self.call_id)
