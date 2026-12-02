import { Fragment, useEffect, useRef, useState } from "react";
import type { CallDetail, CallRow, Paged } from "../types";
import {
  Badge,
  Btn,
  Card,
  Drawer,
  Empty,
  ErrorBox,
  Icon,
  Loading,
  PageHead,
  Pager,
  StatusBadge,
  useAuth,
  useBranches,
  useUi,
} from "../ui";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  OUTCOME_LABEL,
  OUTCOME_TONE,
  clock,
  dur,
  errMsg,
  fmtDate,
  fmtDateTime,
  fmtTime,
  inr,
  useAsync,
  useDebounced,
} from "../util";

import {
  recording_url,
  server_get_request,
  server_post_request,
} from "../services/ServiceConnection";

const PAGE = 20;

export default function Calls() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { branch } = useBranches();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [outcome, setOutcome] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [negative, setNegative] = useState(false);
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const key = [branch, dq, status, outcome, from, to, flagged, negative];
  const list = useAsync(
    () =>
      server_get_request(recording_url, {
            branch: branch === "all" ? undefined : branch,
            q: dq.trim() || undefined,
            status: status || undefined,
            outcome: outcome || undefined,
            from: from || undefined,
            to: to || undefined,
            flagged: flagged ? 1 : undefined,
            sentiment: negative ? "negative" : undefined,
            page,
            page_size: PAGE,
          }) as Promise<Paged<CallRow>>,
    [...key, page],
  );

  const filtersKey = JSON.stringify(key);
  const lastKey = useRef(filtersKey);
  useEffect(() => {
    if (lastKey.current !== filtersKey) {
      lastKey.current = filtersKey;
      setPage(1);
    }
  }, [filtersKey]);

  const rows = list.data?.results ?? [];
  const total = list.data?.count ?? 0;
  const clear = () => {
    setQ("");
    setStatus("");
    setOutcome("");
    setFrom("");
    setTo("");
    setFlagged(false);
    setNegative(false);
  };
  const anyFilter = q || status || outcome || from || to || flagged || negative;

  return (
    <>
      <PageHead
        title="Call Recordings"
        sub="Listen to past calls and read the transcripts"
      />
      <Card pad={false}>
        <div className="row wrap" style={{ padding: 14, gap: 10 }}>
          <div
            className="row"
            style={{ position: "relative", flex: "1 1 240px" }}
          >
            <span
              style={{
                position: "absolute",
                left: 10,
                color: "var(--faint)",
                display: "flex",
              }}
            >
              <Icon name="search" size={16} />
            </span>
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Search number, summary or transcript…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search calls"
            />
          </div>
          <select
            className="select sm"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Status"
          >
            <option value="">All statuses</option>
            <option value="completed">Completed</option>
            <option value="missed">Missed</option>
            <option value="failed">Failed</option>
          </select>
          <select
            className="select sm"
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            aria-label="Outcome"
          >
            <option value="">All outcomes</option>
            {Object.entries(OUTCOME_LABEL)
              .filter(([k]) => k)
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
          <input
            className="input sm"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="From date"
          />
          <input
            className="input sm"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
            aria-label="To date"
          />
          <label className="check">
            <input
              type="checkbox"
              checked={flagged}
              onChange={(e) => setFlagged(e.target.checked)}
            />{" "}
            Flagged
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={negative}
              onChange={(e) => setNegative(e.target.checked)}
            />{" "}
            Unhappy callers
          </label>
          {anyFilter && (
            <Btn size="sm" variant="ghost" onClick={clear}>
              Clear
            </Btn>
          )}
        </div>
        {list.error && (
          <div style={{ padding: "0 14px 14px" }}>
            <ErrorBox message={list.error} retry={list.reload} />
          </div>
        )}
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>When</th>
                <th>Branch</th>
                <th>Caller</th>
                <th>Outcome</th>
                <th className="r">Duration</th>
                <th>Mood</th>
                <th className="r">Cost</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr
                  key={c.id}
                  className="click"
                  onClick={() => navigate(`/calls/${c.id}`)}
                  tabIndex={0}
                  onKeyDown={(e) =>
                    e.key === "Enter" && navigate(`/calls/${c.id}`)
                  }
                >
                  <td>
                    <b>{fmtDateTime(c.started_at)}</b>
                  </td>
                  <td>{c.branch_name}</td>
                  <td>
                    {c.caller_name && <div>{c.caller_name}</div>}
                    <span className="mono muted">{c.caller_number}</span>
                  </td>
                  <td>
                    {c.status === "completed" ? (
                      <Badge tone={OUTCOME_TONE[c.outcome] ?? ""}>
                        {OUTCOME_LABEL[c.outcome] ?? "Enquiry"}
                      </Badge>
                    ) : (
                      <StatusBadge status={c.status} />
                    )}
                  </td>
                  <td className="r num">{dur(c.duration_sec)}</td>
                  <td>
                    <Mood v={c.sentiment} />
                  </td>
                  <td className="r num">{inr(c.cost)}</td>
                  <td>
                    {c.flagged && (
                      <span style={{ color: "var(--danger)" }} title="Flagged">
                        <Icon name="flag" size={15} />
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.loading && !rows.length && <Loading />}
          {!list.loading && !rows.length && !list.error && (
            <Empty title="No calls found">
              {anyFilter
                ? "Try clearing some filters."
                : "Calls will appear here once guests start phoning."}
            </Empty>
          )}
        </div>
        {total > PAGE && (
          <Pager
            page={page}
            size={PAGE}
            count={total}
            onPage={setPage}
          />
        )}
      </Card>
      {id && <CallDrawer id={Number(id)} onChanged={list.reload} />}
    </>
  );
}

export function Mood({ v }: { v: number }) {
  const tone = v > 0.2 ? "ok" : v < -0.2 ? "danger" : "";
  return (
    <Badge tone={tone}>
      {v > 0.2 ? "Happy" : v < -0.2 ? "Unhappy" : "Neutral"}
    </Badge>
  );
}

function CallDrawer({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { can } = useAuth();
  const { toast } = useUi();
  const q = useAsync(() => server_get_request(`${recording_url}/${id}`) as Promise<CallDetail>, [id]);
  const c = q.data;
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [time, setTime] = useState(0);
  const [rate, setRate] = useState(1);
  const audio = useRef<HTMLAudioElement>(null);
  const [audioLen, setAudioLen] = useState(0);
  const [audioSrc, setAudioSrc] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!c?.has_recording) return;
    let active = true;
    let url: string | undefined;
    (server_get_request(`${recording_url}/${id}/recording`, {}, { responseType: "blob" }) as Promise<Blob>)
      .then((blob) => URL.createObjectURL(blob))
      .then((u) => {
        url = u;
        if (active) setAudioSrc(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, c?.has_recording]);
  const navigate = useNavigate();
  const close = () => navigate("/calls");

  useEffect(() => {
    if (c) {
      setNotes(c.notes);
      setTags(c.tags);
    }
  }, [c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate, c]);

  async function save(patch: Record<string, unknown>, msg: string) {
    setBusy(true);
    try {
      q.setData((await server_post_request(`${recording_url}/${id}/update`, patch)) as CallDetail);
      toast(msg);
      onChanged();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  }

  // The stored recording and the transcript timestamps use the same clock; if the audio is shorter (demo
  // placeholder audio), scale the timeline so highlighting still follows playback.
  const scale =
    c && audioLen && c.duration_sec
      ? Math.min(1, audioLen / c.duration_sec)
      : 1;
  const activeIdx = c
    ? c.transcript.reduce((a, l, i) => (l.t * scale <= time + 0.2 ? i : a), -1)
    : -1;
  const seek = (t: number) => {
    if (audio.current) {
      audio.current.currentTime = t * scale;
      void audio.current.play().catch(() => {});
    }
  };

  return (
    <Drawer
      title={c ? `Call · ${fmtDateTime(c.started_at)}` : "Call"}
      onClose={close}
      actions={
        c && can("calls", "edit") ? (
          <Btn
            size="sm"
            icon="flag"
            variant={c.flagged ? "danger" : "default"}
            busy={busy}
            onClick={() =>
              save(
                { flagged: !c.flagged },
                c.flagged ? "Flag removed" : "Flagged for review",
              )
            }
          >
            {c.flagged ? "Flagged" : "Flag"}
          </Btn>
        ) : undefined
      }
    >
      {q.loading && !c && <Loading />}
      {q.error && <ErrorBox message={q.error} />}
      {c && (
        <div className="col gap-lg">
          <div className="row wrap" style={{ gap: 8 }}>
            {c.status === "completed" ? (
              <Badge tone={OUTCOME_TONE[c.outcome] ?? ""}>
                {OUTCOME_LABEL[c.outcome] ?? "Enquiry"}
              </Badge>
            ) : (
              <StatusBadge status={c.status} />
            )}
            <Mood v={c.sentiment} />
            <Badge>{c.language.toUpperCase()}</Badge>
            <span className="muted">{c.branch_name}</span>
          </div>
          <dl className="kv">
            <dt>Caller</dt>
            <dd>
              {c.caller_name || "Unknown"} ·{" "}
              <span className="mono">{c.caller_number}</span>
            </dd>
            <dt>Duration</dt>
            <dd className="num">
              {dur(c.duration_sec)}{" "}
              <span className="muted">
                ({fmtTime(c.started_at)} – {fmtTime(c.ended_at)},{" "}
                {fmtDate(c.started_at)})
              </span>
            </dd>
            <dt>Avg. response time</dt>
            <dd className="num">{c.avg_latency_ms} ms</dd>
            {c.ended_by && (
              <>
                <dt>Ended by</dt>
                <dd>
                  {c.ended_by} — {c.end_reason}
                </dd>
              </>
            )}
            {c.summary && (
              <>
                <dt>Summary</dt>
                <dd>{c.summary}</dd>
              </>
            )}
          </dl>

          {c.has_recording ? (
            <Card>
              <div className="row" style={{ marginBottom: 8 }}>
                <Icon name="headphones" size={18} />
                <b className="grow">Recording</b>
                <span className="seg" aria-label="Playback speed">
                  {[0.75, 1, 1.5, 2].map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={r === rate ? "on" : ""}
                      onClick={() => setRate(r)}
                    >
                      {r}×
                    </button>
                  ))}
                </span>
              </div>
              <audio
                ref={audio}
                controls
                preload="metadata"
                src={audioSrc}
                style={{ width: "100%" }}
                onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setAudioLen(e.currentTarget.duration)}
              />
              <div className="hint" style={{ marginTop: 6 }}>
                Click any line in the transcript to jump to that moment.{" "}
                {time > 0 && <span className="num">Now at {clock(time)}.</span>}
              </div>
            </Card>
          ) : (
            <div className="banner warn">
              This call has no recording (the caller hung up before the agent
              answered).
            </div>
          )}

          <div>
            <div className="card-title" style={{ marginBottom: 10 }}>
              Transcript
            </div>
            {c.transcript.length ? (
              <div className="chat">
                {c.transcript.map((l, i) => (
                  <div
                    key={i}
                    className={`msg ${l.speaker}${i === activeIdx ? " active" : ""}`}
                  >
                    <div className="who">
                      {l.speaker === "tool"
                        ? "Agent action"
                        : l.speaker === "agent"
                          ? "Aatithya"
                          : "Caller"}
                      {c.has_recording && (
                        <button
                          className="seek"
                          onClick={() => seek(l.t)}
                          title="Play from here"
                        >
                          {clock(l.t)}
                        </button>
                      )}
                    </div>
                    {l.text}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">No transcript was captured.</p>
            )}
          </div>

          <div className="grid g2">
            <Card>
              <div className="card-title" style={{ marginBottom: 8 }}>
                Cost · {inr(c.cost)}
              </div>
              <dl className="kv" style={{ gridTemplateColumns: "1fr auto" }}>
                {(
                  [
                    ["LLM", c.cost_breakdown.llm],
                    ["Speech-to-text", c.cost_breakdown.stt],
                    ["Text-to-speech", c.cost_breakdown.tts],
                    ["Telephony", c.cost_breakdown.telephony],
                  ] as const
                ).map(([k, v]) => (
                  <Fragment key={k}>
                    <dt>{k}</dt>
                    <dd className="num" style={{ textAlign: "right" }}>
                      {inr(v, 3)}
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </Card>
            <Card>
              <div className="card-title" style={{ marginBottom: 8 }}>
                Bookings from this call
              </div>
              {c.reservations.rooms.map((r) => (
                <div key={"r" + r.id}>
                  <Link to="/room-reservations">Room · {r.guest_name}</Link>{" "}
                  <span className="muted">
                    {fmtDate(r.check_in)} → {fmtDate(r.check_out)}
                  </span>
                </div>
              ))}
              {c.reservations.tables.map((r) => (
                <div key={"t" + r.id}>
                  <Link to="/table-reservations">Table · {r.guest_name}</Link>{" "}
                  <span className="muted">
                    {fmtDate(r.date)} {r.time.slice(0, 5)}
                  </span>
                </div>
              ))}
              {!c.reservations.rooms.length &&
                !c.reservations.tables.length && (
                  <span className="muted">None linked.</span>
                )}
            </Card>
          </div>

          <div className="col">
            <div className="field">
              <label>Tags</label>
              <input
                className="input"
                value={tags}
                disabled={!can("calls", "edit")}
                onChange={(e) => setTags(e.target.value)}
                placeholder="e.g. vip, complaint, follow-up"
              />
            </div>
            <div className="field">
              <label>Notes</label>
              <textarea
                className="textarea"
                value={notes}
                disabled={!can("calls", "edit")}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Add a note for your team…"
              />
            </div>
            <div className="row">
              {can("calls", "edit") && (
                <Btn
                  variant="primary"
                  busy={busy}
                  disabled={notes === c.notes && tags === c.tags}
                  onClick={() => save({ notes, tags }, "Saved")}
                >
                  Save notes
                </Btn>
              )}
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
