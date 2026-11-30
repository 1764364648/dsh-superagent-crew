/** Frame-wide Super Agent workflow dock: who is on stage, which step, and which gate is holding the project. */
import { useEffect, useMemo, useState } from 'react'
import type { LiveProjectView, LiveProjectsView } from '../app/views/projects-live.ts'

const STEP: Record<string, string> = {
  pending: '待派', active: '进行中', done: '完成', blocked: '阻塞',
}
const PROJECT: Record<string, string> = {
  draft: '草稿', active: '进行中', blocked: '阻塞', completed: '完成', cancelled: '取消',
  'awaiting-review': '待评审', 'awaiting-owner': '待负责人',
}
const GATE: Record<string, string> = {
  pending: '待审', 'awaiting-review': '待评审', passed: '通过', failed: '未过', blocked: '阻塞', skipped: '跳过',
}
const dot = (status: string): string => status === 'done' || status === 'passed' ? '#3fb950'
  : status === 'active' || status === 'pending' ? '#d29922'
  : status === 'blocked' || status === 'failed' ? '#f85149' : '#8b949e'

function useLive() {
  const [data, setData] = useState<LiveProjectsView>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const response = await fetch('/orchestrator/api/governance/live', {
          headers: { 'x-orchestrator-request': '1' }, cache: 'no-store',
        })
        if (!response.ok) throw new Error(response.status === 404 ? 'Super Agent 未运行' : `HTTP ${response.status}`)
        const next = await response.json() as LiveProjectsView
        if (alive) { setData(next); setError(undefined) }
      } catch (failure) {
        if (alive) setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        if (alive) timer = setTimeout(load, 4000)
      }
    }
    void load()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [])
  return { data, error }
}

function NodeRow({ node, current }: { node: LiveProjectView['nodes'][number]; current: boolean }) {
  return <div style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 22,
    padding: current ? '3px 6px' : '1px 6px', borderRadius: 6, background: current ? 'rgba(210,153,34,.13)' : 'transparent' }}>
    <span style={{ width: 6, height: 6, borderRadius: 99, flex: 'none', background: dot(node.status) }} />
    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      color: current ? '#e6edf3' : '#8b949e', fontWeight: current ? 600 : 400 }}>{node.role}</span>
    <span style={{ maxWidth: 88, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#c9d1d9' }}>
      {node.owner ?? '空缺'}</span>
    <span style={{ width: 36, textAlign: 'right', color: dot(node.status), fontSize: 11 }}>{STEP[node.status] ?? node.status}</span>
  </div>
}

function Card({ project, openPanel, defaultOpen = false }: { project: LiveProjectView; openPanel: () => void; defaultOpen?: boolean }) {
  const active = project.status === 'active' || project.status === 'awaiting-review'
  const [expanded, setExpanded] = useState(active || defaultOpen)
  useEffect(() => { if (active) setExpanded(true) }, [active])
  const shown = expanded ? project.nodes : project.nodes.slice(0, Math.max(0, project.step))
  return <div style={{ border: '1px solid rgba(240,246,252,.12)', borderRadius: 10, overflow: 'hidden',
    background: active ? 'rgba(22,27,34,.96)' : 'rgba(13,17,23,.9)' }}>
    <button type="button" onClick={() => setExpanded(value => !value)} style={{ all: 'unset', boxSizing: 'border-box',
      display: 'block', width: '100%', cursor: 'pointer', padding: '9px 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ width: 7, height: 7, borderRadius: 99, background: dot(project.status === 'active' ? 'active' : project.status) }} />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          fontWeight: 650, fontSize: 13, color: '#e6edf3' }}>{project.title}</span>
        <span style={{ color: '#8b949e', fontSize: 11 }}>{expanded ? '收起' : '展开'}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, color: '#8b949e', fontSize: 11 }}>
        <span>{PROJECT[project.status] ?? project.status}</span>
        <span>{project.step}/{project.total} 步</span>
        {project.blocked > 0 && <span style={{ color: '#f85149' }}>{project.blocked} 阻塞</span>}
      </div>
      {project.current && <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
        <span style={{ color: '#d29922', fontSize: 11, flex: 'none' }}>当前进场</span>
        <span style={{ color: '#e6edf3', fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis',
          whiteSpace: 'nowrap' }}>{project.current.role} · {project.current.owner ?? '待补位'}</span>
      </div>}
    </button>
    {expanded && <div style={{ padding: '0 8px 8px' }}>
      {shown.map(item => <NodeRow key={item.id} node={item} current={item.id === project.current?.id} />)}
      {project.nodes.length > shown.length && <div style={{ color: '#8b949e', fontSize: 11, padding: '2px 6px' }}>
        还有 {project.nodes.length - shown.length} 步未展开</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {project.gates.map(gate => <span key={gate.id} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 99,
          border: `1px solid ${dot(gate.status)}55`, color: dot(gate.status) }}>
          {gate.label} {GATE[gate.status] ?? gate.status}{gate.blockers ? ` · ${gate.blockers}` : ''}</span>)}
      </div>
      {project.events.length > 0 && <div style={{ marginTop: 7, borderTop: '1px solid rgba(240,246,252,.08)', paddingTop: 6 }}>
        {project.events.slice(-2).map((event, index) => <div key={index} style={{ color: '#8b949e', fontSize: 10,
          lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {new Date(event.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} {event.detail}
        </div>)}
      </div>}
      <button type="button" onClick={openPanel} style={{ all: 'unset', cursor: 'pointer', color: '#58a6ff',
        fontSize: 11, marginTop: 7 }}>打开 Super Agent 治理页 →</button>
    </div>}
  </div>
}

/** Fixed dock, deliberately outside every column so it follows the conversation and the Super Agent panel alike. */
export function WorkflowDock({ openPanel }: { openPanel: () => void }) {
  const { data, error } = useLive()
  const [hidden, setHidden] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const running = useMemo(() => data?.projects.filter(project => project.status === 'active'
    || project.status === 'awaiting-review').length ?? 0, [data])
  if (hidden) return <div style={{ position: 'fixed', right: 14, bottom: 14, zIndex: 2147483000 }}>
    <button type="button" onClick={() => setHidden(false)} style={{ all: 'unset', cursor: 'pointer', padding: '6px 10px',
      borderRadius: 999, background: 'rgba(22,27,34,.94)', border: '1px solid rgba(240,246,252,.16)', color: '#e6edf3',
      fontSize: 12, boxShadow: '0 4px 18px rgba(0,0,0,.35)' }}>工作流 {running ? `· ${running}` : ''}</button>
  </div>
  return <><style>{`
.dsh-workflow-dock{position:fixed;left:300px;bottom:16px;z-index:2147483000;width:360px;max-height:min(72vh,620px);display:flex;flex-direction:column;gap:8px}
@media(max-width:900px){.dsh-workflow-dock{left:12px;right:12px;width:auto;bottom:88px;max-height:52vh}}
`}</style><aside className='dsh-workflow-dock' style={{ fontFamily:
    '-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif', color: '#c9d1d9' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10,
      background: 'rgba(22,27,34,.96)', border: '1px solid rgba(240,246,252,.14)', boxShadow: '0 8px 24px rgba(0,0,0,.4)' }}>
      <span style={{ width: 8, height: 8, borderRadius: 99, background: error ? '#f85149' : '#3fb950' }} />
      <span style={{ flex: 1, fontSize: 13, fontWeight: 700, color: '#e6edf3' }}>Super Agent 工作流</span>
      <span style={{ fontSize: 11, color: '#8b949e' }}>{error ? '离线' : `${data?.projects.length ?? 0} 个项目${running ? ` · ${running} 在跑` : ''}`}</span>
      <button type="button" onClick={() => setCollapsed(value => !value)} style={{ all: 'unset', cursor: 'pointer',
        color: '#8b949e', fontSize: 11 }}>{collapsed ? '展开' : '收起'}</button>
      <button type="button" onClick={() => setHidden(true)} aria-label="关闭工作流浮层" style={{ all: 'unset',
        cursor: 'pointer', color: '#8b949e', fontSize: 16, lineHeight: 1 }}>×</button>
    </div>
    {!collapsed && <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 2 }}>
      {error && <div style={{ padding: 10, borderRadius: 8, border: '1px solid #f8514955', background: 'rgba(248,81,73,.08)',
        color: '#ffa198', fontSize: 12 }}>{error}</div>}
      {!error && data?.projects.length === 0 && <div style={{ padding: 12, borderRadius: 8, background: 'rgba(22,27,34,.9)',
        border: '1px solid rgba(240,246,252,.12)', color: '#8b949e', fontSize: 12 }}>暂无运行中的项目。</div>}
      {data?.projects.map((project, index) => <Card key={project.id} project={project} openPanel={openPanel} defaultOpen={index === 0} />)}
    </div>}
  </aside></>
}

