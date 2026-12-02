import json
import threading
import time

from . import config
from .prompt import PERSONA

_client = None
_client_lock = threading.Lock()


def client():
    global _client
    if _client is None:
        with _client_lock:
            if _client is None:
                from openai import OpenAI
                _client = OpenAI(
                    base_url=config.value("LLM_BASE_URL"),
                    api_key=config.value("LLM_API"),
                )
    return _client


def flow_text(require_confirmation=True):
    last = (
        "6. Read the details back and get a clear yes before booking."
        if require_confirmation else
        "6. Once you have every detail, book it and then confirm the details to the caller."
    )
    return (
        "# CALL FLOW\n"
        "1. The greeting has already been spoken. Let the caller state why they called.\n"
        "2. Once their purpose is clear, ask for their name politely, one question at a time. Ask only once.\n"
        "3. When they give a name call save_caller_name and use the name naturally from then on.\n"
        "4. If they decline to share their name or details, accept gracefully, call decline_details and carry on without asking again. They are recorded as Anonymous.\n"
        "5. For a room or table booking everything is mandatory before you call a booking tool: real name, phone number, "
        "dates or date and time, party or guest count and room type. Anonymous bookings are never allowed, so if the caller "
        "declined earlier and now wants to book, explain that a name and phone number are needed and ask again.\n"
        + last
    )


FLOW = flow_text()


def limits_text(rules):
    lines = []
    off = [label for key, label in (("allow_book_room", "book rooms"), ("allow_book_table", "book tables"),
                                    ("allow_cancel", "cancel bookings")) if rules.get(key) is False]
    if off:
        lines.append("You cannot " + ", ".join(off) + " on this line. Say so politely and offer to take the caller's details for the staff.")
    if rules.get("max_party_size"):
        lines.append(f"Table bookings are limited to {rules['max_party_size']} guests.")
    if rules.get("max_advance_days"):
        lines.append(f"Bookings can be made at most {rules['max_advance_days']} days ahead.")
    blocked = str(rules.get("blocked_topics") or "").strip()
    if blocked:
        lines.append(f"Politely decline to discuss: {blocked}. Steer the conversation back to the hotel and restaurant.")
    return "# LIMITS\n" + "\n".join(lines) if lines else ""


def build_messages(history, hits, branch_label="", filler="", clock="", caller_number="", profile="", persona=None, rules=None):
    rules = rules or {}
    system = persona or PERSONA
    if branch_label:
        system += f"\n\n# CURRENT BRANCH\nThe caller has reached: {branch_label}."
    if clock or caller_number:
        system += "\n\n# CALL CONTEXT\n"
        if clock:
            system += f"Current date and time: {clock}. Resolve words like today, tomorrow and weekdays from this.\n"
        if caller_number:
            system += f"Caller's phone number: {caller_number}.\n"
    system += "\n\n" + flow_text(rules.get("require_confirmation", True))
    limits = limits_text(rules)
    if limits:
        system += "\n\n" + limits
    if profile:
        system += "\n\n# CALLER\n" + profile
    if filler:
        system += (
            "\n\n# ALREADY SPOKEN TO THE CALLER\n"
            f"{filler}\n"
            "Do not repeat or paraphrase this and do not add another acknowledgement. Go straight to the substance."
        )
    system += "\n\n# RETRIEVED HOTEL KNOWLEDGE\n"
    if hits:
        system += (
            "Use only the entries below for hotel facts, prices, timings and policies. "
            "They may be written in Hindi or English; answer in the caller's language.\n"
        )
        for i, h in enumerate(hits, 1):
            system += f"[{i}] {h['title']} ({h['category']}): {h['content']}\n"
    else:
        system += "Nothing relevant was found in the knowledge base. Do not guess hotel facts, prices or policies; say you need to check. Availability and bookings come from the tools, not from this section.\n"
    return [{"role": "system", "content": system}] + list(history)


def tools_enabled():
    return config.value("LLM_TOOLS", "true").lower() in ("1", "true", "yes", "on")


def warm_up(messages, tools=None, options=None):
    """Prime the LLM while the greeting plays.

    Sends a one-token request built exactly like a real turn (same model, same system prompt, same tool specs), so the
    HTTP/TLS connection is open and the provider's prompt cache already holds the prefix when the caller first speaks.
    Never raises: a failed warm-up must not affect the call. Returns metrics for logging.
    """
    options = options or {}
    metrics = {}
    start = time.perf_counter()
    kwargs = {"model": options.get("llm_model") or config.value("LLM_MODEL_ID"), "messages": list(messages),
              "max_tokens": 1, "stream": False}
    effort = config.value("LLM_REASONING_EFFORT", "none")
    if effort and effort != "off":
        kwargs["reasoning_effort"] = effort
    if tools and tools_enabled():
        kwargs["tools"] = tools
    try:
        try:
            client().chat.completions.create(**kwargs)
        except Exception as exc:
            if "tools" not in kwargs:
                raise
            # mirror stream_chat: some backends reject tools, so warm the plain path instead
            kwargs.pop("tools")
            metrics["tools_disabled"] = str(exc)[:160]
            client().chat.completions.create(**kwargs)
        metrics["warm_ok"] = True
    except Exception as exc:
        metrics["warm_ok"] = False
        metrics["warm_error"] = str(exc)[:200]
    metrics["warm_ms"] = round((time.perf_counter() - start) * 1000)
    return metrics


def stream_chat(messages, metrics, tools=None, run_tool=None, max_rounds=4, options=None, done=None):
    options = options or {}
    kwargs = {"model": options.get("llm_model") or config.value("LLM_MODEL_ID"), "stream": True}
    tuning = {}
    if options.get("temperature") is not None:
        tuning["temperature"] = float(options["temperature"])
    if options.get("max_tokens"):
        tuning["max_tokens"] = int(options["max_tokens"])
    tuned = bool(tuning)
    effort = config.value("LLM_REASONING_EFFORT", "none")
    if effort and effort != "off":
        kwargs["reasoning_effort"] = effort
    use_tools = bool(tools and run_tool and tools_enabled())
    messages = list(messages)
    start = time.perf_counter()
    first = None
    rounds = 0
    while True:
        request = dict(kwargs, messages=messages)
        if tuned:
            request.update(tuning)
        if use_tools:
            request["tools"] = tools
        try:
            stream = client().chat.completions.create(**request)
        except Exception as exc:
            if rounds == 0 and tuned:
                tuned = False
                metrics["tuning_disabled"] = str(exc)[:160]
                continue
            if use_tools and rounds == 0:
                use_tools = False
                metrics["tools_disabled"] = str(exc)[:160]
                continue
            raise
        pending = {}
        for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta
            for part in getattr(delta, "tool_calls", None) or []:
                slot = pending.setdefault(part.index, {"id": "", "name": "", "arguments": ""})
                if part.id:
                    slot["id"] = part.id
                if part.function:
                    if part.function.name:
                        slot["name"] = part.function.name
                    if part.function.arguments:
                        slot["arguments"] += part.function.arguments
            text = delta.content or ""
            if text:
                if first is None:
                    first = time.perf_counter()
                    metrics["llm_ttft_ms"] = round((first - start) * 1000)
                yield text
        if not pending or not use_tools:
            break
        rounds += 1
        if rounds > max_rounds:
            break
        ordered = [pending[i] for i in sorted(pending)]
        for n, call in enumerate(ordered):
            call["id"] = call["id"] or f"call_{rounds}_{n}"
        messages.append({
            "role": "assistant", "content": None,
            "tool_calls": [{"id": c["id"], "type": "function",
                            "function": {"name": c["name"], "arguments": c["arguments"] or "{}"}} for c in ordered],
        })
        for call in ordered:
            try:
                args = json.loads(call["arguments"] or "{}")
            except ValueError:
                args = {}
            result = run_tool(call["name"], args)
            messages.append({"role": "tool", "tool_call_id": call["id"], "content": json.dumps(result, ensure_ascii=False)})
        if done and done():
            break
    metrics["llm_total_ms"] = round((time.perf_counter() - start) * 1000)
