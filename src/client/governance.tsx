/** Governance console: project intake and delivery detail first, then approvals, health, capacity, policy, registry, runs, eval and audit. */
import { Fragment, useEffect, useState } from 'react'
import { usePoll, type Call, type GovernanceView, type WorkforceView } from './api.ts'
import { Block, Chip, ConsoleHead, Empty, Metric, Tag } from './console-kit.tsx'
import { Button, Icon, Input, Modal } from './controls.tsx'
import { usePanel } from './provider.tsx'
import { ConfirmButton, LoadState, SessionButton } from './widgets.tsx'
import { FOLLOW_KEY, FOLLOW_PROJECT_KEY } from './follow.ts'
import type { ProjectPlanInput, ProjectStaffing } from '../app/projects.ts'
import { gateSignatureReason, gateUpstreamDigest } from '../app/projects.ts'
import { workerSessionId } from '../core/session-id.ts'

const at = (value: string | undefined): string => value ? new Date(value).toLocaleString() : '—'
const count = (value: number): string => value.toLocaleString()
const cny = (value: number): string => `¥${value.toFixed(2)}`
const minutes = (value: number | null): string => value === null ? '—' : `${value.toFixed(1)}m`
const percent = (value: number, limit: number): string => limit > 0 ? `${Math.min(100, Math.round(value / limit * 100))}%` : '—'

const projectState: Record<string, string> = { planned: '待立项确认', blocked: '有阻塞', active: '执行中',
  'awaiting-review': '等待门禁判定', 'awaiting-owner': '等待发布确认', completed: '已完成', cancelled: '已取消' }
const itemState: Record<string, string> = { pending: '待开始', ready: '可开始', active: '执行中', done: '已完成', blocked: '阻塞' }
const gateState: Record<string, string> = { pending: '待过门', 'awaiting-review': '待判定', passed: '已通过', failed: '未通过',
  'awaiting-owner': '等你确认', waived: '不适用' }
/** Server blocker lines carry raw gate states; show the same words the chips use. */
const blockerLabel = (blocker: string): string =>
  blocker.replace(/（当前：([a-z-]+)）/g, (_all, code: string) => `（现在${gateState[code] ?? code}）`)
const checksState: Record<string, string> = { passed: '检查已通过', pending: '等待检查', failed: '检查未通过' }
const checkKinds = ['typecheck', 'build', 'unit', 'integration', 'sast', 'secret', 'dependency', 'mutation', 'property',
  'differential', 'fuzz', 'formal'] as const

const toneOfProject = (status: string): 'ok' | 'live' | 'bad' | 'quiet' =>
  status === 'completed' ? 'ok' : status === 'blocked' || status === 'cancelled' ? 'bad' : status === 'planned' ? 'quiet' : 'live'
const toneOfGate = (status: string): 'ok' | 'live' | 'bad' | 'quiet' =>
  status === 'passed' ? 'ok' : status === 'failed' ? 'bad' : status === 'pending' || status === 'waived' ? 'quiet' : 'live'

/**
 * Three kinds of gate still end in a person's click: the design gate of feature / ui / security, the security gate
 * (always), and the release signature. The copy lives beside the gate definitions in `projects.ts` so the rule and the
 * sentence can be tested together; the panel only renders it.
 */
const humanGateReason = gateSignatureReason
const toneOfItem = (status: string): 'ok' | 'live' | 'bad' | 'quiet' =>
  status === 'done' ? 'ok' : status === 'blocked' ? 'bad' : status === 'pending' ? 'quiet' : 'live'

/** One rule per line: `text` or `path-glob | text`; blank lines and blank text are dropped. */
const parseRuleLines = (text: string): { path?: string; text: string }[] => text.split('\n').map(line => line.trim())
  .filter(Boolean).flatMap(line => {
    const [path, ...rest] = line.split('|')
    const ruleText = rest.length ? rest.join('|').trim() : line
    const rulePath = (path ?? '').trim()
    return ruleText ? [{ ...(rest.length && rulePath ? { path: rulePath } : {}), text: ruleText }] : []
  })

/** One known non-issue per line: `path-glob` or `path-glob | reason`, or `path-glob | issue-text | reason`. */
const parseIgnoreLines = (text: string): { path: string; issue?: string; reason?: string }[] => text.split('\n').map(line => line.trim())
  .filter(Boolean).flatMap(line => {
    const [path, ...rest] = line.split('|')
    const pattern = (path ?? '').trim()
    if (!pattern) return []
    const parts = rest.map(part => part.trim())
    const issue = parts.length >= 2 ? parts[0] : ''
    const reason = parts.length >= 2 ? parts.slice(1).join('|') : parts[0] ?? ''
    return [{ path: pattern, ...(issue ? { issue } : {}), ...(reason ? { reason } : {}) }]
  })
const boundedNumber = (value: string, fallback: number, lower: number, upper: number): number => {
  const text = value.trim()
  const parsed = Number(text)
  if (!text || !Number.isFinite(parsed)) return fallback
  return Math.max(lower, Math.min(upper, Math.round(parsed)))
}

function Projects({ data, reload }: { data: GovernanceView; reload: () => Promise<void> }) {
  const { call, notify, navigate } = usePanel()
  const workforce = usePoll(() => call('GET workforce'), [])
  const [pinnedWakerIds, setPinnedWakerIds] = useState<string[]>([])
  const [newWakerName, setNewWakerName] = useState('')
  const [newWakerRole, setNewWakerRole] = useState('')
  const [addingWaker, setAddingWaker] = useState(false)
  const [requirement, setRequirement] = useState('')
  const [title, setTitle] = useState('')
  const [typeChoice, setTypeChoice] = useState('')
  const [riskChoice, setRiskChoice] = useState('')
  const [repository, setRepository] = useState('')
  const [repositories, setRepositories] = useState<{ nameWithOwner: string; private: boolean; defaultBranch: string }[]>([])
  const [loadingRepositories, setLoadingRepositories] = useState(false)
  const [issueUrl, setIssueUrl] = useState('')
  const [releaseCommands, setReleaseCommands] = useState('')
  const [releaseEnvironment, setReleaseEnvironment] = useState('production')
  const [releaseRollback, setReleaseRollback] = useState('')
  const [releaseMonitor, setReleaseMonitor] = useState('')
  const [qualityCommands, setQualityCommands] = useState('')
  const [defectNotes, setDefectNotes] = useState<Record<string, { rootCause: string; regressionCase: string }>>({})
  const [deferring, setDeferring] = useState<{ projectId: string; defectId: string; reason: string } | null>(null)
  const [verificationEnabled, setVerificationEnabled] = useState(true)
  const [verificationMode, setVerificationMode] = useState<'auto' | 'single-model' | 'multi-model'>('auto')
  const [minReviewerModels, setMinReviewerModels] = useState('1')
  const [reviewPasses, setReviewPasses] = useState<'auto' | '1' | '2'>('auto')
  const [maxDiffLines, setMaxDiffLines] = useState('200')
  const [maxReviewDiffLines, setMaxReviewDiffLines] = useState('400')
  const [mutationThreshold, setMutationThreshold] = useState('80')
  const [requiredChecks, setRequiredChecks] = useState('')
  const [maxContextFiles, setMaxContextFiles] = useState('6')
  const [maxContextChars, setMaxContextChars] = useState('48000')
  const [sastBaseline, setSastBaseline] = useState('.dsh/sast-baseline.json')
  const [reviewRules, setReviewRules] = useState('')
  const [knownNonIssues, setKnownNonIssues] = useState('')
  const [confidenceThreshold, setConfidenceThreshold] = useState('0')
  const [maxReviewTokens, setMaxReviewTokens] = useState('250000')
  const [maxReviewMinutes, setMaxReviewMinutes] = useState('0')
  const [allowRiskAcceptance, setAllowRiskAcceptance] = useState(true)
  const [reviewJson, setReviewJson] = useState('')
  const [riskReason, setRiskReason] = useState('')
  const [releaseEvidence, setReleaseEvidence] = useState('')
  const [selected, setSelected] = useState<string | undefined>()
  const [prUrl, setPrUrl] = useState('')
  const [gateEvidence, setGateEvidence] = useState<Record<string, string>>({})
  const [digestOpenMap, setDigestOpen] = useState<Record<string, boolean>>({})
  const [programTitle, setProgramTitle] = useState('')
  const [programMode, setProgramMode] = useState<'sequential' | 'parallel'>('sequential')
  const [programTargets, setProgramTargets] = useState('')
  const [externalSource, setExternalSource] = useState<'jira' | 'linear'>('jira')
  const [externalTitle, setExternalTitle] = useState('')
  const [externalDescription, setExternalDescription] = useState('')
  const [externalRef, setExternalRef] = useState('')
  const [busy, setBusy] = useState(false)
  const current = data.projects.find(project => project.id === selected) ?? data.projects[0]
  /** The one node that currently holds the baton; its session is the project workspace the person should look at. */
  const baton = current?.workItems.find(item => item.status === 'active')
  const [follow, setFollow] = useState(() => { try { return localStorage.getItem(FOLLOW_KEY) !== '0' } catch { return true } })
  const changeFollow = (on: boolean) => {
    setFollow(on)
    try { localStorage.setItem(FOLLOW_KEY, on ? '1' : '0') } catch { /* Storage may be disabled. */ }
  }
  // The follower at plugin scope watches the project whose detail page was opened last; this page names it.
  useEffect(() => {
    if (!current) return
    try { localStorage.setItem(FOLLOW_PROJECT_KEY, current.id) } catch { /* Storage may be disabled. */ }
  }, [current?.id])
  /**
   * The step that takes the baton after the current one, in plan order. Its Session only exists once the project
   * manager dispatches it, so the block that shows it says so instead of offering a button that cannot work.
   */
  const planned = current?.workItems ?? []
  const batonAt = baton ? planned.findIndex(item => item.id === baton.id) : -1
  const nextItem = (batonAt >= 0 ? planned.slice(batonAt + 1) : planned)
    .find(item => item.status === 'pending' || item.status === 'blocked' || item.status === 'active')
  const nextAt = nextItem ? planned.findIndex(item => item.id === nextItem.id) : -1
  /** The earlier steps the next one still waits for, named by position so the block reads as a relay. */
  const nextWaiting = nextItem ? nextItem.dependsOn.flatMap(dep => {
    const at = planned.findIndex(other => other.id === dep)
    return at >= 0 && planned[at]!.status !== 'done' ? [`第 ${at + 1} 棒`] : []
  }) : []
  const enabledWakers = workforce.data?.wakers.filter(waker => waker.enabled) ?? []
  const addWaker = async () => {
    const name = newWakerName.trim(), role = newWakerRole.trim()
    if (!name || !role || addingWaker) return
    setAddingWaker(true)
    try {
      const view: WorkforceView = await call('POST workforce/wakers', { body: { draft: {
        name, role, brief: `用户在立项页新增：${role}`, match: [role], enabled: true,
        instruction: `你是用户在立项页新增的「${role}」。按岗位职责承接任务，交付可核对的产物；不越权改写其他岗位的结论。`,
      } } })
      await workforce.reload()
      const created = view.wakers.find(waker => waker.name === name)
      if (created) setPinnedWakerIds(ids => [...new Set([...ids, created.id])])
      setNewWakerName(''); setNewWakerRole('')
      notify(`已添加专家 ${name}，并勾选为本项目指定上场。`)
    } catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setAddingWaker(false) }
  }

  const loadRepositories = async () => {
    setLoadingRepositories(true)
    try { setRepositories(await call('GET github/repositories')) }
    catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setLoadingRepositories(false) }
  }

  const reviewerChannel = current?.team.find(member => member.role === 'reviewer')
  const advancedChanges = [
    typeChoice !== '', riskChoice !== '',
    !verificationEnabled, verificationMode !== 'auto', minReviewerModels !== '1', reviewPasses !== 'auto',
    maxDiffLines !== '200', maxReviewDiffLines !== '400', mutationThreshold !== '80', requiredChecks.trim() !== '',
    maxContextFiles !== '6', maxContextChars !== '48000', sastBaseline.trim() !== '.dsh/sast-baseline.json',
    confidenceThreshold !== '0', maxReviewTokens !== '250000', maxReviewMinutes !== '0',
    !allowRiskAcceptance, reviewRules.trim() !== '', knownNonIssues.trim() !== '',
  ].filter(Boolean).length
  const act = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await work(); await reload() }
    catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  const create = () => act(async () => {
    const rules = parseRuleLines(reviewRules)
    const ignored = parseIgnoreLines(knownNonIssues)
    // Two-stage staffing: the project opens with the product manager alone. Head-count is only an honest number once
    // the brief exists, so the project-manager model fills the remaining seats after it reads that brief.
    const project = await call('POST governance/projects', { body: { requirement: requirement.trim(),
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(typeChoice ? { type: typeChoice as ProjectPlanInput['type'] } : {}),
      ...(riskChoice ? { risk: riskChoice as ProjectPlanInput['risk'] } : {}),
      ...(repository.trim() ? { repository: repository.trim() } : {}),
      staffingStage: 'brief',
      verification: { enforced: verificationEnabled, mode: verificationMode,
        minReviewerModels: boundedNumber(minReviewerModels, 1, 1, 4),
        ...(reviewPasses === 'auto' ? {} : { reviewPasses: (reviewPasses === '1' ? 1 : 2) as 1 | 2 }),
        ...(requiredChecks.trim() ? { required: requiredChecks.split(/[,，\s]+/).map(item => item.trim())
          .filter((item): item is typeof checkKinds[number] => (checkKinds as readonly string[]).includes(item)) } : {}),
        maxDiffLines: boundedNumber(maxDiffLines, 200, 10, 2000),
        maxReviewDiffLines: boundedNumber(maxReviewDiffLines, 400, 100, 2000),
        mutationThreshold: boundedNumber(mutationThreshold, 80, 0, 100),
        maxContextFiles: boundedNumber(maxContextFiles, 6, 0, 40),
        maxContextChars: boundedNumber(maxContextChars, 48_000, 20_000, 400_000),
        sastBaseline: sastBaseline.trim(),
        confidenceThreshold: boundedNumber(confidenceThreshold, 0, 0, 100),
        maxReviewTokens: boundedNumber(maxReviewTokens, 0, 0, 10_000_000),
        maxReviewMinutes: boundedNumber(maxReviewMinutes, 0, 0, 240),
        ...(rules.length ? { rules } : {}), ...(ignored.length ? { knownNonIssues: ignored } : {}),
        allowRiskAcceptance } } })
    notify(`已立项：先由产品经理 ${project.team.map(member => member.profileName ?? '空缺').join('、')} 出方案；`
      + '方案交付后由项目经理模型按方案定编制，不再按一句需求先定人数。')
    setRequirement(''); setTitle(''); setTypeChoice(''); setRiskChoice(''); setRepository(''); setRequiredChecks(''); setPinnedWakerIds([]); setSelected(project.id)
  })
  const createFromIssue = () => act(async () => {
    const project = await call('POST governance/projects/intake/github-issue', { body: { url: issueUrl.trim() } })
    setIssueUrl(''); setSelected(project.id)
  })
  const startProgram = (id: string) => act(() => call('POST governance/programs/:id/start', { id, body: {} }))
  // Second staffing stage: the brief is done, so the project-manager model can be asked again without re-planning.
  const staff = (id: string) => act(() => call('POST governance/projects/:id/staff', { id, body: {} }))
  const refreshIntake = (id: string) => act(() => call('POST governance/projects/:id/intake/refresh', { id, body: {} }))
  const createProgram = () => act(async () => {
    const targets = programTargets.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [repo, ...rest] = line.split('|')
      return { repository: (repo ?? '').trim(), requirement: rest.join('|').trim() }
    })
    if (targets.length < 2) { notify('多仓项目至少两行，每行格式：仓库绝对路径 | 该仓库的需求'); return }
    if (targets.some(target => !target.repository || !target.requirement)) { notify('每行都必须有仓库和需求，格式：owner/name 或绝对路径 | 需求'); return }
    const projects = await call('POST governance/programs', { body: { title: programTitle.trim() || '多仓协同交付', mode: programMode, targets } })
    setProgramTargets(''); setProgramTitle(''); setSelected(projects[0]?.id)
  })
  const createExternal = () => act(async () => {
    if (!externalTitle.trim() || !externalDescription.trim()) { notify('外部需求必须有标题和正文。'); return }
    const project = await call('POST governance/projects/intake/:source', { source: externalSource,
      body: { title: externalTitle.trim(), description: externalDescription.trim(),
        ...(externalRef.trim() ? { ref: externalRef.trim() } : {}), ...(repository.trim() ? { repository: repository.trim() } : {}) } })
    setExternalTitle(''); setExternalDescription(''); setExternalRef(''); setSelected(project.id)
  })
  const reopen = (id: string, itemId: string) =>
    act(() => call('POST governance/projects/:id/items/:itemId/reopen', { id, itemId, body: { reason: '面板手动重开：重新派工' } }))
  const start = (id: string) => act(async () => {
    const result = await call('POST governance/projects/:id/start', { id, body: {} })
    // The frame answers "not now" with a reason rather than a failure; say it instead of leaving a silent click.
    if (result && typeof result === 'object' && 'started' in result && result.started === false) notify(`这一棒还不能派：${result.reason}`)
  })
  const judgeGate = (id: string, gateId: string, state: 'approved' | 'denied') => {
    const evidence = (gateEvidence[gateId] ?? '').trim()
    if (state === 'denied' && !evidence) { notify('拒绝必须写理由，说明哪一项没通过。'); return }
    act(() => call('POST governance/projects/:id/gates/:gateId', { id, gateId, body: { state, ...(evidence ? { evidence } : {}) } }))
  }
  const release = (id: string, state: 'approved' | 'denied') => {
    const evidence = (gateEvidence.release ?? '').trim()
    if (state === 'denied' && !evidence) { notify('拒绝发布必须写理由。'); return }
    act(() => call('POST governance/projects/:id/release', { id, body: { state, ...(evidence ? { evidence } : {}) } }))
  }
  const attachPullRequest = (id: string) =>
    act(() => call('POST governance/projects/:id/pull-request', { id, body: { url: prUrl.trim() } }))
  const refreshPullRequest = (id: string) =>
    act(() => call('POST governance/projects/:id/pull-request/refresh', { id, body: {} }))
  const retryIntegration = (id: string) =>
    act(() => call('POST governance/projects/:id/integration/retry', { id, body: {} }))
  const runQuality = (id: string) => {
    const lines = qualityCommands.split('\n').map(line => line.trim()).filter(Boolean)
    if (!lines.length) { notify('至少写一条质量检查命令。'); return }
    const checks = lines.map(line => {
      const match = line.match(/^([a-z][a-z-]{2,20}):\s*(.+)$/i)
      const kind = match && (checkKinds as readonly string[]).includes(match[1]!.toLowerCase()) ? match[1]!.toLowerCase() : undefined
      return { ...(kind ? { kind } : {}), command: match && kind ? match[2]!.trim() : line }
    })
    act(() => call('POST governance/projects/:id/quality/run', { id, body: { checks } }))
  }
  // 缺陷关单要根因和回归用例；面板上直接补，不必改数据库。
  const savePrevention = (id: string, defectId: string) => {
    const draft = defectNotes[defectId] ?? { rootCause: '', regressionCase: '' }
    const body: { rootCause?: string; regressionCase?: string } = {}
    if (draft.rootCause.trim()) body.rootCause = draft.rootCause.trim()
    if (draft.regressionCase.trim()) body.regressionCase = draft.regressionCase.trim()
    if (!body.rootCause && !body.regressionCase) { notify('根因和回归用例至少要填一项。'); return }
    act(() => call('POST governance/projects/:id/defects/:defectId/prevention', { id, defectId, body }))  }
  const saveDefer = () => {
    if (!deferring) return
    if (deferring.reason.trim().length < 10) { notify('接受风险必须写清原因、影响范围和补偿措施（至少 10 个字）。'); return }
    const target = deferring
    setDeferring(null)
    act(() => call('POST governance/projects/:id/defects/:defectId/defer',
      { id: target.projectId, defectId: target.defectId, body: { reason: target.reason.trim() } }))
  }
  const recordReview = (id: string) => {
    if (!reviewJson.trim()) { notify('先粘贴审查 JSON。'); return }
    try {
      const parsed = JSON.parse(reviewJson)
      const pass = Number(parsed.pass) === 2 ? 2 : 1
      const body = { ...parsed }
      delete body.pass
      act(() => call('POST governance/projects/:id/reviews/:pass', { id, pass: String(pass) as '1' | '2', body }))
      setReviewJson('')
    } catch { notify('审查 JSON 解析失败。') }
  }
  const triageFinding = (id: string, pass: 1 | 2, findingId: string, decision: 'open' | 'resolved' | 'ignored') =>
    act(() => call('POST governance/projects/:id/reviews/:pass/findings/:findingId', { id, pass: String(pass) as '1' | '2',
      findingId, body: { decision } }))
  const postReviewComments = (id: string, pass: 1 | 2) =>
    act(() => call('POST governance/projects/:id/pull-request/review-comments', { id, body: { pass: String(pass) as '1' | '2' } }))
  const applyPolicy = () => act(async () => {
    if (!current) return
    await call('PUT governance/projects/:id/verification', { id: current.id, body: {
      maxDiffLines: boundedNumber(maxDiffLines, 200, 10, 2000), maxReviewDiffLines: boundedNumber(maxReviewDiffLines, 400, 100, 2000),
      mutationThreshold: boundedNumber(mutationThreshold, 80, 0, 100),
      maxContextFiles: boundedNumber(maxContextFiles, 6, 0, 40), maxContextChars: boundedNumber(maxContextChars, 48_000, 20_000, 400_000),
      sastBaseline: sastBaseline.trim(),
      confidenceThreshold: boundedNumber(confidenceThreshold, 0, 0, 100), maxReviewTokens: boundedNumber(maxReviewTokens, 250_000, 0, 10_000_000),
      maxReviewMinutes: boundedNumber(maxReviewMinutes, 0, 0, 240), rules: parseRuleLines(reviewRules),
      knownNonIssues: parseIgnoreLines(knownNonIssues) } })
    await reload()
    notify('验证策略已更新')
  })
  const acceptRisk = (id: string) => {
    if (riskReason.trim().length < 10) { notify('风险接受至少写 10 个字的原因和补偿措施。'); return }
    act(() => call('POST governance/projects/:id/risk-acceptance', { id, body: { reason: riskReason.trim() } }))
  }
  const runRelease = (id: string) => {
    if (!releaseEvidence.trim()) { notify('执行发布必须写发布说明或审批依据。'); return }
    const commands = releaseCommands.split('\n').map(line => line.trim()).filter(Boolean)
    const rollback = releaseRollback.split('\n').map(line => line.trim()).filter(Boolean)
    const monitor = releaseMonitor.split('\n').map(line => line.trim()).filter(Boolean)
    act(() => call('POST governance/projects/:id/release/run', { id,
      body: { evidence: releaseEvidence.trim(), environment: releaseEnvironment.trim() || 'production',
        ...(commands.length ? { commands } : {}), ...(rollback.length ? { rollback } : {}), ...(monitor.length ? { monitor } : {}) } }))
  }
  const rollbackRelease = (id: string) => {
    if (!releaseEvidence.trim()) { notify('执行回滚必须写原因。'); return }
    act(() => call('POST governance/projects/:id/release/rollback', { id, body: { evidence: releaseEvidence.trim() } }))
  }
  const cancel = (id: string) => act(() => call('DELETE governance/projects/:id', { id }))
  const doneCount = current ? current.workItems.filter(item => item.status === 'done').length : 0
  return <>
    <Block id="intake" title="项目立项" count={data.projects.length}
      hint="提需求 → 产品经理先出方案（目标、非目标、验收标准、边界）→ 方案交付后，项目经理模型按方案推导要开几个岗、谁上、什么顺序，再从现有数字员工里点名 → 给出 DRI、任务 DAG 与评审门。确认后才派人。"
      side={<span className="ct-muted">编制分两步：先开产品经理，方案出来再定人数</span>}>
      <label className="ct-label"><span>需求（必填）</span>
        <textarea className="dt-textarea" rows={4} maxLength={2000} value={requirement}
          placeholder="例：给订单看板增加导出功能，导出前脱敏，兼容 iOS 与 Android。"
          onChange={event => setRequirement(event.target.value)} /></label>
      <div className="ct-form-grid">
        <label className="ct-label"><span>项目名（可选）</span><Input value={title} maxLength={80} placeholder="留空自动取需求首句"
          onChange={event => setTitle(event.target.value)} /></label>
        <div className="ct-label"><span>GitHub 仓库或本地路径（可选）</span>
          <div className="ct-inline">
            <Input value={repository} maxLength={300} list="github-repository-options"
              placeholder="owner/name，如 octocat/Hello-World；或本地绝对路径" onChange={event => setRepository(event.target.value)} />
            <Button size="sm" disabled={loadingRepositories} onClick={() => { void loadRepositories() }}>
              {loadingRepositories ? '读取中…' : '读取账号仓库'}
            </Button>
          </div>
          <datalist id="github-repository-options">
            {repositories.map(item => <option key={item.nameWithOwner} value={item.nameWithOwner}>
              {item.private ? '私有' : '公开'}{item.defaultBranch ? ` · ${item.defaultBranch}` : ''}</option>)}
          </datalist>
        </div>
      </div>
      <div className="ct-inline">
        <span className="ct-muted" style={{ flex: 1, minWidth: 220 }}>
          立项只开产品经理一席，由它先把方案写出来；方案交付后，项目经理模型按这份方案推导人数、岗位和顺序（范围越大、交付物越多、可并行分支越多、风险或验收要求越高，通常会点更多人；小项目或强依赖工作可以只点一个人）。模型只从现有、已启用的数字员工里点名，服务端只校验姓名真实、岗位不重复，不用固定编组或规则名册兜底。
        </span>
        <Button variant="primary" size="sm" disabled={busy || !requirement.trim()} onClick={() => { void create() }}>
          {busy ? '立项中…' : '立项（先开产品经理）'}
        </Button>
      </div>
      <details className="ct-disclosure">
        <summary>高级设置（可选）{advancedChanges ? ` · 已自定义 ${advancedChanges} 项` : ' · 全部使用推荐默认'}</summary>
        <p className="ct-muted">不改也能直接立项；这里只覆盖默认策略。高风险的安全岗、安全门与单人发布签字不会被关掉。</p>
        <div className="ct-form-grid">
          <label className="ct-label"><span>项目类型</span>
            <select className="dt-select" value={typeChoice} onChange={event => setTypeChoice(event.target.value)}>
              <option value="">自动识别类型</option>
              <option value="feature">新功能</option><option value="bugfix">缺陷修复</option>
              <option value="architecture">架构改造</option><option value="ui">界面/体验</option>
              <option value="release">发布</option><option value="security">安全</option>
            </select></label>
          <label className="ct-label"><span>风险等级</span>
            <select className="dt-select" value={riskChoice} onChange={event => setRiskChoice(event.target.value)}>
              <option value="">自动评估风险</option><option value="low">低风险</option>
              <option value="medium">中风险</option><option value="high">高风险</option>
            </select></label>
          <label className="ct-label"><span>执行方式</span><small>串行接力：一次只上一个岗位，完成即交下一棒</small></label>
          <label className="ct-label"><span>发布签字人数</span><small>固定 1 人</small></label>
          <label className="ct-check ct-span2"><input type="checkbox" checked={verificationEnabled}
            onChange={event => setVerificationEnabled(event.target.checked)} /> 强验证（可跨模型）</label>
          <label className="ct-label ct-span2"><span>验证模式</span>
            <select className="dt-select" value={verificationMode}
              onChange={event => setVerificationMode(event.target.value as typeof verificationMode)}>
              <option value="auto">自动：reviewer 显式配置第二个模型才跨模型</option>
              <option value="multi-model">强制多模型：reviewer 必须显式配置不同模型</option>
              <option value="single-model">单模型：只切断上下文</option>
            </select></label>
          <label className="ct-label"><span>最少不同 reviewer 模型数</span>
            <Input value={minReviewerModels} onChange={event => setMinReviewerModels(event.target.value)} /></label>
          <label className="ct-label"><span>盲审遍数</span>
            <select className="dt-select" value={reviewPasses} onChange={event => setReviewPasses(event.target.value as typeof reviewPasses)}>
              <option value="auto">自动：高风险两遍，其余一遍</option>
              <option value="2">两遍盲审</option><option value="1">一遍盲审</option>
            </select></label>
          <label className="ct-label"><span>单块 diff 上限（行）</span>
            <Input value={maxDiffLines} onChange={event => setMaxDiffLines(event.target.value)} /></label>
          <label className="ct-label"><span>整包 diff 总上限（行）</span>
            <Input value={maxReviewDiffLines} onChange={event => setMaxReviewDiffLines(event.target.value)} /></label>
          <label className="ct-label"><span>变异分数阈值（%）</span>
            <Input value={mutationThreshold} onChange={event => setMutationThreshold(event.target.value)} /></label>
          <label className="ct-label"><span>必需证据</span>
            <Input value={requiredChecks} placeholder="留空自动：typecheck、build、unit…"
              onChange={event => setRequiredChecks(event.target.value)} /></label>
          <label className="ct-label"><span>盲审上下文文件数（0=只给 diff）</span>
            <Input value={maxContextFiles} onChange={event => setMaxContextFiles(event.target.value)} /></label>
          <label className="ct-label"><span>上下文总字符上限</span>
            <Input value={maxContextChars} onChange={event => setMaxContextChars(event.target.value)} /></label>
          <label className="ct-label"><span>SAST baseline 文件</span>
            <Input value={sastBaseline} onChange={event => setSastBaseline(event.target.value)} /></label>
          <label className="ct-label"><span>低置信度过滤阈值（0=不过滤）</span>
            <Input value={confidenceThreshold} onChange={event => setConfidenceThreshold(event.target.value)} /></label>
          <label className="ct-label"><span>单遍审查 token 上限</span>
            <Input value={maxReviewTokens} onChange={event => setMaxReviewTokens(event.target.value)} /></label>
          <label className="ct-label"><span>单遍审查分钟上限（0=不限制）</span>
            <Input value={maxReviewMinutes} onChange={event => setMaxReviewMinutes(event.target.value)} /></label>
          <label className="ct-check ct-span2"><input type="checkbox" checked={allowRiskAcceptance}
            onChange={event => setAllowRiskAcceptance(event.target.checked)} /> 允许高风险风险接受</label>
          <label className="ct-label ct-span2"><span>团队规则（每行一条，可写 glob | 规则）</span>
            <textarea className="dt-textarea" value={reviewRules} rows={2}
              placeholder="src/auth/** | 所有鉴权失败必须返回 403，不能回显用户是否存在"
              onChange={event => setReviewRules(event.target.value)} /></label>
          <label className="ct-label ct-span2"><span>已确认的非问题（glob | 原因，或 glob | 关键词 | 原因）</span>
            <textarea className="dt-textarea" value={knownNonIssues} rows={2}
              placeholder="src/generated/** | 自动生成，不手改"
              onChange={event => setKnownNonIssues(event.target.value)} /></label>
        </div>
      </details>
      <details className="ct-disclosure">
        <summary>指定上场专家（可选）· {enabledWakers.length} 人 · 不选就完全交给项目经理模型</summary>
        <p className="ct-muted">勾选的人一定进队；具体坐哪个岗位、这次总共几个人，都由项目经理模型决定。</p>
        <div className="ct-tags">
          {[...enabledWakers].sort((a, b) => Number(pinnedWakerIds.includes(b.id)) - Number(pinnedWakerIds.includes(a.id)))
            .map(waker => <label key={waker.id} className="ct-check" style={{ padding: '3px 8px', border: '1px solid var(--ct-line)', borderRadius: 6 }}>
              <input type="checkbox" checked={pinnedWakerIds.includes(waker.id)}
                onChange={event => setPinnedWakerIds(ids => event.target.checked ? [...new Set([...ids, waker.id])] : ids.filter(id => id !== waker.id))} />
              <span>{waker.name}</span><span className="ct-muted">{waker.role}</span>
            </label>)}
          {!enabledWakers.length && <span className="ct-muted">还没有启用中的数字员工；在下面新建一个，或去「数字员工」页管理。</span>}
        </div>
        <div className="ct-form-grid">
          <Input value={newWakerName} maxLength={40} placeholder="新专家名字，例如 接口联调工程师"
            onChange={event => setNewWakerName(event.target.value)} />
          <Input value={newWakerRole} maxLength={40} placeholder="岗位，例如 后端 / 接口联调"
            onChange={event => setNewWakerRole(event.target.value)} />
        </div>
        <Button size="sm" variant="outline" disabled={addingWaker || !newWakerName.trim() || !newWakerRole.trim()}
          onClick={() => { void addWaker() }}>{addingWaker ? '添加中…' : '添加并指定上场'}</Button>
      </details>
      <details className="ct-disclosure">
        <summary>从已有需求导入，或建立多仓项目（可选）</summary>
        <p className="ct-muted">已有 Issue、Jira/Linear 单，或要一次编排多个仓库时再用。</p>
        <div className="ct-inline">
          <Input value={issueUrl} placeholder="粘贴 GitHub Issue 链接，直接读标题/正文立项"
            onChange={event => setIssueUrl(event.target.value)} />
          <Button variant="outline" size="sm" disabled={busy || !issueUrl.trim()} onClick={() => void createFromIssue()}>从 Issue 立项</Button>
        </div>
        <div className="ct-form-grid">
          <label className="ct-label"><span>外部来源</span>
            <select className="dt-select" value={externalSource} onChange={event => setExternalSource(event.target.value === 'linear' ? 'linear' : 'jira')}>
              <option value="jira">Jira</option><option value="linear">Linear</option>
            </select></label>
          <label className="ct-label"><span>外部单号（可留空）</span>
            <Input value={externalRef} onChange={event => setExternalRef(event.target.value)} /></label>
          <label className="ct-label ct-span2"><span>标题</span>
            <Input value={externalTitle} placeholder="外部需求标题" onChange={event => setExternalTitle(event.target.value)} /></label>
          <label className="ct-label ct-span2"><span>正文</span>
            <textarea className="dt-textarea" value={externalDescription} rows={2}
              placeholder="粘贴 Jira / Linear 需求正文；这里只登记已归一化的需求。"
              onChange={event => setExternalDescription(event.target.value)} /></label>
        </div>
        <Button variant="outline" size="sm" disabled={busy || !externalTitle.trim() || !externalDescription.trim()}
          onClick={() => void createExternal()}>从 Jira/Linear 立项</Button>
        <hr className="ct-divider" />
        <div className="ct-form-grid">
          <label className="ct-label"><span>多仓项目名</span>
            <Input value={programTitle} placeholder="例：支付链路升级" onChange={event => setProgramTitle(event.target.value)} /></label>
          <label className="ct-label"><span>推进方式</span>
            <select className="dt-select" value={programMode} onChange={event => setProgramMode(event.target.value === 'parallel' ? 'parallel' : 'sequential')}>
              <option value="sequential">多仓串行（前一仓发布完再动下一仓）</option>
              <option value="parallel">多仓并行（所有仓库同时开工）</option>
            </select></label>
          <label className="ct-label ct-span2"><span>仓库与需求（每行一条：仓库绝对路径 | 需求）</span>
            <textarea className="dt-textarea" value={programTargets} rows={3}
              placeholder={'D:\\work\\pay-api | 新增退款回调，兼容旧签名\nD:\\work\\pay-web | 展示退款进度，失败可重试'}
              onChange={event => setProgramTargets(event.target.value)} /></label>
        </div>
        <div className="ct-inline"><span className="ct-muted" style={{ flex: 1, minWidth: 220 }}>每个仓库仍走独立 DAG、PR 与发布门；串行模式由上一仓完成后自动拉起下一仓。</span>
          <Button variant="outline" size="sm" disabled={busy || !programTargets.trim()} onClick={() => void createProgram()}>建立多仓项目</Button></div>
      </details>
    </Block>

    <Block id="project" title={current ? current.title : '项目详情'} count={current ? `${doneCount}/${current.workItems.length}` : undefined}
      hint={current ? '编制的队伍、任务 DAG、评审门与发布证据都在这一页。' : '还没有项目。'}
      tone={current && current.status === 'blocked' ? 'bad' : undefined}
      side={current ? <Chip tone={toneOfProject(current.status)} label={projectState[current.status] ?? current.status} plain /> : undefined}>
      {current ? <>
        {data.projects.length > 1 && <div className="ct-projects">{data.projects.map(project => {
          const done = project.workItems.filter(item => item.status === 'done').length
          return <button type="button" key={project.id} className="ct-project-card" data-active={project.id === current.id || undefined}
            onClick={() => setSelected(project.id)}>
            <span className="ct-project-name">{project.title}</span>
            <span className="ct-project-meta">{project.type} · 风险 {project.risk} · {projectState[project.status] ?? project.status}</span>
            {project.program && <Tag>{`多仓 #${project.program.order}`}</Tag>}
            <div className="ct-meter" aria-hidden><span style={{ width: `${project.workItems.length ? done / project.workItems.length * 100 : 0}%` }} /></div>
            <span className="ct-project-meta"><span className="ct-mono">{done}/{project.workItems.length}</span> 任务完成</span>
          </button>
        })}</div>}
        <div className="ct-project-head">
          <div style={{ minWidth: 0 }}>
            <p className="ct-project-rationale">{current.rationale}</p>
            {current.staffing && <p className="ct-muted" style={{ margin: '4px 0 0' }}>
              {current.staffingStage === 'brief'
                ? '两阶段编制 · 先由产品经理出方案；方案交付后，项目经理模型按方案定人数和顺序（现在只开产品经理一席）'
                : current.staffing.source === 'model'
                  ? `项目经理模型点名 · ${current.staffing.model ?? '已配置模型'}` : '旧规则名册（历史项目）'}
              {current.staffing.rationale ? `：${current.staffing.rationale}` : ''}</p>}
          </div>
          <div className="ct-inline">
            {current.intake?.source === 'github-issue' && <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => refreshIntake(current.id)}>复查 Issue 需求</Button>}
            {current.program && <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => startProgram(current.program!.id)}>推进多仓项目</Button>}
            {current.staffingStage === 'brief'
              && current.workItems.some(item => item.id === 'pm-brief' && item.status === 'done')
              && <Button variant="ghost" size="sm" disabled={busy}
                onClick={() => staff(current.id)}>重试定编制</Button>}
          </div>
        </div>
        <div className="ct-project-meta">
          <span className="ct-mono">{current.id}</span>
          <span>·</span>
          <span>仓库 <span className="ct-mono">{current.repository ?? '未设置'}</span></span>
          <span>·</span>
          <span>入口 {current.intake?.source ?? '面板立项'}</span>
          {typeof current.maxParallel === 'number' && <><span>·</span><span>串行接力</span></>}
        </div>
        <div className="ct-inline" style={{ marginTop: 6, flexWrap: 'wrap', gap: 8 }}>
          <span className="ct-muted">一个项目一个工作区：{current.workItems.length} 个节点的会话都落在
            {' '}<span className="ct-mono">{current.repository || '未设置仓库'}</span>，各自独立上下文，上一节点只交接摘要。</span>
          {baton?.ticketId && <SessionButton variant="outline" sessionId={workerSessionId(baton.ticketId)}
            label={`打开当前节点会话 · ${baton.roleName}`} />}
          <label className="ct-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input type="checkbox" checked={follow} onChange={event => changeFollow(event.target.checked)} />
            交棒后自动跳下一棒会话
          </label>
        </div>
        {nextItem && <div className="ct-note" data-tone={nextItem.status === 'blocked' ? 'bad' : 'live'}>
          <b>下一棒：第 {nextAt + 1}/{current.workItems.length} 棒「{nextItem.title}」（{nextItem.roleName}）</b>
          {nextItem.status === 'blocked' ? ' · 当前受阻，处理后才交棒'
            : nextWaiting.length ? ` · 等 ${nextWaiting.join('、')} 完成后交棒`
              : ' · 前置已满足，项目经理一派工就开工'}
          <br />目标：{nextItem.objective}
          {nextItem.ticketId
            ? <>{' '}<SessionButton variant="outline" sessionId={workerSessionId(nextItem.ticketId)} label="打开下一棒会话" /></>
            : <span className="ct-muted"> 尚未派工：派工后这里直接出现会话入口{follow ? '，并且自动跳过去' : ''}，不用回左侧列表里按哈希翻。</span>}
        </div>}
        <div className="ct-kpis">
          <Metric value={current.type} label="项目类型" note={`风险 ${current.risk}`} />
          <Metric value={current.dri} label="DRI" note="技术交付负责人" />
          <Metric value={current.team.length} label="岗位" note={`${current.team.filter(member => !member.missing).length} 已到位`} />
          <Metric value={`${doneCount}/${current.workItems.length}`} label="任务完成" note="一次一个岗位，完成交棒" />
          <Metric value={current.metrics ? cny(current.metrics.cost) : '—'} label="项目成本"
            note={current.metrics ? `${count(current.metrics.tokens)} tokens · ${current.metrics.durationMinutes} 分钟` : '暂无消耗'} />
        </div>
        {current.status === 'planned' && current.blockers.length === 0 && <div className="ct-note" data-tone="live">
          <b>项目经理已编好队，尚未开工。</b> 按需求选了 {current.team.length} 个岗位 · {current.workItems.length} 个任务 ·
          {' '}{current.gates.length} 道门禁；确认后才派工，高风险的安全门与单人发布签字已写进门禁。{' '}
          {current.repository ? <Button size="sm" disabled={busy} onClick={() => void start(current.id)}>确认开工</Button>
            : <span>还不能开工：没有执行仓库。先在「设置 → 执行」填 execution.repository，或重新立项时填绝对路径。</span>}
        </div>}
        {current.blockers.length > 0 && <p className="ct-note" data-tone="bad">
          阻塞：{current.blockers.join('；')}。去「数字员工」页启用或补人后重新立项。</p>}
        {current.drift && <p className="ct-note" data-tone="live">需求漂移（{current.drift.field === 'title' ? '标题' : '正文'}）：Issue 在立项后改过，先人工确认是否重排任务。
          <br />原：{current.drift.previous.slice(0, 120)}<br />新：{current.drift.current.slice(0, 120)}</p>}
        {current.integration?.error && <p className="ct-note" data-tone="bad">自动 push / PR 失败：{current.integration.error}
          {' '}<Button variant="ghost" size="sm" disabled={busy} onClick={() => void retryIntegration(current.id)}>重试集成</Button></p>}

        <h3 className="ct-h2">项目经理模型点名的专家</h3>
        <p className="ct-muted" style={{ margin: 0 }}>岗位和人数全部由项目经理模型决定，服务器不补固定岗位、不按关键词选人；你勾选的人必上。</p>
        {current.staffing?.source === 'model' && current.staffing.rationale && <p className="ct-note" data-tone="ok">
          <b>这次为什么是 {current.team.length} 个人：</b>{current.staffing.rationale}</p>}
        <div className="ct-team">{current.team.map(member => <div key={member.role} className="ct-seat"
          data-missing={member.missing ? 'true' : undefined}
          data-pinned={member.profileId && current.pinnedWakerIds?.includes(member.profileId) ? 'true' : undefined}>
          <span className="ct-seat-role">{member.roleName}</span>
          <span className="ct-seat-name">{member.profileName ?? '未安排'}</span>
          <span className="ct-seat-note">{member.profileId && current.pinnedWakerIds?.includes(member.profileId) ? '你指定上场'
            : member.profileName ? '项目经理指派' : member.missing ? '无可用员工' : '未指派'}</span>
          {member.model && <span className="ct-seat-model">{member.model.provider}/{member.model.model}{member.model.family ? ` · ${member.model.family}${member.model.variant ? `/${member.model.variant}` : ''}` : ''}{member.modelSource === 'inherited' ? ' · 继承' : ''}</span>}
        </div>)}</div>

        <hr className="ct-divider" />
        <h3 className="ct-h2">评审门</h3>
        {(current.status === 'awaiting-review' || current.status === 'awaiting-owner') && (() => {
          const waiting = current.gates.find(gate => gate.status === 'awaiting-review' || gate.status === 'awaiting-owner')
          return <p className="ct-gate-held ct-gate-wait" data-tone="live">
            <b>项目停在这一道门上：{waiting?.label ?? '门禁判定'}。</b>
            它的工序已经交完，下一棒不会派发——在下面这张门卡里填证据（拒绝要写理由）、点「通过」，或者点「不通过」打回重做，签完整条流水线自己接着跑。</p>
        })()}
        <div className="ct-gates">{current.gates.map(gate => {
          const blockers = gate.blockers ?? []
          const heldByUpstream = (gate.status === 'awaiting-review' || gate.status === 'awaiting-owner') && blockers.length > 0
          const reason = humanGateReason(gate, current.type, current.risk, current.team ?? [])
          const digest = reason ? gateUpstreamDigest(current, gate) : null
          const digestOpen = digestOpenMap[gate.id] === true
          const shownBefore = digest ? (digestOpen ? digest.before : digest.before.slice(0, 3)) : []
          const hiddenBefore = digest ? Math.max(0, digest.before.length - shownBefore.length) : 0
          return <div key={gate.id} className="ct-gate" data-state={heldByUpstream ? 'held' : gate.status}>
          <div className="ct-gate-head"><span className="ct-gate-title">{gate.label}</span>
            <Chip tone={heldByUpstream ? 'live' : toneOfGate(gate.status)} label={heldByUpstream ? '等上游门' : gateState[gate.status] ?? gate.status} plain /></div>
          {heldByUpstream ? <div className="ct-gate-blockers">
              <span className="ct-gate-blocker-lead">先过这些</span>
              <ul>{blockers.map(blocker => <li key={blocker}>{blockerLabel(blocker)}</li>)}</ul></div>
            : gate.status === 'pending' && <p className="ct-gate-note">
              {gate.id === 'code-review' || gate.id === 'qa' || (gate.id === 'design' && current.type === 'bugfix')
                ? '等前置工序交付，齐了就自动过门，不用人点'
                : '等前置工序交付，齐了再由人给一条具名结论'}</p>}
          {heldByUpstream && <ul className="ct-gate-note ct-gate-held">
            {blockers.some(blocker => blocker.includes('安全门不存在'))
              && <li>高风险项缺安全岗：立项时补安全岗位，或把风险降为中/低；安全门不会靠人签字绕过</li>}
            <li>这一棒已交完，但上游门没过，还没有可签的东西；上游门一过，这里出现签字框和「通过 / 不通过」</li></ul>}
          {reason && !heldByUpstream && <p className="ct-gate-note ct-gate-human">{reason}</p>}
          {digest && <div className="ct-gate-before" data-open={digestOpen ? 'true' : 'false'}>
            <span className="ct-gate-before-lead">这个门在判什么：前面这些交付已落地</span>
            {digest.before.length ? <ol>{shownBefore.map(entry => <li key={entry.itemId}>
              <b>{entry.index + 1}. {entry.title}</b><span className="ct-gate-before-role"> · {entry.roleName}</span>
              {entry.summary && <div className="ct-gate-before-text">{entry.summary}</div>}
              {entry.commit || entry.files.length
                ? <div className="ct-gate-before-meta">
                  {entry.commit && <Tag>{entry.commit}</Tag>}
                  {entry.stat && <span>{entry.stat}</span>}
                  {entry.files.slice(0, 6).map(file => <Tag key={file}>{file}</Tag>)}</div> : null}
            </li>)}</ol> : <p className="ct-gate-before-empty">前面还没有已交付的一棒。</p>}
            {hiddenBefore > 0 && <button type="button" className="ct-gate-before-toggle"
              onClick={() => setDigestOpen({ ...digestOpenMap, [gate.id]: true })}>展开其余 {hiddenBefore} 棒</button>}
            {digestOpen && digest.before.length > 3 && <button type="button" className="ct-gate-before-toggle"
              onClick={() => setDigestOpen({ ...digestOpenMap, [gate.id]: false })}>收起</button>}
            {digest.own.map(entry => <div key={entry.itemId} className="ct-gate-before-own">
              <span className="ct-gate-before-role">本门这一棒（{entry.roleName}）交的是</span>
              {entry.summary && <div className="ct-gate-before-text">{entry.summary}</div>}</div>)}
          </div>}
          {(gate.requiredApprovals ?? 1) > 1 && <p className="ct-gate-note">
            多签 {(gate.approvals ?? []).length}/{gate.requiredApprovals}：{(gate.approvals ?? []).map(item => item.actor).join('、') || '尚无签字'}</p>}
          {gate.evidence && <p className="ct-gate-note">{gate.decision === 'failed' ? '不通过' : '通过'}：{gate.evidence}</p>}
          {gate.decision === 'passed' && gate.decidedBy === 'auto' && <p className="ct-gate-note">
            自动过门（{gate.decidedAt ? at(gate.decidedAt) : ''}）：岗位已交付、证据齐备，人只在发布时签字</p>}
          {!heldByUpstream && (gate.status === 'awaiting-review' || gate.status === 'awaiting-owner') && <div className="ct-gate-judge">
            <Input value={gateEvidence[gate.id] ?? ''} placeholder="证据或理由（拒绝必填）"
              onChange={event => setGateEvidence({ ...gateEvidence, [gate.id]: event.target.value })} />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => judgeGate(current.id, gate.id, 'approved')}>通过</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => judgeGate(current.id, gate.id, 'denied')}>不通过</Button>
          </div>}
        </div>})}</div>

        <hr className="ct-divider" />
        <h3 className="ct-h2">任务 DAG</h3>
        <p className="ct-scroll-hint">窄宽下隐藏了流程节点与前置列，完整链路见工单详情。</p>
        <div className="ct-scroll">
          <table className="ct-table ct-dag">
            <thead><tr><th>#</th><th>任务</th><th>岗位 / 负责人</th><th>流程节点 / skill</th><th>前置</th><th>状态</th></tr></thead>
            <tbody>{current.workItems.map((item, index) => <Fragment key={item.id}>
              <tr>
              <td className="ct-idx">{index + 1}</td>
              <td><div className="ct-dag-title">{item.title}</div><div className="ct-dag-text">{item.objective}</div>
                <div className="ct-dag-role">岗位 · {item.roleName}</div></td>
              <td><div className="ct-dag-title">{item.roleName}</div><div className="ct-dag-text">{item.owner?.profileName && item.owner.profileName !== item.roleName ? item.owner.profileName : '项目经理指派'}</div></td>
              <td><div className="ct-dag-title">{item.flowNode ?? '—'}</div><div className="ct-dag-text">{item.flowSkill ?? (item.flowNode === 'release' ? '人签字' : '—')}</div></td>
              <td className="ct-mono ct-dag-deps" title={item.dependsOn.join(', ')}>{item.dependsOn.length ? item.dependsOn.join(', ') : '—'}</td>
              <td><Chip tone={toneOfItem(item.status)} label={itemState[item.status] ?? item.status} plain />
                {item.status === 'blocked' && <Button size="sm" variant="outline"
                  disabled={busy} onClick={() => void reopen(current.id, item.id)}>重开</Button>}
                {item.ticketId && <Button size="sm" variant="ghost"
                  onClick={() => navigate({ page: 'execution', id: item.ticketId! })}>工单</Button>}
                {item.ticketId && <SessionButton variant="ghost" sessionId={workerSessionId(item.ticketId)} label="会话" />}</td>
              </tr>
              <tr className="ct-dag-delivery" data-state={item.status}>
                <td />
                <td colSpan={5}>
                  <div className="ct-dag-delivery-head">
                    <span className="ct-dag-delivery-lead">改了什么</span>
                    {item.delivery?.commit && <Tag mono>{item.delivery.commit}</Tag>}
                    {item.delivery?.stat && <span className="ct-dag-text">{item.delivery.stat}</span>}
                    {item.delivery?.at && <span className="ct-dag-text">{at(item.delivery.at)}{item.delivery.actor ? ` · ${item.delivery.actor}` : ''}</span>}
                    {!item.delivery?.commit && item.status === 'active' && <span className="ct-dag-text">正在做，交回后这里会有交付说明和改动文件</span>}
                  </div>
                  {(() => {
                    const text = (item.delivery?.summary ?? item.detail ?? '').trim()
                    if (!text) return item.status === 'active' ? null
                      : <p className="ct-dag-delivery-text ct-faint">{item.status === 'pending' || item.status === 'ready'
                        ? '还没交付：上一棒交回后才轮到这一棒' : '没有留下交付说明'}</p>
                    const first = text.split('\n').find(line => line.trim()) ?? text
                    return <details className="ct-dag-delivery-more" open={item.status === 'blocked'}>
                      <summary className="ct-dag-delivery-text">{first.length > 160 ? `${first.slice(0, 160)}…` : first}</summary>
                      <pre className="ct-dag-delivery-full">{text}</pre>
                    </details>
                  })()}
                  {item.delivery?.files?.length ? <div className="ct-dag-files">
                    {item.delivery.files.map(file => <Tag mono key={`${file.status}-${file.path}`}>{file.status} {file.path}</Tag>)}
                  </div> : null}
                  {item.id === 'falsify' && current.falsify && <div className="ct-dag-files">
                    <Tag mono>红 exit {current.falsify.red.exit}</Tag><Tag mono>绿 exit {current.falsify.green.exit}</Tag>
                    <Tag>{current.falsify.command}</Tag>
                  </div>}
                </td>
              </tr>
            </Fragment>)}</tbody>
          </table>
        </div>

        <div className="ct-split2">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <h3 className="ct-h2">质量 / 安全工具证据</h3>
            {current.qualityRun ? <div className="ct-list">
              <div className="ct-inline"><Chip tone={current.qualityRun.status === 'passed' ? 'ok' : 'bad'}
                label={current.qualityRun.status === 'passed' ? '检查通过' : '检查失败'} plain />
                <span className="ct-muted">{at(current.qualityRun.at)}</span></div>
              {current.qualityRun.checks.map((check, index) => <div className="ct-list-row" key={`${check.command}-${index}`}>
                <div className="ct-inline"><Chip tone={check.ok ? 'ok' : 'bad'} label={check.ok ? '通过' : '失败'} plain />
                  <span className="ct-strong">{check.kind ?? 'check'} · {check.command}</span>
                  {check.mutationScore !== undefined && <span className="ct-muted">变异 {check.mutationScore}%</span>}</div>
                <pre className="ct-patch">{check.output.slice(-600) || '无输出'}</pre>
              </div>)}
            </div> : <p className="ct-muted" style={{ margin: 0 }}>跑测试、lint、SAST 或依赖扫描，把工具输出绑到 QA/代码审查门；人仍要在门禁上签字。</p>}
            <div className="ct-inline"><textarea className="dt-textarea" rows={2} value={qualityCommands} style={{ flex: 1, minWidth: 220 }}
              placeholder="每行一条，推荐 kind: command。例：typecheck: pnpm typecheck / unit: pnpm test / sast: semgrep --config auto ."
              onChange={event => setQualityCommands(event.target.value)} />
              <Button variant="outline" size="sm" disabled={busy} onClick={() => runQuality(current.id)}>运行质量检查</Button></div>

            <h3 className="ct-h2">缺陷单与防复发</h3>
            {current.defects?.length ? <div className="ct-list">
              {current.defects.map(defect => <div className="ct-list-row" key={defect.id}>
                <div className="ct-inline"><Chip tone={defect.status === 'closed' ? 'ok' : defect.status === 'deferred' ? 'quiet' : 'bad'}
                  label={defect.status === 'closed' ? '已关闭' : defect.status === 'deferred' ? '已接受风险'
                    : defect.status === 'fixed' ? '待验证'
                    : defect.status === 'in-progress' ? '修复中' : defect.status === 'reopened' ? '复验未通过'
                    : defect.status === 'verification' ? '验证中' : '待修复'} plain />
                  <span className="ct-strong">{defect.title}</span>
                  <Tag mono>{defect.id}</Tag><Tag>{defect.severity}</Tag>
                  {defect.rounds ? <Tag>复验 {defect.rounds}</Tag> : null}{defect.recurring ? <Tag lead>复发 {defect.recurring}</Tag> : null}</div>
                <div className="ct-muted">根因：{defect.rootCause ? defect.rootCause.slice(0, 120) : '缺'} · 回归用例：{defect.regressionCase ? defect.regressionCase.slice(0, 120) : '缺'}</div>
                {defect.status !== 'closed' && defect.status !== 'deferred' && <div className="ct-form-grid" style={{ marginTop: 6 }}>
                  <Input placeholder="根因（一句话）" value={defectNotes[defect.id]?.rootCause ?? ''}
                    onChange={event => setDefectNotes(notes => ({ ...notes,
                      [defect.id]: { rootCause: event.target.value, regressionCase: notes[defect.id]?.regressionCase ?? '' } }))} />
                  <div className="ct-inline"><Input placeholder="回归用例：命令 + 断言" value={defectNotes[defect.id]?.regressionCase ?? ''}
                    onChange={event => setDefectNotes(notes => ({ ...notes,
                      [defect.id]: { rootCause: notes[defect.id]?.rootCause ?? '', regressionCase: event.target.value } }))} />
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => savePrevention(current.id, defect.id)}>记入</Button>
                    <Button variant="ghost" size="sm" disabled={busy}
                      onClick={() => setDeferring({ projectId: current.id, defectId: defect.id, reason: '' })}>接受风险</Button></div>
                </div>}
              </div>)}
              {(current.preventionRules ?? []).map(rule => <div className="ct-list-row" key={rule.id}>
                <div className="ct-inline"><Chip tone={rule.recurred ? 'bad' : 'ok'} label={rule.recurred ? `已复发 ${rule.recurred} 次` : '尚未复发'} plain />
                  <Tag mono>{rule.id}</Tag><span className="ct-strong">防复发</span></div>
                <div className="ct-muted">根因 {rule.cause.slice(0, 100)} → 回归 {rule.regressionCase.slice(0, 100)}</div>
              </div>)}
            </div> : <p className="ct-muted" style={{ margin: 0 }}>没有缺陷单。</p>}
            {deferring ? <Modal open onClose={() => setDeferring(null)} title={`接受风险：${deferring.defectId}`}
              closeLabel="关闭" description="缺陷会转成「已接受风险」并不再阻塞门禁；必须写清为什么可以不修、影响范围和补偿措施。这个动作会进审计。"
              footer={<>
                <Button size="sm" variant="ghost" onClick={() => setDeferring(null)}>取消</Button>
                <Button size="sm" disabled={busy || deferring.reason.trim().length < 10} onClick={saveDefer}>确认接受风险</Button>
              </>}>
              <label className="ct-form-grid" style={{ gap: 6 }}>
                <span className="ct-muted">理由（至少 10 字）</span>
                <textarea className="dt-textarea" rows={4} maxLength={600} value={deferring.reason} autoFocus
                  onChange={event => setDeferring({ ...deferring, reason: event.target.value })}
                  placeholder="例：仅影响内部演示环境的历史数据；本期改版会整体替换该模块；已限制入口且监控告警已覆盖。" />
              </label>
            </Modal> : null}

            <h3 className="ct-h2">强验证与模型独立性</h3>
            {current.verification ? <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <dl className="ct-dl">
                <dt>策略</dt><dd>{current.verification.policy.enforced ? '已强制' : '仅记录'} · 模式 {current.verification.policy.mode === 'multi-model' ? '强制多模型'
                  : current.verification.policy.mode === 'auto' ? '自动' : '单模型'}</dd>
                <dt>reviewer 通道</dt><dd>{reviewerChannel?.model ? `${reviewerChannel.model.provider}/${reviewerChannel.model.model}`
                  : '未配置'}（{reviewerChannel?.modelSource === 'explicit' ? '显式' : reviewerChannel?.modelSource === 'inherited' ? '继承默认' : '未记录'}）</dd>
                <dt>盲审</dt><dd>{current.verification.policy.reviewPasses} 遍 · 最少不同 reviewer 模型 {current.verification.policy.minReviewerModels ?? 1}
                  {' '}· 高风险要求可复跑 repro {current.verification.policy.requireRepro ? '开' : '关'}</dd>
                <dt>预算</dt><dd>diff {current.verification.policy.maxReviewDiffLines ?? 400} 行 · 变异阈值 {current.verification.policy.mutationThreshold}% ·
                  {' '}上下文 {current.verification.policy.maxContextFiles ?? 6} 文件 / {current.verification.policy.maxContextChars ?? 48000} 字符</dd>
                <dt>规则</dt><dd>团队规则 {current.verification.policy.rules?.length ?? 0} 条 · 已知非问题 {current.verification.policy.knownNonIssues?.length ?? 0} 条 ·
                  {' '}必需证据 {current.verification.policy.required.join(' / ')}</dd>
              </dl>
              <div className="ct-inline"><Button variant="outline" size="sm" disabled={busy} onClick={applyPolicy}>把高级设置里的上下文 / 规则 / 预算应用到当前项目</Button></div>
              {(() => {
                const author = current.team.find(member => member.role === 'implementer')
                const reviewer = reviewerChannel
                const familyOf = (model: { family?: string; provider: string } | undefined): string | undefined =>
                  model ? (model.family || model.provider).toLowerCase() : undefined
                const notes: string[] = []
                if (current.verification.policy.mode !== 'single-model' && author?.model && reviewer?.model
                  && familyOf(author.model) === familyOf(reviewer.model)) {
                  notes.push('reviewer 与实现同家族：同家族不同型号的盲审独立性有限，条件允许时优先换厂商')
                }
                if ((current.risk === 'high' || current.type === 'security')
                  && current.verification.policy.reviewPasses === 2
                  && (current.verification.policy.minReviewerModels ?? 1) < 2) {
                  notes.push('高风险两遍盲审当前可由同一个 reviewer 模型完成；这是建议，不是强制')
                }
                return notes.length ? <p className="ct-note" data-tone="live">{notes.join('；')}</p> : null
              })()}
              {current.verification.metrics && <p className="ct-muted">
                完成 {current.verification.metrics.completedPasses} 遍 / 失败 {current.verification.metrics.failedPasses} 遍 · 阻塞发现 {current.verification.metrics.blockingFindings} 条
                （去重 {current.verification.metrics.uniqueBlockingFindings}）· 已修复 {current.verification.metrics.resolvedBlockingFindings} 条 ·
                reviewer 模型 {current.verification.metrics.reviewerModels} 个 · 同家族 {current.verification.metrics.sameFamilyPasses} 遍 /
                跨家族 {current.verification.metrics.crossFamilyPasses} 遍 · ignored {current.verification.metrics.ignoredFindings} 条 ·
                低置信度 {current.verification.metrics.lowConfidenceFindings} 条 · tokens {count(current.verification.metrics.reviewTokens)} /
                {' '}{current.verification.metrics.reviewMinutes} 分钟 · 超预算 {current.verification.metrics.overBudgetPasses} 遍 ·
                未记录预算 {current.verification.metrics.budgetMissingPasses} 遍 · disagreement {current.verification.metrics.disagreementRate === null ? '—'
                  : `${current.verification.metrics.disagreementRate}%`} · rescue {current.verification.metrics.rescueRate === null ? '—'
                  : `${current.verification.metrics.rescueRate}%`}
              </p>}
              {current.verification.pendingReview && <p className="ct-muted">
                待审包：{current.verification.pendingReview.diffLines} 行 / {current.verification.pendingReview.chunks} 块 /
                {' '}{current.verification.pendingReview.files.length} 个文件{current.verification.pendingReview.contextFiles
                  ? ` / ${current.verification.pendingReview.contextFiles} 个上下文文件` : ''}{current.verification.pendingReview.truncated ? '（已截断，门禁会阻塞）' : ''}
              </p>}
              <div className="ct-checks">{current.verification.checks.map(check =>
                <span key={`${check.kind}-${check.at}`} className="ct-check-pill" data-state={check.ok ? 'passed' : 'failed'}>
                  {check.kind} {check.ok ? '✓' : '×'}{check.mutationScore !== undefined ? ` · 变异 ${check.mutationScore}%` : ''}
                </span>)}</div>
              {current.verification.reviews.map(review => <div key={`review-${review.pass}`} className="ct-list-row">
                <div className="ct-inline"><Chip tone={review.status === 'passed' ? 'ok' : 'bad'} label={`第 ${review.pass} 遍 ${review.status === 'passed' ? '通过' : '未通过'}`} plain />
                  <span className="ct-muted">{review.checklist} · {review.coverage === 'complete' ? '覆盖完整' : '覆盖不完整'}
                    {review.model ? ` · ${review.model.provider}/${review.model.model}` : ' · 无模型指纹'}</span></div>
                <p style={{ margin: '4px 0 0' }}>{review.summary}</p>
                {review.findings.map(finding => <div key={finding.id} style={{ marginTop: 6, paddingLeft: 10, borderLeft: '2px solid var(--ct-line-strong)' }}>
                  <div className="ct-muted">[{finding.severity}]{finding.ignored ? '（非阻塞）' : ''} {finding.file}{finding.line ? `:${finding.line}` : ''} · {finding.issue}
                    {finding.confidence !== undefined ? ` · 置信度 ${finding.confidence}` : ''}{finding.rule ? ` · 规则 ${finding.rule}` : ''}
                    {finding.resolved ? ' · 已修复' : ''}{finding.ignoreReason ? ` · ${finding.ignoreReason}` : ''}
                    {finding.triageNote ? ` · 备注 ${finding.triageNote}` : ''}</div>
                  {!finding.resolved && !finding.ignored && <div className="ct-inline">
                    <Button variant="ghost" size="sm" disabled={busy}
                      onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'resolved')}>已修复</Button>
                    <Button variant="ghost" size="sm" disabled={busy}
                      onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'ignored')}>接受为非问题</Button>
                  </div>}
                  {(finding.resolved || finding.ignored) && <div className="ct-inline">
                    <Button variant="ghost" size="sm" disabled={busy}
                      onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'open')}>重新打开</Button>
                  </div>}
                </div>)}
                {current.pullRequest && <div className="ct-inline"><Button variant="outline" size="sm" disabled={busy}
                  onClick={() => postReviewComments(current.id, review.pass as 1 | 2)}>发到 PR</Button></div>}
              </div>)}
              {current.verification.riskAcceptance && <p className="ct-note">风险接受 1/1：{current.verification.riskAcceptance.actor} · {current.verification.riskAcceptance.reason}</p>}
              <div className="ct-inline"><textarea className="dt-textarea" rows={3} value={reviewJson} style={{ flex: 1, minWidth: 240 }}
                placeholder='人工登记审查 JSON：{"pass":1,"checklist":"correctness","verdict":"passed","summary":"...","findings":[]}'
                onChange={event => setReviewJson(event.target.value)} />
                <Button variant="outline" size="sm" disabled={busy || !reviewJson.trim()} onClick={() => recordReview(current.id)}>登记审查结果</Button></div>
              {current.risk === 'high' && current.verification?.policy.allowRiskAcceptance && !current.verification.riskAcceptance
                && <div className="ct-inline"><Input value={riskReason} placeholder="高风险可记录一次风险接受：原因 + 补偿措施（至少 10 字）"
                  onChange={event => setRiskReason(event.target.value)} />
                  <Button variant="outline" size="sm" disabled={busy || riskReason.trim().length < 10} onClick={() => acceptRisk(current.id)}>记录风险接受</Button></div>}
            </div> : <p className="ct-muted" style={{ margin: 0 }}>老项目没有验证状态；新建项目默认开启。模型只交 findings，门禁仍要工具证据 + 人签字。</p>}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <h3 className="ct-h2">GitHub PR 检查</h3>
            {current.pullRequest ? <div className="ct-list">
              <div className="ct-inline"><a className="ct-link" href={current.pullRequest.url} target="_blank" rel="noreferrer">
                {current.pullRequest.repository}#{current.pullRequest.number}</a>
                <Chip tone={current.pullRequest.checksStatus === 'passed' ? 'ok' : current.pullRequest.checksStatus === 'failed' ? 'bad' : 'live'}
                  label={checksState[current.pullRequest.checksStatus] ?? current.pullRequest.checksStatus} plain />
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refreshPullRequest(current.id)}>重新校验</Button></div>
              <div className="ct-muted">{current.pullRequest.state} · {current.pullRequest.headRefName ?? '—'} → {current.pullRequest.baseRefName ?? '—'}
                {' '}· 上次校验 {at(current.pullRequest.checkedAt)}</div>
              <div className="ct-checks">{current.pullRequest.checks.map(check =>
                <span key={`${check.name}-${check.url ?? ''}`} className="ct-check-pill" data-state={check.status} title={check.detail}>{check.name} · {check.status}</span>)}
                {current.pullRequest.checks.length === 0 && <span className="ct-check-pill" data-state="pending">还没有 check 结果</span>}</div>
            </div> : <div className="ct-inline">
              <Input value={prUrl} placeholder="https://github.com/owner/repo/pull/1" onChange={event => setPrUrl(event.target.value)} />
              <Button variant="outline" size="sm" disabled={busy || !prUrl.trim()} onClick={() => void attachPullRequest(current.id)}>校验 PR 检查</Button>
            </div>}

            <h3 className="ct-h2">发布执行</h3>
            {current.releaseRun ? <div className="ct-list">
              <div className="ct-inline"><Chip tone={current.releaseRun.status === 'succeeded' ? 'ok' : current.releaseRun.status === 'running' ? 'live' : 'bad'}
                label={current.releaseRun.status === 'succeeded' ? '发布成功' : current.releaseRun.status === 'running' ? '发布中' : '发布失败'} plain />
                <span className="ct-muted">{current.releaseRun.environment ?? 'production'} · {at(current.releaseRun.at)}
                  {current.releaseRun.rolledBackAt ? ` · 已回滚 ${at(current.releaseRun.rolledBackAt)}` : ''}</span></div>
              {current.releaseRun.commands.map(entry => <div className="ct-list-row" key={entry.command}>
                <Chip tone={entry.ok ? 'ok' : 'bad'} label={`${entry.ok ? '✓' : '×'} ${entry.command}`} plain />
                <pre className="ct-patch">{entry.output.slice(-600) || '无输出'}</pre>
              </div>)}
              {current.releaseRun.monitor.map(entry => <div className="ct-list-row" key={`m-${entry.command}`}>
                <Chip tone={entry.ok ? 'ok' : 'bad'} label={`监控 ${entry.command}`} plain />
                <pre className="ct-patch">{entry.output.slice(-600) || '无输出'}</pre>
              </div>)}
              {current.releaseRun.error && <p className="ct-note" data-tone="bad">{current.releaseRun.error}</p>}
            </div> : <p className="ct-muted" style={{ margin: 0 }}>发布门通过后，在这里填发布命令；不填命令就按「人工确认已发布」记录。</p>}
            {current.status === 'awaiting-release' && <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <textarea className="dt-textarea" rows={3} value={releaseCommands}
                placeholder="每行一条发布命令，例如 npm run deploy；留空表示人工确认已发布"
                onChange={event => setReleaseCommands(event.target.value)} />
              <Input value={releaseEnvironment} placeholder="环境，例如 production / staging" onChange={event => setReleaseEnvironment(event.target.value)} />
              <textarea className="dt-textarea" rows={2} value={releaseRollback}
                placeholder="每行一条回滚命令，发布失败时使用" onChange={event => setReleaseRollback(event.target.value)} />
              <textarea className="dt-textarea" rows={2} value={releaseMonitor}
                placeholder="每行一条发布后监控命令，例如冒烟测试 / 健康检查" onChange={event => setReleaseMonitor(event.target.value)} />
              <div className="ct-inline"><Input value={releaseEvidence} placeholder="发布说明 / 审批依据（必填）" onChange={event => setReleaseEvidence(event.target.value)} />
                <Button variant="outline" size="sm" disabled={busy} onClick={() => runRelease(current.id)}>执行发布</Button></div>
            </div>}
            {current.releaseRun?.status === 'failed' && (current.releasePlan?.rollback?.length ?? 0) > 0 && <div className="ct-inline">
              <Input value={releaseEvidence} placeholder="回滚原因（必填）" onChange={event => setReleaseEvidence(event.target.value)} />
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => rollbackRelease(current.id)}>执行回滚</Button>
            </div>}

            <h3 className="ct-h2">项目事件</h3>
            <div className="ct-events">{[...current.events].slice(-10).reverse().map((event, index) =>
              <div className="ct-event" key={`${event.at}-${index}`}><time>{at(event.at)}</time>
                <span><b>{event.actor}</b> {event.action} · {event.detail}</span></div>)}
              {current.events.length === 0 && <p className="ct-muted" style={{ margin: 0 }}>还没有事件</p>}</div>

            <div className="ct-inline">
              {current.status !== 'completed' && current.status !== 'cancelled' && current.status !== 'awaiting-owner' &&
                current.status !== 'awaiting-review' &&
                <Button variant="outline" size="sm" disabled={busy || current.status === 'blocked'} onClick={() => void start(current.id)}>启动可并行任务</Button>}
              {current.status === 'awaiting-owner' && <>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void release(current.id, 'approved')}>批准发布</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void release(current.id, 'denied')}>拒绝发布</Button>
              </>}
              {current.status !== 'completed' && current.status !== 'cancelled' &&
                <ConfirmButton label="取消项目" title="取消项目" message={`取消「${current.title}」？在途工单会被停止，未开始任务不再派发。`}
                  onConfirm={() => cancel(current.id)} />}
            </div>
          </div>
        </div>
      </> : <Empty icon="lanes" text="还没有项目。先提一个需求，系统会给出建议团队和任务 DAG。" />}
    </Block>
  </>
}

function Status({ value }: { value: 'ok' | 'warn' | 'error' }) {
  return <Chip tone={value === 'ok' ? 'ok' : value === 'warn' ? 'live' : 'bad'}
    label={value === 'ok' ? '通过' : value === 'warn' ? '注意' : '失败'} plain />
}

function Doctor({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  return <Block id="doctor" title={t('governance.doctor')} count={`${data.doctor.checks.filter(check => check.status === 'ok').length}/${data.doctor.checks.length}`}
    hint={t('governance.sub')} tone={data.doctor.overall === 'error' ? 'bad' : undefined}>
    <div className="ct-cards">
      {data.doctor.checks.map(check => <article className="ct-card" key={check.id}>
        <div className="ct-card-head"><div className="ct-card-id"><div className="ct-card-name">{check.title}</div>
          <div className="ct-card-role">{check.area}</div></div><Status value={check.status} /></div>
        <p className="ct-card-brief" style={{ WebkitLineClamp: 4 }}>{check.detail}</p>
        {check.fix && check.status !== 'ok' && <p className="ct-note" data-tone="live">{t('governance.fix')}: {check.fix}</p>}
      </article>)}
    </div>
  </Block>
}

function Capacity({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  const usage = data.usage.month
  const cost = (usage.inputTokens * data.usage.inputPrice + usage.outputTokens * data.usage.outputPrice) / 1_000_000
  const fallback = data.models.default
  return <Block id="capacity" title={`${t('governance.models')} · ${t('governance.budget')}`} hint={t('governance.tokensEstimate')}>
    <div className="ct-strip" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
      <Metric value={count(usage.totalTokens)} label={t('governance.monthTokens')} note={`${percent(usage.totalTokens, data.usage.monthLimit)} / ${count(data.usage.monthLimit)}`} />
      <Metric value={cny(cost)} label={t('governance.cost')} note={`${t('governance.ticketLimit')} ${count(data.usage.ticketLimit)}`} />
      <Metric value={count(usage.inputTokens)} label={t('governance.inputTokens')} note={`${cny(data.usage.inputPrice)} / M`} />
      <Metric value={count(usage.outputTokens)} label={t('governance.outputTokens')} note={`${cny(data.usage.outputPrice)} / M`} />
    </div>
    <dl className="ct-dl">
      <dt>{t('governance.defaultModel')}</dt><dd className="ct-mono">{fallback.provider} / {fallback.model}</dd>
      <dt>{t('governance.routable')}</dt><dd>{data.models.routableProviders.join(', ') || '—'}</dd>
      <dt>熔断器</dt><dd>{data.circuits.length === 0 ? '无失败记录' : data.circuits.map(item =>
        `${item.provider}: ${item.failures} 次${item.open ? '（熔断中）' : ''}`).join('；')}</dd>
      {data.models.failures.map(failure => <Fragment key={failure.id}><dt>{failure.name}</dt><dd>{failure.message}</dd></Fragment>)}
    </dl>
  </Block>
}

function Config({ data, restore }: { data: GovernanceView; restore: (revision: number) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Block id="config" title={t('governance.config')} count={`r${data.config.revision}`}
    hint="每次设置变更留一个版本；回滚只回退配置，不动在途工单。">
    {data.config.snapshots.length === 0 ? <Empty icon="history" text={t('governance.noData')} /> : <div className="ct-scroll">
      <table className="ct-table ct-config">
        <thead><tr><th>{t('governance.snapshot')}</th><th>{t('governance.action')}</th>
          <th>{t('governance.at')}</th><th /></tr></thead>
        <tbody>{data.config.snapshots.map(snapshot => <tr key={snapshot.revision}>
          <td><span className="ct-strong ct-mono">r{snapshot.revision}</span>
            {snapshot.revision === data.config.revision && <Tag lead>{t('governance.current')}</Tag>}</td>
          <td><span className="ct-ellipsis ct-mono" style={{ fontSize: 11.5 }} title={snapshot.action}>{snapshot.action}</span>
            <span className="ct-muted" style={{ fontSize: 11 }}>{snapshot.actor}</span></td>
          <td className="ct-muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{at(snapshot.at)}</td>
          <td><ConfirmButton label={t('governance.restore')} title={t('governance.restore')}
            message={`${t('governance.restore')} r${snapshot.revision}?`} onConfirm={() => restore(snapshot.revision)} /></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Block>
}

function Registry({ data, retire, sweep }: { data: GovernanceView; retire: (id: string) => Promise<unknown>; sweep: () => Promise<unknown> }) {
  const active = data.agents.filter(agent => agent.status === 'active').length
  const orphan = data.agents.filter(agent => agent.status === 'orphaned').length
  return <Block id="registry" title="Agent 注册表" count={`${data.agents.length} · 活跃 ${active}`}
    side={<Button size="sm" variant="ghost" onClick={() => void sweep()}>扫描孤儿</Button>}
    hint={`孤儿 ${orphan} 个：只标记，不自动回收，也不允许继续执行。`}>
    {data.agents.length === 0 ? <Empty icon="user" text="还没有已登记的 worker；下一条工单创建时会自动登记。" /> : <div className="ct-scroll">
      <table className="ct-table ct-registry">
        <thead><tr><th>Agent</th><th>状态</th><th>模型 / 版本</th><th>工具 / 数据范围</th><th>最后心跳</th><th /></tr></thead>
        <tbody>{data.agents.map(agent => <tr key={agent.id}>
          <td><span className="ct-strong ct-ellipsis">{agent.name}</span>
            <div className="ct-muted ct-mono" style={{ fontSize: 11 }}>{agent.ticket.slice(0, 14)} · {agent.owner}</div></td>
          <td><Chip tone={agent.status === 'active' ? 'ok' : 'quiet'} label={agent.status} plain /></td>
          <td><div className="ct-mono" style={{ fontSize: 11.5 }}>{agent.model}</div>
            <div className="ct-muted ct-mono" style={{ fontSize: 10.5 }} title={agent.version}>{agent.version.slice(0, 8)}</div></td>
          <td><div className="ct-tags">{(agent.tools.length ? agent.tools : ['角色默认']).slice(0, 5).map(tool => <Tag key={tool} mono>{tool}</Tag>)}
            {agent.tools.length > 5 && <Tag mono>{`+${agent.tools.length - 5}`}</Tag>}</div>
            <div className="ct-ellipsis ct-muted" style={{ marginTop: 3, fontSize: 11 }} title={agent.dataScopes.join(', ')}>{agent.dataScopes.join(', ') || '—'}</div></td>
          <td className="ct-muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{at(agent.lastSeen)}</td>
          <td>{agent.status === 'active' && <Button size="sm" variant="ghost" onClick={() => void retire(agent.id)}>退役</Button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Block>
}

function Policies({ data, save }: { data: GovernanceView; save: (rules: GovernanceView['policy']['rules']) => Promise<unknown> }) {
  const [text, setText] = useState(() => JSON.stringify(data.policy.rules, null, 2))
  const [error, setError] = useState('')
  const apply = async () => {
    try { setError(''); await save(JSON.parse(text) as GovernanceView['policy']['rules']) }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  return <Block id="policy" title="Policy-as-code" count={data.policy.version}
    hint="规则在任何 worker 工具调用前执行：工具名、路径、域名、参数正则。首个命中生效。">
    <div className="ct-kpis" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
      <Metric value={data.policy.rules.length} label="规则" note="首个命中生效" />
      <Metric value={data.policy.rules.filter(rule => rule.effect === 'deny').length} label="Deny" note="直接拒绝" />
      <Metric value={data.policy.rules.filter(rule => rule.effect === 'approval').length} label="Approval" note="人审一次" />
      <Metric value={data.policy.updatedAt ? at(data.policy.updatedAt) : '默认'} label="更新时间" note={data.policy.actor} />
    </div>
    <textarea className="dt-textarea ct-mono" value={text} rows={14} spellCheck={false} style={{ fontSize: 12 }}
      onChange={event => setText(event.target.value)} />
    {error && <p className="ct-note" data-tone="bad">{error}</p>}
    <div className="ct-inline"><span className="ct-muted" style={{ flex: 1 }}>保存后版本哈希变化，旧审批不会套用到新策略。</span>
      <Button variant="outline" size="sm" onClick={() => void apply()}>保存策略</Button></div>
  </Block>
}

function Brake({ data, set }: { data: GovernanceView; set: (active: boolean, reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('')
  return <Block id="brake" title="全局刹车" count={data.killSwitch.active ? '已启用' : '正常'}
    tone={data.killSwitch.active ? 'bad' : undefined}
    hint={data.killSwitch.active ? '新工单不派发，所有 worker 工具调用被拒绝。' : '未启用。启用后新工单不派发，所有 worker 工具调用被拒绝。'}>
    {data.killSwitch.active ? <div className="ct-inline">
      <Chip tone="bad" label={`已停止：${data.killSwitch.reason || '操作者停止'}（${data.killSwitch.actor} · ${at(data.killSwitch.at)}）`} plain />
      <Button variant="outline" size="sm" onClick={() => void set(false, '')}>解除刹车</Button></div>
      : <div className="ct-inline"><Input value={reason} placeholder="刹车原因（可选）" onChange={event => setReason(event.target.value)} />
        <Button variant="outline" size="sm" onClick={() => void set(true, reason)}>启用刹车</Button></div>}
  </Block>
}

function Traces({ data }: { data: GovernanceView }) {
  return <Block id="traces" title="OpenTelemetry 追踪" count={data.traces.length}
    hint="每个工单一个 traceId；关键动作是 span，导出为 OTLP/JSON，可直接接 collector。">
    {data.traces.length === 0 ? <Empty icon="lanes" text="还没有 trace。" /> : <div className="ct-scroll">
      <table className="ct-table">
        <thead><tr><th>Trace</th><th>工单</th><th>Spans</th><th>最后活动</th><th>状态</th></tr></thead>
        <tbody>{data.traces.map(trace => <tr key={trace.traceId}>
          <td><code className="ct-muted">{trace.traceId.slice(0, 12)}</code></td>
          <td className="ct-mono">{trace.ticket.slice(0, 12)}</td><td className="ct-mono">{trace.spans}</td><td className="ct-muted">{at(trace.lastAt)}</td>
          <td><Chip tone={trace.status === 'error' ? 'bad' : 'ok'} label={trace.status} plain /></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Block>
}

function Scores({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  return <Block id="scores" title={t('governance.scores')} count={data.scores.rows.length}
    hint="按岗位与执行者分开统计：返工率、一次通过、审查通过、单次成功成本。">
    {data.scores.rows.length === 0 ? <Empty icon="user" text={t('governance.noData')} /> : <div className="ct-scroll">
      <table className="ct-table ct-scores">
        <thead><tr><th>{t('governance.role')}</th><th>{t('governance.assigned')}</th>
          <th>{t('governance.completed')}</th><th>失败</th><th>返工</th><th>一次通过</th>
          <th>审查通过</th><th>{t('governance.tokens')}</th><th>{t('governance.cost')}</th></tr></thead>
        <tbody>{data.scores.rows.map(row => <tr key={`${row.kind}:${row.id}`}>
          <td><span className="ct-strong ct-ellipsis">{row.name}</span>
            <div className="ct-muted" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>
              {row.role}{row.dropped ? ` · 丢弃 ${row.dropped}` : ''}{row.stopped ? ` · 停止 ${row.stopped}` : ''} · 成功 {row.successRate}%
              {row.costPerSuccess === null ? '' : ` · 单次 ${cny(row.costPerSuccess)}`}{row.averageMinutes ? ` · 均时 ${minutes(row.averageMinutes)}` : ''}</div></td>
          <td className="ct-mono">{row.assigned}</td><td className="ct-mono">{row.completed}</td><td className="ct-mono">{row.failed}</td>
          <td className="ct-mono">{row.rework} <span className="ct-muted">({row.reworkRate}%)</span></td><td className="ct-mono">{row.firstPass}</td>
          <td className="ct-mono">{row.reviewPass} <span className="ct-muted">({row.reviewPassRate}%)</span></td>
          <td className="ct-mono">{count(row.tokens)}</td><td className="ct-mono">{cny(row.cost)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <div className="ct-muted">{t('governance.assigned')} {data.scores.totals.assigned} · {t('governance.completed')} {data.scores.totals.completed} ·
      {' '}失败 {data.scores.totals.failed} · 丢弃 {data.scores.totals.dropped} · 停止 {data.scores.totals.stopped} ·
      {' '}返工 {data.scores.totals.rework} · 成功率 {data.scores.totals.successRate}% ·
      {' '}{t('governance.tokens')} {count(data.scores.totals.tokens)} · {t('governance.cost')} {cny(data.scores.totals.cost)} ·
      {' '}单次成功成本 {data.scores.totals.costPerSuccess === null ? '—' : cny(data.scores.totals.costPerSuccess)}</div>
  </Block>
}

function Attempts({ data, open, check, merge, revert, evalFrom }: { data: GovernanceView; open: (id: string) => void;
  check: (id: string) => Promise<unknown>; merge: (id: string) => Promise<unknown>; revert: (id: string) => Promise<unknown>;
  evalFrom: (id: string) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Block id="attempts" title={t('governance.attempts')} count={data.attempts.length}
    hint="一次任务多次尝试的完整证据：报告、diff、合并门禁与真实合并结果。">
    {data.attempts.length === 0 ? <Empty icon="review" text={t('governance.noAttempt')} /> : data.attempts.map(ticket =>
      <div className="ct-card" key={ticket.ticketId} style={{ marginBottom: 12 }}>
        <div className="ct-inline">
          <button type="button" className="ct-open ct-strong" onClick={() => open(ticket.ticketId)}>{ticket.title}</button>
          <span className="ct-muted ct-mono">{ticket.ticketId.slice(0, 12)} · {count(ticket.tokens)} tokens</span>
          <Chip tone={ticket.merge.allowed ? 'ok' : 'bad'} label={`${t('governance.mergeGate')}: ${ticket.merge.allowed ? t('governance.mergeAllowed') : t('governance.mergeBlocked')}`} plain />
        </div>
        <p className="ct-muted" style={{ margin: 0 }}>{t('governance.mergeReason')}: {ticket.merge.reason}
          {ticket.merge.directory && <> · {t('governance.worktreePath')}: <code>{ticket.merge.directory}</code></>}
          {ticket.merge.branch && <> · {t('governance.worktreeBranch')}: <code>{ticket.merge.branch}</code></>}</p>
        <div className="ct-checks">{ticket.merge.checks.map(item => <span key={item.key} className="ct-check-pill"
          data-state={item.ok ? 'ok' : 'bad'} title={item.detail}>{item.ok ? '✓' : '×'} {item.label}</span>)}</div>
        <div className="ct-inline">
          <Button size="sm" variant="outline" onClick={() => void check(ticket.ticketId)}>重新检查门禁</Button>
          <ConfirmButton label={ticket.merge.merged ? '再次合并' : '合并到仓库'} title="合并工单"
            disabled={!ticket.merge.allowed} disabledReason={`合入门禁未通过：${ticket.merge.reason}`}
            message={`将 ${ticket.ticketId.slice(0, 12)} 合并到当前仓库分支？`} onConfirm={() => merge(ticket.ticketId)} />
          {ticket.merge.merged && <ConfirmButton label="回滚这次合并" title="回滚合并"
            message={`回滚 ${ticket.merge.mergeCommit?.slice(0, 12) ?? ''}？`} onConfirm={() => revert(ticket.ticketId)} />}
          <Button size="sm" variant="ghost" onClick={() => void evalFrom(ticket.ticketId)}>加入评测集</Button>
        </div>
        <div className="ct-scroll">
          <table className="ct-table ct-attempts">
            <thead><tr><th>#</th><th>{t('governance.state')}</th><th>{t('governance.duration')}</th>
              <th>Tokens</th><th>{t('governance.report')}</th><th>{t('governance.diff')}</th></tr></thead>
            <tbody>{ticket.attempts.map(attempt => <tr key={attempt.id}>
              <td className="ct-mono">#{attempt.index}</td><td><Chip tone={attempt.state === 'done' ? 'ok' : attempt.state === 'failed' ? 'bad' : 'live'} label={attempt.state} plain /></td>
              <td className="ct-mono">{attempt.durationMs === null ? '—' : `${Math.round(attempt.durationMs / 60_000)}m`}</td>
              <td className="ct-mono">{count(attempt.tokens)}<div className="ct-muted">{cny(attempt.cost)}</div></td>
              <td>{attempt.report ? <><div className="ct-strong">{attempt.report.state}</div><div className="ct-muted">{attempt.report.summary.slice(0, 140)}</div></> : '—'}</td>
              <td>{attempt.diff ? <>
                <div className="ct-strong">{attempt.diff.files} files{attempt.diff.truncated ? ' (truncated)' : ''}</div>
                <div className="ct-muted ct-mono">{attempt.diff.base?.slice(0, 8) ?? '?'}..{attempt.diff.head?.slice(0, 8) ?? '?'}</div>
                <div className="ct-muted">{attempt.diff.paths.slice(0, 6).join(', ')}</div>
                <details><summary>patch</summary><pre className="ct-patch">{attempt.diff.patch.slice(0, 2000)}</pre></details>
                {attempt.dirtyAtStart && <div className="ct-muted">起点有未提交改动；未跟踪 {attempt.untracked?.length ?? 0}</div>}
              </> : '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>)}
  </Block>
}

function Evals({ data, run, remove, promote }: { data: GovernanceView; run: (id: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>; promote: (id: string) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Block id="evals" title="Agent 评测集" count={data.evals.length}
    hint="用任意已结束工单的「加入评测集」建立回归样本；Judge 分数决定能否晋升门禁。">
    {data.evals.length === 0 ? <Empty icon="hash" text="还没有评测样本。" /> : <div className="ct-scroll">
      <table className="ct-table" data-fixed style={{ minWidth: 980 }}>
        <thead><tr><th style={{ width: '20%' }}>案例</th><th style={{ width: '20%' }}>最近结果</th><th style={{ width: '12%' }}>Judge</th>
          <th style={{ width: '14%' }}>灰度 / 晋升</th><th style={{ width: '14%' }}>基线</th><th style={{ width: '6%' }}>运行</th>
          <th style={{ width: '14%' }} /></tr></thead>
        <tbody>{data.evals.map(item => <tr key={item.id}>
          <td><span className="ct-strong">{item.title}</span>{item.adversarial && <div><Tag lead>对抗</Tag></div>}
            <div className="ct-muted">{item.tags.join(', ')}</div></td>
          <td>{item.last ? `${item.last.success ? '通过' : '失败'} · ${item.last.report ?? '—'} · ${count(item.last.tokens)} tokens · ${item.last.attempts}次`
            : item.runTicket ? `运行中 ${item.runTicket.slice(0, 12)}` : '未运行'}</td>
          <td>{item.last?.judge ? <><span className="ct-strong ct-mono">{item.last.judge.score}</span> <span className="ct-muted">/ {item.last.judge.threshold}</span>
            <div className="ct-muted">{item.last.judge.passed ? '通过' : '未通过'}</div></> : '—'}
            {item.last?.judge?.checks.some(check => !check.ok) && <div className="ct-muted">
              {item.last.judge.checks.filter(check => !check.ok).map(check => check.label).join('；')}</div>}</td>
          <td>{item.canary ?? 100}%{item.promotion && <div className="ct-muted">
            {item.promotion.passed ? '已晋升' : '未晋升'}：{item.promotion.reason}</div>}</td>
          <td>{item.baseline ? `${item.baseline.success ? '通过' : '失败'} · ${count(item.baseline.tokens)} tokens` : '—'}
            {item.regression && <div className="ct-muted">回归：失败或 token 超基线 30%</div>}</td>
          <td className="ct-mono">{item.runs.length}</td>
          <td className="ct-nowrap"><Button size="sm" variant="outline" disabled={!!item.runTicket}
            onClick={() => void run(item.id)}>运行</Button>{' '}
            <Button size="sm" variant="ghost" disabled={!item.last?.judge} onClick={() => void promote(item.id)}>晋升门禁</Button>{' '}
            <Button size="sm" variant="ghost" onClick={() => void remove(item.id)}>{t('governance.delete')}</Button></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Block>
}

function Approvals({ data, decide }: { data: GovernanceView; decide: (id: string, state: 'approved' | 'denied', challenge: string, note?: string) => Promise<unknown> }) {
  const { t } = usePanel()
  const [denying, setDenying] = useState<{ id: string; challenge: string; note: string } | null>(null)
  const pending = data.approvals.filter(item => item.state === 'pending')
  const denyNow = () => {
    if (!denying || !denying.note.trim()) return
    const target = denying
    setDenying(null)
    void decide(target.id, 'denied', target.challenge, target.note.trim())
  }
  return <Block id="approvals" title={t('governance.approvals')} count={pending.length}
    hint="敏感命令在真正执行前停在这里；逐行 diff 与截图是审批依据。">
    {pending.length === 0 ? <Empty icon="shield" text={t('governance.emptyApprovals')} /> : <div className="ct-list">
      {pending.map(item => <div className="ct-list-row" key={item.id}>
        <div className="ct-inline"><code className="ct-strong ct-mono" style={{ fontSize: 12 }}>{item.command}</code>
          <Tag>{item.category}</Tag><Tag mono>{item.ticket.slice(0, 12)}</Tag><span className="ct-muted">{at(item.at)}</span>
          <span className="ct-muted">签署 {item.approvals?.length ?? 0}/{item.requiredApprovals ?? 1}{item.expiresAt ? ` · 到期 ${at(item.expiresAt)}` : ''}</span></div>
        {item.detail && <div className="ct-muted">{item.detail}</div>}
        <div className="ct-inline" style={{ marginTop: 4 }}>
          <span className="ct-muted">核对码</span>
          <code className="ct-strong ct-mono" style={{ fontSize: 12 }}>{item.challenge ?? '（这张卡没有核对码，不能签字）'}</code>
          <span className="ct-muted">签字时自动带上；一张卡只能签一次，用过即失效</span>
        </div>
        {item.evidence && <div className="ct-muted">证据：{item.evidence}</div>}
        {item.paths?.length ? <div className="ct-inline" style={{ flexWrap: 'wrap', rowGap: 4 }}>
          <span className="ct-muted">改动文件 {item.paths.length} 个</span>
          {item.paths.map(path => <Tag key={path} mono>{path}</Tag>)}
        </div> : null}
        {item.diff ? <details><summary className="ct-muted">逐行改动（+ 新增 / − 删除）{item.diffTruncated ? ' · 已截断' : ''}</summary>
          <pre className="ct-patch">{item.diff}</pre></details>
          : <div className="ct-muted">没有逐行改动可看：这条审批只留了文件摘要，批准前请先让执行者补 diff。</div>}
        {item.screenshots?.length ? <div className="ct-shots">
          {item.screenshots.map((shot, index) => {
            const name = shot.path.split(/[\\/]/).pop() ?? ''
            const href = name
              ? `/orchestrator/evidence/${encodeURIComponent(item.ticket)}/${encodeURIComponent(name)}`
              : `/orchestrator/evidence/${encodeURIComponent(item.ticket)}/${index}`
            return <a key={`${shot.path}:${index}`} href={href} target="_blank" rel="noreferrer">
              <figure><img src={href} alt={shot.caption ?? `截图 ${index + 1}`} loading="lazy" />
                <figcaption>{shot.caption ?? `截图 ${index + 1}`}</figcaption></figure></a>
          })}
        </div> : null}
        <div className="ct-inline" style={{ marginTop: 8 }}>
          <Button size="sm" variant="outline" disabled={!item.challenge}
            onClick={() => void decide(item.id, 'approved', item.challenge ?? '')}>{t('governance.approve')}</Button>
          <Button size="sm" variant="ghost" disabled={!item.challenge}
            onClick={() => setDenying({ id: item.id, challenge: item.challenge ?? '', note: '' })}>{t('governance.deny')}</Button>
        </div>
      </div>)}
    </div>}
    {denying ? <Modal open onClose={() => setDenying(null)} title="拒绝并退回返工" closeLabel={t('close')}
      description="拒绝理由会作为返工要求发给执行者；没有理由就拒绝，只会关掉这条审批，不会派任何返工。"
      footer={<>
        <Button size="sm" variant="ghost" onClick={() => setDenying(null)}>取消</Button>
        <Button size="sm" disabled={!denying.note.trim()} onClick={denyNow}>确认拒绝并派返工</Button>
      </>}>
      <label className="ct-form-grid" style={{ gap: 6 }}>
        <span className="ct-muted">拒绝理由（写清哪个文件、哪处行为不对、期望是什么）</span>
        <textarea className="dt-textarea" rows={4} maxLength={400} value={denying.note} autoFocus
          onChange={event => setDenying({ id: denying.id, challenge: denying.challenge, note: event.target.value })}
          placeholder="例：src/invoice.mjs 里金额等于 100 仍走旧分支，应当 >= 100 返回新价，并补一条边界测试。" />
      </label>
    </Modal> : null}
  </Block>
}

function Audit({ data, reseal }: { data: GovernanceView; reseal: () => Promise<unknown> }) {
  const { t } = usePanel()
  const alerts = data.alerts ?? []
  return <Block id="audit" title={t('governance.audit')} count={data.audit.length}
    tone={!data.auditIntegrity.ok || alerts.length > 0 ? 'bad' : undefined}
    hint={`操作者 ${data.actor} · 哈希链：${data.auditIntegrity.ok ? `完整 ${data.auditIntegrity.checked} 条`
      : `断裂于 #${data.auditIntegrity.brokenAt ?? '?'}（${data.auditIntegrity.reason ?? '未知'}）`}`}
    side={!data.auditIntegrity.ok ? <Button size="sm" variant="outline" onClick={() => void reseal()}>重新封存</Button> : undefined}>
    {alerts.length > 0 && <div className="ct-list" style={{ marginBottom: 8 }}>
      <div className="ct-inline"><Tag>高危告警</Tag><span className="ct-strong">{alerts.length} 条</span>
        <span className="ct-muted">起浏览器、访问本机与内网、审批核对码不对等事件单列在这里，同时进了通知</span></div>
      {alerts.slice(0, 8).map(event => <div className="ct-list-row" key={`alert-${event.seq}`}>
        <div className="ct-inline"><Tag mono>{event.seq}</Tag><span className="ct-strong">{event.kind} · {event.action}</span>
          <span className="ct-muted">{at(event.at)} · {event.actor}</span></div>
        <div className="ct-muted">{event.detail}</div>
      </div>)}
    </div>}
    {data.audit.length === 0 ? <Empty icon="list" text={t('governance.noData')} /> : <div className="ct-scroll">
      <table className="ct-table ct-audit">
        <thead><tr><th>#</th><th>{t('governance.at')}</th><th>{t('governance.category')}</th>
          <th>{t('governance.action')}</th><th>{t('governance.detail')}</th><th>Hash</th></tr></thead>
        <tbody>{data.audit.slice().reverse().map(event => <tr key={event.seq}>
          <td className="ct-mono">{event.seq}</td><td className="ct-muted">{at(event.at)}</td><td>{event.kind}</td>
          <td><span className="ct-strong">{event.action}</span>{event.severity && <Tag mono>{event.severity}</Tag>}
            <div className="ct-muted">{event.actor}</div></td>
          <td>{event.detail}{event.ticket && <div className="ct-muted ct-mono">{event.ticket.slice(0, 12)}</div>}</td>
          <td><code className="ct-muted">{event.hash?.slice(0, 10) ?? 'legacy'}</code></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Block>
}

function Capabilities({ data, remove, confirm, reload }: { data: GovernanceView; remove: (id: string) => Promise<unknown>;
  confirm: (id: string) => Promise<unknown>; reload: () => Promise<unknown> }) {
  const { t, call, notify } = usePanel()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tags, setTags] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    if (!title.trim() || !body.trim() || busy) return
    setBusy(true)
    try {
      await call('POST governance/knowledge', { body: { title: title.trim(), body: body.trim(),
        tags: tags.split(',').map(tag => tag.trim()).filter(Boolean) } })
      setTitle(''); setBody(''); setTags('')
      await reload()
    } catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  return <>
    <Block id="capabilities" title={t('governance.capabilities')} count={data.capabilities.skills.length + data.capabilities.tools.length}
      hint="哪些技能与工具，分别由哪些岗位持有；记忆层按岗位隔离。">
      <div className="ct-split2">
        <div>
          <h3 className="ct-h2">{t('governance.skills')}</h3>
          <div className="ct-scroll"><table className="ct-table"><tbody>
            {data.capabilities.skills.map(skill => <tr key={skill.name}><th style={{ width: '45%' }}><code className="ct-mono">{skill.name}</code></th>
              <td className="ct-muted">{skill.owners.join(', ')}</td></tr>)}
          </tbody></table></div>
        </div>
        <div>
          <h3 className="ct-h2">{t('governance.tools')}</h3>
          <div className="ct-scroll"><table className="ct-table"><tbody>
            {data.capabilities.tools.map(tool => <tr key={tool.name}><th style={{ width: '45%' }}><code className="ct-mono">{tool.name}</code></th>
              <td className="ct-muted">{tool.owners.length ? tool.owners.join(', ') : '—'}</td></tr>)}
          </tbody></table></div>
        </div>
      </div>
      <h3 className="ct-h2">{t('governance.memory')}</h3>
      {data.capabilities.memory.length === 0 ? <p className="ct-muted" style={{ margin: 0 }}>{t('governance.noData')}</p> : <div className="ct-scroll"><table className="ct-table">
        <tbody>{data.capabilities.memory.map(item => <tr key={item.id}><th style={{ width: 180 }}>{item.name}<div className="ct-muted">{item.role}</div></th>
          <td>{item.memory}</td></tr>)}</tbody>
      </table></div>}
    </Block>
    <Block id="knowledge" title={t('governance.knowledge')} count={data.capabilities.knowledge.length}
      hint="候选条目先进候选区，确认后才参与检索；被引用的次数会显示出来。">
      {data.capabilities.knowledge.length === 0 ? <Empty icon="inbox" text={t('governance.emptyKnowledge')} /> : <div className="ct-scroll">
        <table className="ct-table" data-fixed style={{ minWidth: 760 }}>
          <thead><tr><th style={{ width: '32%' }}>{t('governance.knowledgeTitle')}</th><th>{t('governance.detail')}</th><th style={{ width: 150 }} /></tr></thead>
          <tbody>{data.capabilities.knowledge.map(item => <tr key={item.id}><td><span className="ct-strong">{item.title}</span>
            <div className="ct-muted">{item.tags.join(', ')} · {item.status === 'candidate' ? '候选' : '已确认'} · 引用 {item.uses ?? 0}</div></td>
            <td>{item.body}</td>
            <td className="ct-nowrap">{item.status === 'candidate' && <Button size="sm" variant="outline"
              onClick={() => void confirm(item.id)}>确认入库</Button>}{' '}
              <Button size="sm" variant="ghost" icon={<Icon name="trash" size={14} />} onClick={() => void remove(item.id)}>{t('governance.delete')}</Button></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <div className="ct-form-grid">
        <label className="ct-label"><span>{t('governance.knowledgeTitle')}</span><Input value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label className="ct-label"><span>{t('governance.knowledgeTags')}</span><Input value={tags} onChange={event => setTags(event.target.value)} /></label>
        <label className="ct-label ct-span2"><span>{t('governance.knowledgeBody')}</span>
          <textarea className="dt-textarea" value={body} rows={3} onChange={event => setBody(event.target.value)} /></label>
      </div>
      <div className="ct-inline"><span style={{ flex: 1 }} /><Button variant="outline" size="sm" disabled={busy || !title.trim() || !body.trim()}
        onClick={() => void add()}>{t('governance.add')}</Button></div>
    </Block>
  </>
}

function Memory({ data, act, call, reload }: { data: GovernanceView; act: (work: () => Promise<unknown>) => Promise<void>
  call: Call; reload: () => Promise<void> }) {
  const { t } = usePanel()
  const [role, setRole] = useState('')
  const [scope, setScope] = useState('')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<GovernanceView['memory']>()
  const removeOne = (id: string) => act(async () => { await call('DELETE governance/memory/:id', { id }); setPicked(undefined) })
  const prune = () => act(() => call('POST governance/memory/prune', { body: {} }))
  const filter = () => act(async () => { setPicked(await call('GET governance/memory', { query: { role, scope: scope || undefined, q: q || undefined } })) })
  const view = picked ?? data.memory
  return <Block id="memory" title="记忆" count={data.memory.entries.length}
    hint="工作、情景、语义三层记忆的现存条目；每行带过期时间，可逐条删除或清理已过期。删除与清理都会写进审计。">
    <div className="ct-inline" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
      <Input value={role} placeholder="岗位" aria-label="岗位" style={{ width: 140 }}
        onChange={event => setRole(event.target.value)} />
      <select className="dt-select" value={scope} aria-label="层级" onChange={event => setScope(event.target.value)}>
        <option value="">全部层级</option><option value="working">working</option>
        <option value="episodic">episodic</option><option value="semantic">semantic</option>
      </select>
      <Input value={q} placeholder="搜索记忆内容" aria-label="搜索记忆内容" style={{ width: 220 }}
        onChange={event => setQ(event.target.value)} />
      <Button size="sm" variant="outline" icon={<Icon name="filter" size={14} />} onClick={() => void filter()}>筛选</Button>
      {picked && <Button size="sm" variant="ghost" onClick={() => setPicked(undefined)}>回到全部</Button>}
      <span style={{ flex: 1 }} />
      <span className="ct-muted">working {data.memory.layers.working} · episodic {data.memory.layers.episodic} · semantic {data.memory.layers.semantic}</span>
      <Button size="sm" variant="outline" icon={<Icon name="trash" size={14} />} disabled={data.memory.entries.length === 0}
        onClick={() => void prune()}>清理已过期</Button>
    </div>
    {view.entries.length === 0 ? <Empty icon="history" text="还没有任何记忆条目" /> : <table className="ct-table" data-fixed style={{ minWidth: 720 }}>
      <thead><tr><th style={{ width: 84 }}>层级</th><th style={{ width: 120 }}>岗位</th><th>内容</th>
        <th style={{ width: 130 }}>过期</th><th style={{ width: 60 }} /></tr></thead>
      <tbody>{view.entries.map(item => <tr key={item.id}>
        <td><Tag>{item.scope}</Tag></td>
        <td>{item.role}<div className="ct-muted">{item.ticket}</div></td>
        <td>{item.text}{item.source && <div className="ct-muted">来源 {item.source}</div>}
          {item.tags.length > 0 && <div className="ct-muted">{item.tags.join(', ')}</div>}</td>
        <td className="ct-nowrap">{at(item.expiresAt)}</td>
        <td className="ct-nowrap"><Button size="sm" variant="ghost" icon={<Icon name="trash" size={14} />}
          onClick={() => void removeOne(item.id)}>{t('governance.delete')}</Button></td>
      </tr>)}</tbody>
    </table>}
    <div className="ct-muted" style={{ marginTop: 8 }}>
      只清理已过期条目；未过期的要逐条删除，删除动作落在审计里，可追溯到具体记忆 id。
    </div>
  </Block>
}

function Flows({ data, open }: { data: GovernanceView; open: (id: string) => void }) {
  const { t } = usePanel()
  return <Block id="flows" title={t('governance.flows')} count={data.flows.length}
    hint="接单、点将、执行、审查、质量、收尾各有一个主流程 skill；bug 修复挂 flow-debug，安全挂 flow-security；发布由人签字。">
    {data.flows.length === 0 ? <Empty icon="lanes" text={t('governance.noData')} /> : <div className="ct-list">
      {data.flows.map(flow => <div className="ct-list-row" key={flow.ticketId} style={{ borderBottom: '1px solid var(--ct-line)', paddingBottom: 10 }}>
        <div className="ct-inline">
          <button type="button" className="ct-open ct-strong" onClick={() => open(flow.ticketId)}>{flow.title}</button>
          <Tag>{flow.state}</Tag>
          {flow.execution && <span className="ct-muted">当前节点 {flow.execution.node} · {flow.execution.skills.join(', ') || '人签字'}</span>}
        </div>
        <div className="ct-flow" style={{ marginTop: 6 }}>{flow.nodes.map((node, index) => {
          const nodeSkills = node.skills ?? (node.skill ? [node.skill] : [])
          return <Fragment key={node.key}>
            {index > 0 && <span className="ct-arrow">→</span>}
            <span className="ct-node" data-state={node.status} data-skill-state={node.skillState}
              title={[node.at ? at(node.at) : '', nodeSkills.length ? `${nodeSkills.join(' + ')} · ${node.skillState}` : ''].filter(Boolean).join(' · ') || undefined}>
              {node.label}{nodeSkills.length > 0 && <span className="ct-muted"> · {nodeSkills.join(' + ')}</span>}
            </span>
          </Fragment>
        })}</div>
      </div>)}
    </div>}
  </Block>
}

const SECTIONS = [
  { id: 'intake', label: '项目立项' },
  { id: 'project', label: '项目详情' },
  { id: 'approvals', label: '敏感审批' },
  { id: 'doctor', label: '启动自检' },
  { id: 'capacity', label: '容量与成本' },
  { id: 'config', label: '配置版本' },
  { id: 'registry', label: 'Agent 注册表' },
  { id: 'policy', label: '策略与刹车' },
  { id: 'traces', label: '追踪' },
  { id: 'scores', label: '绩效' },
  { id: 'attempts', label: '批次与合并' },
  { id: 'evals', label: '评测' },
  { id: 'capabilities', label: '能力与知识' },
  { id: 'memory', label: '记忆' },
  { id: 'flows', label: '流程' },
  { id: 'audit', label: '审计' },
] as const

export function GovernancePage() {
  const { t, call, navigate, notify } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET governance'), [])
  const [busy, setBusy] = useState(false)
  const [actor, setActor] = useState(() => { try { return localStorage.getItem('dsh-orchestrator-actor') || 'Admin' } catch { return 'Admin' } })
  const [active, setActive] = useState<string>('intake')
  const act = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await work(); await reload() }
    catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  const restore = (revision: number) => act(() => call('POST governance/config/restore', { body: { revision } }))
  const decide = (id: string, state: 'approved' | 'denied', challenge: string, note?: string) =>
    act(() => call('POST governance/approvals/:id', { id, body: { state, challenge, ...(note ? { note } : {}) } }))
  const remove = (id: string) => act(() => call('DELETE governance/knowledge/:id', { id }))
  const confirm = (id: string) => act(() => call('POST governance/knowledge/:id/confirm', { id }))
  const reseal = () => act(() => call('POST governance/audit/reseal'))
  const sweepAgents = () => act(() => call('POST governance/agents/sweep'))
  const retireAgent = (id: string) => act(() => call('POST governance/agents/:id/retire', { id, body: { reason: 'retired from registry' } }))
  const savePolicy = (rules: GovernanceView['policy']['rules']) => act(() => call('PUT governance/policy', { body: { rules } }))
  const setBrake = (active: boolean, reason: string) => act(() => call('POST governance/kill-switch', { body: { active, reason } }))
  const check = (id: string) => act(() => call('POST governance/merge/:id/check', { id }))
  const merge = (id: string) => act(() => call('POST governance/merge/:id', { id }))
  const revert = (id: string) => act(() => call('POST governance/merge/:id/revert', { id }))
  const evalFrom = (id: string) => act(() => call('POST governance/eval/from-ticket/:id', { id }))
  const runEval = (id: string) => act(() => call('POST governance/eval/:id/run', { id }))
  const promoteEval = (id: string) => act(() => call('POST governance/eval/:id/promote', { id }))
  const removeEval = (id: string) => act(() => call('DELETE governance/eval/:id', { id }))
  const changeActor = (value: string) => {
    setActor(value)
    try { localStorage.setItem('dsh-orchestrator-actor', value.trim() || 'Admin') } catch { /* Storage may be disabled. */ }
  }
  const open = (id: string) => navigate({ page: 'execution', id })
  const jump = (id: string) => {
    setActive(id)
    const target = document.getElementById(`gov-${id}`) ?? document.getElementById(id)
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const counts: Record<string, string> = data ? {
    intake: String(data.projects.length),
    project: data.projects.length ? '1' : '',
    approvals: String(data.approvals.filter(item => item.state === 'pending').length),
    doctor: `${data.doctor.checks.filter(check => check.status === 'ok').length}/${data.doctor.checks.length}`,
    config: `r${data.config.revision}`,
    registry: String(data.agents.length),
    policy: String(data.policy.rules.length),
    traces: String(data.traces.length),
    scores: String(data.scores.rows.length),
    attempts: String(data.attempts.length),
    evals: String(data.evals.length),
    capabilities: String(data.capabilities.skills.length + data.capabilities.tools.length),
    memory: String(data.memory.entries.length),
    flows: String(data.flows.length),
    audit: String(data.audit.length),
  } : {}
  return <div className="ct-page">
    <ConsoleHead title={t('governance.title')} sub={t('governance.sub')} side={<>
      <span className="ct-muted">操作者</span>
      <Input value={actor} onChange={event => changeActor(event.target.value)} aria-label="操作者" style={{ width: 120 }} />
      <span className="ct-muted">{t('governance.at')} {at(data?.at)}</span>
      <Button variant="ghost" size="sm" icon={<Icon name="refresh" />} disabled={busy} onClick={() => void act(async () => undefined)}>
        {t('governance.refresh')}</Button>
    </>} />
    <LoadState error={error} loading={!data} />
    {data && <div className="ct-gov-shell">
      <nav className="ct-gov-index" aria-label="调度分区">
        {SECTIONS.map(section => <button type="button" key={section.id} className="ct-index-btn" data-active={active === section.id || undefined}
          onClick={() => jump(section.id)}>
          <span>{section.label}</span><span className="ct-index-count">{counts[section.id] ?? ''}</span>
        </button>)}
      </nav>
      <div className="ct-gov-stack">
        <Projects data={data} reload={reload} />
        <Approvals data={data} decide={decide} />
        <Doctor data={data} />
        <Capacity data={data} />
        <Config data={data} restore={restore} />
        <Registry data={data} retire={retireAgent} sweep={sweepAgents} />
        <div className="ct-split2"><Policies data={data} save={savePolicy} /><Brake data={data} set={setBrake} /></div>
        <Traces data={data} />
        <Scores data={data} />
        <Attempts data={data} open={open} check={check} merge={merge} revert={revert} evalFrom={evalFrom} />
        <Evals data={data} run={runEval} remove={removeEval} promote={promoteEval} />
        <Capabilities data={data} remove={remove} confirm={confirm} reload={reload} />
        <Memory data={data} act={act} call={call} reload={reload} />
        <Flows data={data} open={open} />
        <Audit data={data} reseal={reseal} />
      </div>
    </div>}
  </div>
}
