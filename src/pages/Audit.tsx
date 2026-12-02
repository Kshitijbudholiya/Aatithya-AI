import { useEffect, useRef, useState } from 'react'
import { audit_url, server_get_request } from '../services/ServiceConnection'
import type { Paged } from '../types'
import { Badge, Card, Empty, ErrorBox, Icon, Loading, PageHead, Pager } from '../ui'
import { fmtDateTime, useAsync, useDebounced } from '../util'

interface Entry { id: number; user: string; action: string; target: string; detail: string; branch: string; created_at: string }
const PAGE = 30
const tone = (a: string) => (/delete|archive|end|disable|rollback/.test(a) ? 'danger' : /create|publish|import/.test(a) ? 'teal' : /listen|view/.test(a) ? 'indigo' : '')

export default function Audit() {
  const [q, setQ] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q)
  const list = useAsync(() => server_get_request(audit_url, { q: dq, from, to, page, page_size: PAGE }) as Promise<Paged<Entry>>, [dq, from, to, page])
  const first = useRef(true)
  useEffect(() => { if (first.current) { first.current = false; return } setPage(1) }, [dq, from, to])
  return (
    <>
      <PageHead title="Audit Log" sub="Who did what, and when — logins, edits, exports, listening to calls and ending them" />
      <Card pad={false}>
        <div className="row wrap" style={{ padding: 14 }}>
          <div className="row" style={{ position: 'relative', flex: '1 1 240px' }}>
            <span style={{ position: 'absolute', left: 10, color: 'var(--faint)', display: 'flex' }}><Icon name="search" size={16} /></span>
            <input className="input" style={{ paddingLeft: 32 }} placeholder="Search user, action or detail…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search audit log" />
          </div>
          <input className="input sm" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <input className="input sm" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        </div>
        {list.error && <div style={{ padding: '0 14px 14px' }}><ErrorBox message={list.error} retry={list.reload} /></div>}
        <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>User</th><th>Action</th><th>Target</th><th>Details</th></tr></thead><tbody>
          {list.data?.results.map((e) => (
            <tr key={e.id}><td className="num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(e.created_at)}</td><td><b>{e.user || 'system'}</b></td><td><Badge tone={tone(e.action)}>{e.action}</Badge></td><td>{e.target}{e.branch && <div className="muted" style={{ fontSize: 12 }}>{e.branch}</div>}</td><td className="muted" style={{ maxWidth: 360 }}>{e.detail}</td></tr>
          ))}
        </tbody></table>
        {list.loading && !list.data && <Loading />}
        {list.data && !list.data.results.length && <Empty title="No entries" />}</div>
        {list.data && <Pager page={page} size={PAGE} count={list.data.count} onPage={setPage} />}
      </Card>
    </>
  )
}
