import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { kb_url, agent_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { KBEntry, List, Paged } from '../types'
import { Badge, Btn, BranchSelect, Card, Empty, ErrorBox, Field, Icon, Loading, Modal, PageHead, Pager, StatusBadge, Switch, Tabs, useAuth, useBranches, useUi } from '../ui'
import { cap, errMsg, fmtDateTime, useAsync, useDebounced } from '../util'

const CATS = ['faq', 'menu', 'room', 'amenity', 'policy', 'offer', 'directions', 'other']
const PAGE = 15

/** Small CSV reader (quoted fields, commas and newlines inside quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c.trim())) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim())) rows.push(row)
  return rows
}

export default function Knowledge() {
  const { can } = useAuth()
  const { branch } = useBranches()
  const [tab, setTab] = useState<'entries' | 'test' | 'gaps'>('entries')
  const gaps = useAsync(() => server_get_request(`${kb_url}/unanswered`, { branch }) as Promise<List<{ call_id: number; question: string; at: string }>>, [branch])
  const [prefill, setPrefill] = useState<Partial<KBEntry> | null>(null)
  const [refresh, setRefresh] = useState(0)

  return (
    <>
      <PageHead title="Knowledge Base" sub="Everything the agent is allowed to tell guests — add, edit or remove facts, menus and policies" />
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'entries', label: 'Entries' }, { value: 'test', label: 'Test the agent' },
        { value: 'gaps', label: `Unanswered questions${gaps.data?.count ? ` (${gaps.data.count})` : ''}` },
      ]} />
      {tab === 'entries' && <Entries key={refresh} prefill={prefill} clearPrefill={() => setPrefill(null)} />}
      {tab === 'test' && <TestBox />}
      {tab === 'gaps' && (
        <Card pad={false}>
          <div className="table-wrap"><table className="t"><thead><tr><th>Question the agent couldn't answer</th><th>When</th><th /></tr></thead><tbody>
            {gaps.data?.results.map((g) => (
              <tr key={g.call_id}><td>“{g.question}”</td><td className="muted">{fmtDateTime(g.at)}</td>
                <td className="r">{can('kb', 'edit') && <Btn size="sm" icon="plus" onClick={() => { setPrefill({ title: g.question, content: '', category: 'faq' }); setTab('entries'); setRefresh((r) => r + 1) }}>Add answer</Btn>}
                  <Link to={`/calls/${g.call_id}`} style={{ marginLeft: 10 }}>Listen</Link></td></tr>
            ))}
          </tbody></table>
          {gaps.loading && <Loading />}
          {gaps.data && !gaps.data.results.length && <Empty title="Nothing unanswered">Questions the agent can't answer will be collected here.</Empty>}
          </div>
        </Card>
      )}
    </>
  )
}

function Entries({ prefill, clearPrefill }: { prefill: Partial<KBEntry> | null; clearPrefill: () => void }) {
  const { can, user } = useAuth()
  const { branch } = useBranches()
  const { toast, confirm } = useUi()
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Partial<KBEntry> | null>(prefill)
  const [history, setHistory] = useState<KBEntry | null>(null)
  const [importing, setImporting] = useState(false)
  const [reindexing, setReindexing] = useState(false)
  const dq = useDebounced(q)
  const list = useAsync(() => server_get_request(kb_url, { branch, q: dq, category, page, page_size: PAGE }) as Promise<Paged<KBEntry>>, [branch, dq, category, page])
  const first = useRef(true)
  useEffect(() => { if (first.current) { first.current = false; return } setPage(1) }, [branch, dq, category])
  useEffect(() => { if (prefill) clearPrefill() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const editable = can('kb', 'edit')
  async function toggle(e: KBEntry) {
    try { await server_post_request(`${kb_url}/${e.id}/update`, { enabled: !e.enabled }); list.reload() } catch (err) { toast(errMsg(err), true) }
  }
  async function reindex() {
    setReindexing(true)
    try {
      const r = (await server_post_request(`${kb_url}/reindex`)) as { indexed: number; removed: number }
      toast(`Search index rebuilt: ${r.indexed} entries${r.removed ? `, ${r.removed} stale removed` : ''}`)
      list.reload()
    } catch (err) { toast(errMsg(err), true) } finally { setReindexing(false) }
  }
  async function remove(e: KBEntry) {
    if (!(await confirm({ title: 'Delete this entry?', body: `“${e.title}” will no longer be available to the agent.`, confirmLabel: 'Delete', danger: true }))) return
    try { await server_post_request(`${kb_url}/${e.id}/delete`); toast('Entry deleted'); list.reload() } catch (err) { toast(errMsg(err), true) }
  }

  return (
    <Card pad={false}>
      <div className="row wrap" style={{ padding: 14 }}>
        <div className="row" style={{ position: 'relative', flex: '1 1 240px' }}>
          <span style={{ position: 'absolute', left: 10, color: 'var(--faint)', display: 'flex' }}><Icon name="search" size={16} /></span>
          <input className="input" style={{ paddingLeft: 32 }} placeholder="Search entries…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search entries" />
        </div>
        <select className="select sm" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>{CATS.map((c) => <option key={c} value={c}>{cap(c)}</option>)}
        </select>
        {editable && <Btn icon="refresh" busy={reindexing} onClick={reindex} title="Rebuild the search index the voice agent uses">Re-index</Btn>}
        {editable && <Btn icon="upload" onClick={() => setImporting(true)}>Import CSV</Btn>}
        {editable && <Btn variant="primary" icon="plus" onClick={() => setEdit({ title: '', content: '', category: 'faq', tags: '', enabled: true, branch: branch !== 'all' ? Number(branch) : user.role === 'super_admin' ? null : user.branches[0] })}>Add entry</Btn>}
      </div>
      {list.error && <div style={{ padding: '0 14px 14px' }}><ErrorBox message={list.error} retry={list.reload} /></div>}
      <div className="table-wrap">
        <table className="t">
          <thead><tr><th>Title</th><th>Category</th><th>Applies to</th><th>Status</th><th>Updated</th><th>Live</th><th /></tr></thead>
          <tbody>
            {list.data?.results.map((e) => (
              <tr key={e.id}>
                <td style={{ maxWidth: 380 }}><b>{e.title}</b><div className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.content}</div></td>
                <td><Badge tone="indigo">{cap(e.category)}</Badge></td>
                <td>{e.branch_name}</td>
                <td><StatusBadge status={e.status} /></td>
                <td className="muted">{fmtDateTime(e.updated_at)}<div style={{ fontSize: 12 }}>{e.updated_by}</div></td>
                <td><Switch checked={e.enabled} disabled={!editable} onChange={() => toggle(e)} /></td>
                <td className="r">
                  <Btn size="sm" variant="ghost" icon="history" onClick={() => setHistory(e)} aria-label="History" title="Version history" />
                  {editable && <Btn size="sm" variant="ghost" icon="edit" onClick={() => setEdit(e)} aria-label="Edit" />}
                  {can('kb', 'delete') && <Btn size="sm" variant="ghost" icon="trash" onClick={() => remove(e)} aria-label="Delete" />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.loading && !list.data && <Loading />}
        {list.data && !list.data.results.length && <Empty title="No entries">{q || category ? 'Nothing matches your filters.' : 'Add your first FAQ, menu or policy so the agent can answer guests.'}</Empty>}
      </div>
      {list.data && <Pager page={page} size={PAGE} count={list.data.count} onPage={setPage} />}
      {edit && <EntryEditor entry={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload() }} />}
      {history && <History entry={history} canRestore={editable} onClose={() => setHistory(null)} onRestored={() => { setHistory(null); list.reload() }} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={() => { setImporting(false); list.reload() }} />}
    </Card>
  )
}

function EntryEditor({ entry, onClose, onSaved }: { entry: Partial<KBEntry>; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth()
  const { toast } = useUi()
  const [f, setF] = useState(entry)
  const [busy, setBusy] = useState(false)
  const groupWide = f.branch === null || f.branch === undefined
  async function save() {
    if (!f.title?.trim() || !f.content?.trim()) { toast('Title and answer are required', true); return }
    setBusy(true)
    try {
      const body = { title: f.title, content: f.content, category: f.category, tags: f.tags ?? '', enabled: f.enabled ?? true, branch: f.branch ?? null }
      if (f.id) await server_post_request(`${kb_url}/${f.id}/update`, body); else await server_post_request(`${kb_url}/create`, body)
      toast('Saved. The agent will use this on its next call.')
      onSaved()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  return (
    <Modal wide title={f.id ? 'Edit entry' : 'New entry'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} onClick={save}>Save entry</Btn></>}>
      <div className="form-grid">
        <Field label="Title / question" span2><input className="input" value={f.title ?? ''} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus placeholder="e.g. What time is check-in?" /></Field>
        <Field label="Answer the agent may give" span2 hint="Write it the way the agent should say it. Keep it short and factual — the agent only uses what is written here.">
          <textarea className="textarea" style={{ minHeight: 140 }} value={f.content ?? ''} onChange={(e) => setF({ ...f, content: e.target.value })} /></Field>
        <Field label="Category"><select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map((c) => <option key={c} value={c}>{cap(c)}</option>)}</select></Field>
        <Field label="Tags" hint="Comma separated keywords that help the agent find this"><input className="input" value={f.tags ?? ''} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
        <Field label="Applies to">
          {user.role === 'super_admin' ? (
            <select className="select" value={groupWide ? 'all' : String(f.branch)} onChange={(e) => setF({ ...f, branch: e.target.value === 'all' ? null : Number(e.target.value) })}>
              <option value="all">All branches (group-wide)</option>
              <BranchOptions />
            </select>
          ) : <BranchSelect value={f.branch ?? ''} onChange={(v) => setF({ ...f, branch: Number(v) })} />}
        </Field>
        <Field label="Status"><Switch checked={f.enabled ?? true} onChange={(v) => setF({ ...f, enabled: v })} label={f.enabled ?? true ? 'Live — agent can use it' : 'Disabled'} /></Field>
      </div>
    </Modal>
  )
}

function BranchOptions() {
  const { branches } = useBranches()
  return <>{branches.filter((b) => b.status !== 'archived').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</>
}

function History({ entry, canRestore, onClose, onRestored }: { entry: KBEntry; canRestore: boolean; onClose: () => void; onRestored: () => void }) {
  const { toast } = useUi()
  const q = useAsync(() => server_get_request(`${kb_url}/${entry.id}/versions`) as Promise<List<{ id: number; title: string; content: string; created_by: string; created_at: string }>>, [entry.id])
  async function restore(id: number) {
    try { await server_post_request(`${kb_url}/${entry.id}/restore/${id}`); toast('Version restored'); onRestored() } catch (e) { toast(errMsg(e), true) }
  }
  return (
    <Modal wide title={`History · ${entry.title}`} onClose={onClose}>
      {q.loading && <Loading />}
      <div className="col">
        {q.data?.results.map((v, i) => (
          <Card key={v.id}>
            <div className="row"><b className="grow">{v.title}</b><span className="muted">{fmtDateTime(v.created_at)} · {v.created_by}</span>
              {i === 0 ? <Badge tone="ok">Current</Badge> : canRestore && <Btn size="sm" onClick={() => restore(v.id)}>Restore</Btn>}</div>
            <p style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap' }}>{v.content}</p>
          </Card>
        ))}
      </div>
    </Modal>
  )
}

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { user } = useAuth()
  const { branch } = useBranches()
  const { toast } = useUi()
  const [text, setText] = useState('')
  const [target, setTarget] = useState<string>(branch !== 'all' ? branch : user.role === 'super_admin' ? 'all' : String(user.branches[0] ?? ''))
  const [busy, setBusy] = useState(false)
  const rows = parseCsv(text)
  const header = rows[0]?.map((h) => h.trim().toLowerCase()) ?? []
  const hasHeader = header.includes('title') && header.includes('content')
  const body = hasHeader ? rows.slice(1) : rows
  const idx = (n: string, d: number) => (hasHeader && header.includes(n) ? header.indexOf(n) : d)
  const entries = body.map((r) => ({ title: r[idx('title', 0)]?.trim(), category: r[idx('category', 1)]?.trim().toLowerCase(), content: r[idx('content', 2)]?.trim(), tags: r[idx('tags', 3)]?.trim() ?? '' })).filter((e) => e.title && e.content)
  async function go() {
    setBusy(true)
    try {
      const r = await server_post_request(`${kb_url}/import`, { branch: target === 'all' ? null : Number(target), entries })
      toast(`${r.created} entries imported`); onDone()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  return (
    <Modal wide title="Import entries from CSV" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={!entries.length} onClick={go}>Import {entries.length || ''} entries</Btn></>}>
      <div className="col gap-lg">
        <div className="row wrap">
          <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()) }} aria-label="CSV file" />
          <span className="muted">or paste below</span>
        </div>
        <textarea className="textarea mono" style={{ minHeight: 160 }} value={text} onChange={(e) => setText(e.target.value)}
                  placeholder={'title,category,content,tags\n"Pool hours",amenity,"The pool is open 6 AM to 10 PM.","pool, swimming"'} />
        <div className="hint">Columns: <span className="mono">title, category, content, tags</span> (header row optional). Categories: {CATS.join(', ')}.</div>
        <Field label="Import into">
          {user.role === 'super_admin' ? <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}><option value="all">All branches (group-wide)</option><BranchOptions /></select>
            : <BranchSelect value={target} onChange={setTarget} />}
        </Field>
        {text && <div className="banner info">{entries.length} valid {entries.length === 1 ? 'entry' : 'entries'} found{rows.length - (hasHeader ? 1 : 0) - entries.length > 0 ? `; ${rows.length - (hasHeader ? 1 : 0) - entries.length} skipped (missing title or content)` : ''}.</div>}
      </div>
    </Modal>
  )
}

function TestBox() {
  const { branch } = useBranches()
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [res, setRes] = useState<{ reply: string; retrieved: { id: number; title: string; score: number; category: string }[] } | null>(null)
  async function ask() {
    if (!msg.trim()) return
    setBusy(true); setErr('')
    try { setRes(await server_post_request(`${agent_url}/test`, { message: msg, branch: branch !== 'all' ? Number(branch) : undefined })) } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Card className="col">
      <div className="banner info">Type what a guest might ask, in English or Hindi. You'll see which entries the voice agent's search finds and the reply the agent would give. No call is placed.</div>
      <div className="row">
        <input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ask()} placeholder="e.g. Do you allow pets? / चेक-इन का समय क्या है?" aria-label="Test question" />
        <Btn variant="primary" icon="send" busy={busy} onClick={ask}>Ask</Btn>
      </div>
      {err && <ErrorBox message={err} />}
      {res && (
        <div className="grid g2">
          <div><div className="label" style={{ marginBottom: 6 }}>Agent would say</div><div className="msg agent" style={{ maxWidth: '100%' }}>{res.reply}</div></div>
          <div><div className="label" style={{ marginBottom: 6 }}>Entries retrieved</div>
            {res.retrieved.length ? res.retrieved.map((r) => <div key={r.id} className="row" style={{ marginBottom: 4 }}><Badge tone="indigo">{cap(r.category)}</Badge><span className="grow">{r.title}</span><span className="muted num">match {Math.round(r.score * 100)}%</span></div>)
              : <span className="muted">Nothing matched — the agent would offer to transfer the call. Add an entry to cover this question.</span>}
          </div>
        </div>
      )}
    </Card>
  )
}
