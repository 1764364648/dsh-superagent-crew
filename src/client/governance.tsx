/** Governance page: startup doctor, budgets, configuration rollback, scorecards, attempts, approvals, audit, capabilities, and flows. */
import { Fragment, useState } from 'react'
import { usePoll, type GovernanceView, type WorkforceView } from './api.ts'
import { Button, Icon, Input } from './controls.tsx'
import { usePanel } from './provider.tsx'
import { ConfirmButton, LoadState, Section } from './widgets.tsx'
import type { ProjectPlanInput, ProjectStaffing } from '../app/projects.ts'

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
const checksState: Record<string, string> = { passed: '检查已通过', pending: '等待检查', failed: '检查未通过' }
const checkKinds = ['typecheck', 'build', 'unit', 'integration', 'sast', 'secret', 'dependency', 'mutation', 'property',
  'differential', 'fuzz', 'formal'] as const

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
  const [maxParallel, setMaxParallel] = useState('3')
  const [issueUrl, setIssueUrl] = useState('')
  const [releaseCommands, setReleaseCommands] = useState('')
  const [releaseEnvironment, setReleaseEnvironment] = useState('production')
  const [releaseRollback, setReleaseRollback] = useState('')
  const [releaseMonitor, setReleaseMonitor] = useState('')
  const [qualityCommands, setQualityCommands] = useState('')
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
  const [maxReviewMinutes, setMaxReviewMinutes] = useState('30')
  const [allowRiskAcceptance, setAllowRiskAcceptance] = useState(true)
  const [reviewJson, setReviewJson] = useState('')
  const [riskReason, setRiskReason] = useState('')
  const [releaseEvidence, setReleaseEvidence] = useState('')
  const [selected, setSelected] = useState<string | undefined>()
  const [prUrl, setPrUrl] = useState('')
  const [gateEvidence, setGateEvidence] = useState<Record<string, string>>({})
  const [programTitle, setProgramTitle] = useState('')
  const [programMode, setProgramMode] = useState<'sequential' | 'parallel'>('sequential')
  const [programTargets, setProgramTargets] = useState('')
  const [externalSource, setExternalSource] = useState<'jira' | 'linear'>('jira')
  const [externalTitle, setExternalTitle] = useState('')
  const [externalDescription, setExternalDescription] = useState('')
  const [externalRef, setExternalRef] = useState('')
  const [busy, setBusy] = useState(false)
  const current = data.projects.find(project => project.id === selected) ?? data.projects[0]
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
  const reviewerChannel = current?.team.find(member => member.role === 'reviewer')
  const advancedChanges = [
    typeChoice !== '', riskChoice !== '', maxParallel !== '3',
    !verificationEnabled, verificationMode !== 'auto', minReviewerModels !== '1', reviewPasses !== 'auto',
    maxDiffLines !== '200', maxReviewDiffLines !== '400', mutationThreshold !== '80', requiredChecks.trim() !== '',
    maxContextFiles !== '6', maxContextChars !== '48000', sastBaseline.trim() !== '.dsh/sast-baseline.json',
    confidenceThreshold !== '0', maxReviewTokens !== '250000', maxReviewMinutes !== '30',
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
    // The project manager model gets one shot at proposing a roster from the registered pool. It never invents a role;
    // the server validates the answer and falls back to the rule roster with an explicit provenance when needed.
    let staffing: ProjectStaffing | undefined
    try {
      staffing = await call('POST governance/projects/staffing', { body: { requirement: requirement.trim(),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(typeChoice ? { type: typeChoice as ProjectPlanInput['type'] } : {}),
        ...(riskChoice ? { risk: riskChoice as ProjectPlanInput['risk'] } : {}),
        ...(pinnedWakerIds.length ? { pinnedWakerIds } : {}) } })
    } catch (failure) {
      notify(`项目经理选岗失败，将用规则名册立项：${failure instanceof Error ? failure.message : String(failure)}`)
    }
    const project = await call('POST governance/projects', { body: { requirement: requirement.trim(),
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(typeChoice ? { type: typeChoice as ProjectPlanInput['type'] } : {}),
      ...(riskChoice ? { risk: riskChoice as ProjectPlanInput['risk'] } : {}),
      ...(repository.trim() ? { repository: repository.trim() } : {}),
      ...(pinnedWakerIds.length ? { pinnedWakerIds } : {}),
      ...(staffing ? { staffing } : {}),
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
        allowRiskAcceptance },
      maxParallel: boundedNumber(maxParallel, 3, 1, 8) } })
    if (staffing?.source === 'model') notify(`项目经理模型 ${staffing.model} 选了 ${staffing.roles.length} 个岗位；已立项，未派人。`)
    else if (staffing) notify(`项目经理选岗未通过，已用规则名册兜底；原因已写进项目。`)
    setRequirement(''); setTitle(''); setTypeChoice(''); setRiskChoice(''); setRepository(''); setMaxParallel('3'); setRequiredChecks(''); setPinnedWakerIds([]); setSelected(project.id)
  })
  const createFromIssue = () => act(async () => {
    const project = await call('POST governance/projects/intake/github-issue', { body: { url: issueUrl.trim() } })
    setIssueUrl(''); setSelected(project.id)
  })
  const startProgram = (id: string) => act(() => call('POST governance/programs/:id/start', { id, body: {} }))
  const refreshIntake = (id: string) => act(() => call('POST governance/projects/:id/intake/refresh', { id, body: {} }))
  const createProgram = () => act(async () => {
    const targets = programTargets.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [repo, ...rest] = line.split('|')
      return { repository: (repo ?? '').trim(), requirement: rest.join('|').trim() }
    })
    if (targets.length < 2) { notify('多仓项目至少两行，每行格式：仓库绝对路径 | 该仓库的需求'); return }
    if (targets.some(target => !target.repository || !target.requirement)) { notify('每行都必须有仓库路径和需求，格式：仓库绝对路径 | 需求'); return }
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
  const start = (id: string) => act(() => call('POST governance/projects/:id/start', { id, body: {} }))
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
      maxReviewMinutes: boundedNumber(maxReviewMinutes, 30, 0, 240), rules: parseRuleLines(reviewRules),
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
  return <Section title="软件公司 · 项目立项" count={data.projects.length} icon="lanes"
    hint="提需求后先立项：系统判断项目类型和风险，从数字员工里编组，给出 DRI、任务 DAG 和评审门。确认后才派人。">
    <div className="dt-gov-project-intake">
      <div className="dt-gov-project-requirement-label">
        <span>需求（必填）</span>
        <span className="dt-gov-muted">写清要做什么、给谁用、什么算完成；其余都可留空。</span>
      </div>
      <textarea className="dt-gov-textarea" rows={4} maxLength={2000} value={requirement}
        placeholder="例：给 LogLens 增加崩溃日志一键导出，导出前脱敏，安卓 8 以上可用。"
        onChange={event => setRequirement(event.target.value)} />
      <div className="dt-gov-project-intake-basics">
        <Input value={title} maxLength={80} placeholder="项目名（可选，留空自动取需求首句）" onChange={event => setTitle(event.target.value)} />
        <Input value={repository} maxLength={300} placeholder="仓库绝对路径（可选；留空用设置里的 execution.repository）"
          onChange={event => setRepository(event.target.value)} />
      </div>
      <div className="dt-gov-project-intake-foot">
        <span className="dt-gov-muted">项目经理模型会在已注册的 21 个岗位里，按这次需求决定要谁、为什么；岗位不能编造。服务端校验核心工序，模型失败才回退规则名册。先只编制、不派人；确认开工后才执行。</span>
        <Button variant="outline" size="sm" disabled={busy || !requirement.trim()} onClick={() => void create()}>立项并编制</Button>
      </div>

      <details className="dt-gov-project-advanced">
        <summary>
          高级设置（可选）
          {advancedChanges ? ` · 已自定义 ${advancedChanges} 项` : ' · 当前全部使用推荐默认'}
        </summary>
        <p className="dt-gov-muted">不改也能直接立项。这里只覆盖默认策略；高风险的安全岗、安全门和单人发布签字不会被关掉。</p>

        <fieldset className="dt-gov-project-advanced-group">
          <legend>识别与派工</legend>
          <div className="dt-gov-project-advanced-grid">
            <select className="dt-select" value={typeChoice} onChange={event => setTypeChoice(event.target.value)}>
              <option value="">自动识别类型</option>
              <option value="feature">新功能</option><option value="bugfix">缺陷修复</option>
              <option value="architecture">架构改造</option><option value="ui">界面/体验</option>
              <option value="release">发布</option><option value="security">安全</option>
            </select>
            <select className="dt-select" value={riskChoice} onChange={event => setRiskChoice(event.target.value)}>
              <option value="">自动评估风险</option><option value="low">低风险</option>
              <option value="medium">中风险</option><option value="high">高风险</option>
            </select>
            <label className="dt-gov-advanced-field"><span>并行上限（默认 3）</span>
              <Input inputMode="numeric" value={maxParallel} onChange={event => setMaxParallel(event.target.value)} />
            </label>
            <div className="dt-gov-advanced-field"><span>发布签字人数</span>
              <small className="dt-gov-muted">固定 1 人</small>
            </div>
          </div>
        </fieldset>

        <fieldset className="dt-gov-project-advanced-group">
          <legend>盲审与证据</legend>
          <div className="dt-gov-project-advanced-grid">
            <label className="dt-gov-muted"><input type="checkbox" checked={verificationEnabled}
              onChange={event => setVerificationEnabled(event.target.checked)} /> 强验证（可跨模型）</label>
            <select className="dt-select" value={verificationMode}
              onChange={event => setVerificationMode(event.target.value as typeof verificationMode)}>
              <option value="auto">自动：reviewer 显式配置第二个模型才跨模型</option>
              <option value="multi-model">强制多模型：reviewer 必须显式配置不同模型</option>
              <option value="single-model">单模型：只切断上下文</option>
            </select>
            <label className="dt-gov-advanced-field"><span>最少不同 reviewer 模型数（默认 1）</span>
              <Input value={minReviewerModels} onChange={event => setMinReviewerModels(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>盲审遍数</span>
              <select className="dt-select" value={reviewPasses} onChange={event => setReviewPasses(event.target.value as typeof reviewPasses)}>
                <option value="auto">自动：高风险两遍，其余一遍</option>
                <option value="2">两遍盲审</option>
                <option value="1">一遍盲审</option>
              </select>
            </label>
            <label className="dt-gov-advanced-field"><span>单块 diff 上限（默认 200 行）</span>
              <Input value={maxDiffLines} onChange={event => setMaxDiffLines(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>整包 diff 总上限（默认 400 行）</span>
              <Input value={maxReviewDiffLines} onChange={event => setMaxReviewDiffLines(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>变异分数阈值（默认 80%）</span>
              <Input value={mutationThreshold} onChange={event => setMutationThreshold(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>必需证据（留空自动：typecheck、build、unit…）</span>
              <Input value={requiredChecks} onChange={event => setRequiredChecks(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>盲审上下文文件数（默认 6，0=只给 diff）</span>
              <Input value={maxContextFiles} onChange={event => setMaxContextFiles(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>上下文总字符上限（默认 48000）</span>
              <Input value={maxContextChars} onChange={event => setMaxContextChars(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>SAST baseline 文件（默认 .dsh/sast-baseline.json）</span>
              <Input value={sastBaseline} onChange={event => setSastBaseline(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>低置信度过滤阈值（默认 0，不过滤）</span>
              <Input value={confidenceThreshold} onChange={event => setConfidenceThreshold(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>单遍审查 token 上限（默认 250000）</span>
              <Input value={maxReviewTokens} onChange={event => setMaxReviewTokens(event.target.value)} />
            </label>
            <label className="dt-gov-advanced-field"><span>单遍审查分钟上限（默认 30）</span>
              <Input value={maxReviewMinutes} onChange={event => setMaxReviewMinutes(event.target.value)} />
            </label>
            <label className="dt-gov-muted"><input type="checkbox" checked={allowRiskAcceptance}
              onChange={event => setAllowRiskAcceptance(event.target.checked)} /> 允许高风险风险接受</label>
          </div>
        </fieldset>

        <fieldset className="dt-gov-project-advanced-group">
          <legend>规则与例外</legend>
          <div className="dt-gov-project-advanced-grid dt-gov-project-advanced-wide">
            <textarea className="dt-gov-textarea" value={reviewRules} rows={2}
              placeholder={'团队规则，每行一条；可写成 glob | 规则。例：src/auth/** | 所有鉴权失败必须返回 403，不能回显用户是否存在'}
              onChange={event => setReviewRules(event.target.value)} />
            <textarea className="dt-gov-textarea" value={knownNonIssues} rows={2}
              placeholder={'已确认的非问题，每行一条；格式：glob | 原因，或 glob | 问题关键词 | 原因。例：src/generated/** | 自动生成，不手改'}
              onChange={event => setKnownNonIssues(event.target.value)} />
          </div>
        </fieldset>
      </details>
      <details className="dt-gov-project-advanced">
        <summary>指定上场专家（可选） · {enabledWakers.length} 人 · 不选就由项目经理选</summary>
        <p className="dt-gov-muted">勾选的人一定进队，项目经理只在剩下的岗位补人；一个员工最多占一个岗位。也可以在这里直接新建专家，现建现用。</p>
        <div className="dt-gov-project-pinned-list">
          {[...enabledWakers].sort((a, b) => Number(pinnedWakerIds.includes(b.id)) - Number(pinnedWakerIds.includes(a.id)))
            .map(waker => <label key={waker.id} className="dt-gov-project-pinned">
            <input type="checkbox" checked={pinnedWakerIds.includes(waker.id)}
              onChange={event => setPinnedWakerIds(ids => event.target.checked ? [...new Set([...ids, waker.id])] : ids.filter(id => id !== waker.id))} />
            <span>{waker.name}</span><em>{waker.role}</em>
          </label>)}
          {!enabledWakers.length && <span className="dt-gov-muted">还没有启用中的数字员工；在下面新建一个，或去“数字员工”页管理。</span>}
        </div>
        <div className="dt-gov-project-add">
          <Input value={newWakerName} maxLength={40} placeholder="新专家名字，例如 接口联调工程师"
            onChange={event => setNewWakerName(event.target.value)} />
          <Input value={newWakerRole} maxLength={40} placeholder="岗位，例如 后端 / 接口联调"
            onChange={event => setNewWakerRole(event.target.value)} />
          <Button size="sm" variant="outline" disabled={addingWaker || !newWakerName.trim() || !newWakerRole.trim()}
            onClick={() => { void addWaker() }}>{addingWaker ? '添加中…' : '添加并指定'}</Button>
        </div>
      </details>
      <details className="dt-gov-project-advanced">
        <summary>从已有需求导入，或建立多仓项目（可选）</summary>
        <p className="dt-gov-muted">已经有 Issue、Jira/Linear 单，或者要一次编排多个仓库时再用；直接写需求立项不需要打开。</p>
      <div className="dt-gov-project-issue">
        <Input value={issueUrl} placeholder="或粘贴 GitHub Issue 链接，直接读标题/正文立项"
          onChange={event => setIssueUrl(event.target.value)} />
        <Button variant="ghost" size="sm" disabled={busy || !issueUrl.trim()} onClick={() => void createFromIssue()}>从 Issue 立项</Button>
      </div>
      <div className="dt-gov-project-issue">
        <select className="dt-select" value={externalSource} onChange={event => setExternalSource(event.target.value === 'linear' ? 'linear' : 'jira')}>
          <option value="jira">Jira</option><option value="linear">Linear</option>
        </select>
        <Input value={externalRef} placeholder="外部单号（可留空）" onChange={event => setExternalRef(event.target.value)} />
        <Input value={externalTitle} placeholder="外部需求标题" onChange={event => setExternalTitle(event.target.value)} />
      </div>
      <textarea className="dt-gov-textarea" value={externalDescription} rows={2}
        placeholder="粘贴 Jira / Linear 需求正文；外部适配器负责验签，这里只登记已归一化的需求。"
        onChange={event => setExternalDescription(event.target.value)} />
      <div className="dt-gov-project-intake-foot">
        <span className="dt-gov-muted">也可以由 Jira webhook / Linear AgentSession 适配器调用 intake API，再进入正常立项与 DAG。</span>
        <Button variant="ghost" size="sm" disabled={busy || !externalTitle.trim() || !externalDescription.trim()}
          onClick={() => void createExternal()}>从 Jira/Linear 立项</Button>
      </div>
      <div className="dt-gov-program-intake">
        <div className="dt-gov-project-intake-options">
          <Input value={programTitle} placeholder="多仓项目名（例：支付链路升级）" onChange={event => setProgramTitle(event.target.value)} />
          <select className="dt-select" value={programMode} onChange={event => setProgramMode(event.target.value === 'parallel' ? 'parallel' : 'sequential')}>
            <option value="sequential">多仓串行（前一个仓库发布完再动下一个）</option>
            <option value="parallel">多仓并行（所有仓库同时开工）</option>
          </select>
        </div>
        <textarea className="dt-gov-textarea" value={programTargets} rows={3}
          placeholder={'每个仓库一行：仓库绝对路径 | 该仓库的需求\nD:\\work\\pay-api | 新增退款回调，兼容旧签名\nD:\\work\\pay-web | 展示退款进度，失败可重试'}
          onChange={event => setProgramTargets(event.target.value)} />
        <div className="dt-gov-project-intake-foot">
          <span className="dt-gov-muted">每个仓库仍走独立的项目 DAG、PR 和发布门；串行模式由上一仓完成后自动拉起下一仓。</span>
          <Button variant="outline" size="sm" disabled={busy || !programTargets.trim()} onClick={() => void createProgram()}>建立多仓项目</Button>
        </div>
      </div>
      </details>
    </div>
    {current ? <div className="dt-gov-project-shell"><div className="dt-gov-project">
      <aside className="dt-gov-project-list">
        {data.projects.map(project => <button type="button" key={project.id} data-active={project.id === current.id}
          onClick={() => setSelected(project.id)}>
          <strong>{project.title}</strong>
          <span>{project.type} · {project.risk} · {projectState[project.status] ?? project.status}</span>
          {project.program && <span className="dt-gov-program-tag">多仓 · {project.program.title} · #{project.program.order}</span>}
        </button>)}
      </aside>
      <div className="dt-gov-project-detail">
        <header className="dt-gov-project-head">
          <div><h3>{current.title}</h3><p>{current.rationale}</p>
            {current.staffing && <p className="dt-gov-muted">
              {current.staffing.source === 'model' ? `模型选岗 · ${current.staffing.model ?? '已配置模型'}` : '规则兜底'}
              {current.staffing.rationale ? `：${current.staffing.rationale}` : ''}
            </p>}
            {current.intake?.source === 'github-issue' && <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => refreshIntake(current.id)}>复查 Issue 需求</Button>}
            {current.program && <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => startProgram(current.program!.id)}>推进多仓项目</Button>}</div>
          <span className="dt-gov-project-state" data-state={current.status}>{projectState[current.status] ?? current.status}</span>
        </header>
        <div className="dt-gov-kpis">
          <div className="dt-gov-kpi"><b>{current.type}</b><span>项目类型</span><em>风险 {current.risk}</em></div>
          <div className="dt-gov-kpi"><b>{current.dri}</b><span>DRI</span><em>技术交付负责人</em></div>
          <div className="dt-gov-kpi"><b>{current.team.length}</b><span>岗位</span><em>{current.team.filter(member => !member.missing).length} 已到位</em></div>
          <div className="dt-gov-kpi"><b>{current.workItems.filter(item => item.status === 'done').length}/{current.workItems.length}</b><span>任务</span><em>并行上限 {current.maxParallel ?? 3}</em></div>
          <div className="dt-gov-kpi"><b>{current.metrics ? `¥${current.metrics.cost.toFixed(2)}` : '—'}</b><span>项目成本</span>
            <em>{current.metrics ? `${current.metrics.tokens.toLocaleString()} tokens · ${current.metrics.durationMinutes} 分钟` : '暂无消耗'}</em></div>
        </div>
        {current.status === 'planned' && current.blockers.length === 0 && <div className="dt-gov-project-start-cue">
          <div><b>项目经理已编好队，尚未开工。</b>
            <span>按需求选了 {current.team.length} 个岗位 · {current.workItems.length} 个任务 · {current.gates.length} 道门禁；确认后才派工，高风险的安全门和单人发布签字已经写进门禁。</span></div>
          {current.repository
            ? <Button size="sm" disabled={busy} onClick={() => void start(current.id)}>确认开工</Button>
            : <span className="dt-gov-project-start-cue-blocked">还不能开工：没有执行仓库。先在“设置 → 执行”填 execution.repository，或重新立项时填仓库绝对路径。</span>}
        </div>}
        {current.blockers.length > 0 && <p className="dt-gov-fix">阻塞：{current.blockers.join('；')}。去“数字员工”页启用或补人后重新立项。</p>}
        {current.drift && <p className="dt-gov-fix">需求漂移（{current.drift.field === 'title' ? '标题' : '正文'}）：Issue 在立项后改过，先人工确认是否重排任务。<br />
          原：{current.drift.previous.slice(0, 120)}<br />新：{current.drift.current.slice(0, 120)}</p>}
        {current.integration?.error && <p className="dt-gov-fix">自动 push / PR 失败：{current.integration.error}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void retryIntegration(current.id)}>重试集成</Button></p>}
        <h4>项目经理选定的专家</h4>
        <p className="dt-gov-muted">岗位由项目经理按需求和风险决定；你不指定时不用挑人。你指定的人必上，项目经理只在剩下的岗位补人；只有被选中的岗位才会生成执行专家，未选岗位不会凑数。</p>
        <div className="dt-gov-project-team">{current.team.map(member => <span key={member.role}
          className="dt-gov-project-member" data-missing={member.missing} data-pinned={member.profileId && current.pinnedWakerIds?.includes(member.profileId) ? 'true' : undefined}>
          <b>{member.roleName}</b>
          <em>{member.profileId && current.pinnedWakerIds?.includes(member.profileId)
            ? `你指定上场 · ${member.profileName ?? member.role}`
            : member.profileName ? `项目经理已指派 · ${member.profileName}` : '项目经理未安排'}</em>
          {member.model && <small>{member.model.provider}/${member.model.model}${member.model.family ? ` · ${member.model.family}${member.model.variant ? `/${member.model.variant}` : ''}` : ''}{member.modelSource === 'explicit' ? ' · 显式' : member.modelSource === 'inherited' ? ' · 继承默认' : ' · 来源未记录'}</small>}</span>)}</div>
        <h4>质量/安全工具证据</h4>
        {current.qualityRun ? <div className="dt-gov-project-release">
          <div className="dt-gov-project-pr-head"><span data-state={current.qualityRun.status}>
            {current.qualityRun.status === 'passed' ? '检查通过' : '检查失败'}</span>
            <em>{new Date(current.qualityRun.at).toLocaleString()}</em></div>
          {current.qualityRun.checks.map((check, index) => <p key={`${check.command}-${index}`} data-state={check.ok ? 'passed' : 'failed'}>
            <b>{check.ok ? '✓' : '×'} {check.kind ?? 'check'} · {check.command}{check.mutationScore !== undefined ? ` · 变异 ${check.mutationScore}%` : ''}</b>
            <span>{check.output.slice(-600) || '无输出'}</span></p>)}
        </div> : <p className="dt-gov-muted">跑测试、lint、SAST 或依赖扫描，把工具输出绑到 QA/代码审查门；人仍然要在门禁上签字。</p>}
        <div className="dt-gov-project-release-form">
          <textarea className="dt-gov-textarea" rows={2} value={qualityCommands}
            placeholder="每行一条，推荐写成 kind: command。例：typecheck: pnpm typecheck / unit: pnpm test / sast: semgrep --config auto . / mutation: npx stryker run"
            onChange={event => setQualityCommands(event.target.value)} />
          <Button variant="outline" size="sm" disabled={busy} onClick={() => runQuality(current.id)}>运行质量检查</Button>
        </div>
        <h4>强验证与模型独立性</h4>
        {current.verification ? <div className="dt-gov-project-release">
          <p className="dt-gov-muted">
            策略：{current.verification.policy.enforced ? '已强制' : '仅记录'} ·
            模式 {current.verification.policy.mode === 'multi-model' ? '强制多模型' : current.verification.policy.mode === 'auto' ? '自动' : '单模型'} ·
            reviewer 通道 {reviewerChannel?.model ? `${reviewerChannel.model.provider}/${reviewerChannel.model.model}${reviewerChannel.model.family ? ` · ${reviewerChannel.model.family}${reviewerChannel.model.variant ? `/${reviewerChannel.model.variant}` : ''}` : ''}（${reviewerChannel.modelSource === 'explicit' ? '显式' : reviewerChannel.modelSource === 'inherited' ? '继承默认' : '来源未记录'}）` : '未配置'} ·
            最少不同 reviewer 模型 {current.verification.policy.minReviewerModels ?? 1} · 盲审 {current.verification.policy.reviewPasses} 遍 ·
            diff 上限 {current.verification.policy.maxReviewDiffLines ?? 400} 行 · 变异阈值 {current.verification.policy.mutationThreshold}% ·
            必需证据 {current.verification.policy.required.join(' / ')} ·
            上下文 {current.verification.policy.maxContextFiles ?? 6} 个文件 / {current.verification.policy.maxContextChars ?? 48000} 字符 ·
            团队规则 {current.verification.policy.rules?.length ?? 0} 条 · 已知非问题 {current.verification.policy.knownNonIssues?.length ?? 0} 条
          </p>
          <Button variant="outline" size="sm" disabled={busy} onClick={applyPolicy}>把上面的上下文 / 规则 / 预算应用到当前项目</Button>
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
              notes.push('高风险两遍盲审当前可由同一个 reviewer 模型完成；这是建议，不是强制，只有你显式设成 2 才要求第二个 reviewer 模型')
            }
            return notes.length ? <p className="dt-gov-fix">{notes.join('；')}</p> : null
          })()}
          {current.verification.metrics && <p className="dt-gov-muted">
            审查指标：完成 {current.verification.metrics.completedPasses} 遍 / 失败 {current.verification.metrics.failedPasses} 遍 ·
            阻塞发现 {current.verification.metrics.blockingFindings} 条（去重 {current.verification.metrics.uniqueBlockingFindings}）·
            已修复 {current.verification.metrics.resolvedBlockingFindings} 条 ·
            reviewer 模型 {current.verification.metrics.reviewerModels} 个 ·
            同家族 {current.verification.metrics.sameFamilyPasses} 遍 / 跨家族 {current.verification.metrics.crossFamilyPasses} 遍 ·
            ignored {current.verification.metrics.ignoredFindings} 条 · 低置信度 {current.verification.metrics.lowConfidenceFindings} 条 ·
            tokens {current.verification.metrics.reviewTokens.toLocaleString()} / {current.verification.metrics.reviewMinutes} 分钟 ·
            超预算 {current.verification.metrics.overBudgetPasses} 遍 · 未记录预算 {current.verification.metrics.budgetMissingPasses} 遍 ·
            disagreement {current.verification.metrics.disagreementRate === null ? '—' : `${current.verification.metrics.disagreementRate}%`} ·
            rescue {current.verification.metrics.rescueRate === null ? '—' : `${current.verification.metrics.rescueRate}%`}
          </p>}
          {current.verification.pendingReview && <p className="dt-gov-muted">
            待审包：{current.verification.pendingReview.diffLines} 行 / {current.verification.pendingReview.chunks} 块 /
            {current.verification.pendingReview.files.length} 个文件{current.verification.pendingReview.contextFiles ? ` / ${current.verification.pendingReview.contextFiles} 个上下文文件` : ''}{current.verification.pendingReview.truncated ? '（已截断，门禁会阻塞）' : ''}
          </p>}
          <div className="dt-gov-project-checks">{current.verification.checks.map(check =>
            <span key={`${check.kind}-${check.at}`} data-state={check.ok ? 'passed' : 'failed'}>
              {check.kind} · {check.ok ? '✓' : '×'}{check.mutationScore !== undefined ? ` · 变异 ${check.mutationScore}%` : ''}
            </span>)}</div>
          {current.verification.reviews.map(review => <p key={`review-${review.pass}`} data-state={review.status === 'passed' ? 'passed' : 'failed'}>
            <b>第 {review.pass} 遍 · {review.checklist} · {review.status === 'passed' ? '通过' : '未通过'} · {review.coverage === 'complete' ? '覆盖完整' : '覆盖不完整'}
              {review.model ? ` · ${review.model.provider}/${review.model.model}${review.model.family ? ` · ${review.model.family}${review.model.variant ? `/${review.model.variant}` : ''}` : ''}` : ' · 无模型指纹'}</b>
            <span>{review.summary}</span>
            {review.findings.map(finding =>
              <div key={finding.id} className="dt-gov-review-finding">
                <small>
                  [{finding.severity}]{finding.ignored ? '（非阻塞）' : ''} {finding.file}{finding.line ? `:${finding.line}` : ''} · {finding.issue}
                  {finding.confidence !== undefined ? ` · 置信度 ${finding.confidence}` : ''}
                  {finding.rule ? ` · 规则 ${finding.rule}` : ''}
                  {finding.resolved ? ' · 已修复' : ''}
                  {finding.ignoreReason ? ` · ${finding.ignoreReason}` : ''}
                  {finding.triageNote ? ` · 备注 ${finding.triageNote}` : ''}
                </small>
                {!finding.resolved && !finding.ignored && <span className="dt-gov-review-actions">
                  <Button variant="ghost" size="sm" disabled={busy}
                    onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'resolved')}>已修复</Button>
                  <Button variant="ghost" size="sm" disabled={busy}
                    onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'ignored')}>接受为非问题</Button>
                </span>}
                {(finding.resolved || finding.ignored) && <span className="dt-gov-review-actions">
                  <Button variant="ghost" size="sm" disabled={busy}
                    onClick={() => triageFinding(current.id, review.pass as 1 | 2, finding.id, 'open')}>重新打开</Button>
                </span>}
              </div>)}
            {current.pullRequest && <Button variant="outline" size="sm" disabled={busy}
              onClick={() => postReviewComments(current.id, review.pass as 1 | 2)}>发到 PR</Button>}
          </p>)}
          {current.verification.riskAcceptance && <p className="dt-gov-fix">
            风险接受 1/1：{current.verification.riskAcceptance.actor} · {current.verification.riskAcceptance.reason}
          </p>}
        </div> : <p className="dt-gov-muted">老项目没有验证状态；新建项目默认开启。模型只交 findings，门禁仍要工具证据 + 人签字。</p>}
        <div className="dt-gov-project-release-form">
          <textarea className="dt-gov-textarea" rows={3} value={reviewJson}
            placeholder='人工登记审查 JSON：{"pass":1,"checklist":"correctness","verdict":"passed","summary":"...","model":{"provider":"...","model":"..."},"findings":[]}'
            onChange={event => setReviewJson(event.target.value)} />
          <Button variant="outline" size="sm" disabled={busy || !reviewJson.trim()} onClick={() => recordReview(current.id)}>登记审查结果</Button>
        </div>
        {current.risk === 'high' && current.verification?.policy.allowRiskAcceptance
          && !current.verification.riskAcceptance
          && <div className="dt-gov-project-release-form">
            <Input value={riskReason} placeholder="高风险可记录一次风险接受：写原因 + 补偿措施（至少 10 字）"
              onChange={event => setRiskReason(event.target.value)} />
            <Button variant="ghost" size="sm" disabled={busy || riskReason.trim().length < 10} onClick={() => acceptRisk(current.id)}>记录风险接受</Button>
          </div>}
        <h4>评审门</h4>
        <div className="dt-gov-project-gates">{current.gates.map(gate => <div key={gate.id}
          className="dt-gov-project-gate" data-state={gate.status}>
          <b>{gate.label}</b><em>{gateState[gate.status] ?? gate.status}</em>
          {gate.blockers && gate.blockers.length > 0 && <small data-state="failed">未完成：{gate.blockers.join('；')}</small>}
          {(gate.requiredApprovals ?? 1) > 1 && <small>多签 {(gate.approvals ?? []).length}/{gate.requiredApprovals}：{(gate.approvals ?? []).map(item => item.actor).join('、') || '尚无签字'}</small>}
          {gate.evidence && <small>{gate.decision === 'failed' ? '不通过' : '通过'}：{gate.evidence}</small>}
          {(gate.status === 'awaiting-review' || gate.status === 'awaiting-owner') && <div className="dt-gov-gate-judge">
            <Input value={gateEvidence[gate.id] ?? ''} placeholder="证据或理由（拒绝必填；同意可留空）"
              onChange={event => setGateEvidence({ ...gateEvidence, [gate.id]: event.target.value })} />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => judgeGate(current.id, gate.id, 'approved')}>通过</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => judgeGate(current.id, gate.id, 'denied')}>不通过</Button>
          </div>}
        </div>)}</div>
        <h4>GitHub PR 检查</h4>
        {current.pullRequest ? <div className="dt-gov-project-pr">
          <div className="dt-gov-project-pr-head">
            <a href={current.pullRequest.url} target="_blank" rel="noreferrer">
              {current.pullRequest.repository}#{current.pullRequest.number}
            </a>
            <span data-state={current.pullRequest.checksStatus}>{checksState[current.pullRequest.checksStatus] ?? current.pullRequest.checksStatus}</span>
            <em>{current.pullRequest.state} · {current.pullRequest.headRefName ?? '—'} → {current.pullRequest.baseRefName ?? '—'}</em>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refreshPullRequest(current.id)}>重新校验</Button>
            <span className="dt-gov-muted">上次校验 {new Date(current.pullRequest.checkedAt).toLocaleString()}</span>
          </div>
          <div className="dt-gov-project-checks">{current.pullRequest.checks.map(check =>
            <span key={`${check.name}-${check.url ?? ''}`} data-state={check.status} title={check.detail}>{check.name} · {check.status}</span>)}
            {current.pullRequest.checks.length === 0 && <span data-state="pending">还没有 check 结果</span>}</div>
        </div> : <div className="dt-gov-project-pr-form">
          <Input value={prUrl} placeholder="https://github.com/owner/repo/pull/1" onChange={event => setPrUrl(event.target.value)} />
          <Button variant="outline" size="sm" disabled={busy || !prUrl.trim()} onClick={() => void attachPullRequest(current.id)}>校验 PR 检查</Button>
        </div>}
        <h4>发布执行</h4>
        {current.releaseRun ? <div className="dt-gov-project-release">
          <div className="dt-gov-project-pr-head">
            <span data-state={current.releaseRun.status}>{current.releaseRun.status === 'succeeded' ? '发布成功' : current.releaseRun.status === 'running' ? '发布中' : '发布失败'}</span>
            <em>{current.releaseRun.environment ?? 'production'} · {new Date(current.releaseRun.at).toLocaleString()}</em>
            {current.releaseRun.rolledBackAt && <em>已回滚 {new Date(current.releaseRun.rolledBackAt).toLocaleString()}</em>}
          </div>
          {current.releaseRun.commands.map(entry => <p key={entry.command} data-state={entry.ok ? 'passed' : 'failed'}>
            <b>{entry.ok ? '✓' : '×'} {entry.command}</b><span>{entry.output.slice(-600) || '无输出'}</span></p>)}
          {current.releaseRun.monitor.map(entry => <p key={`m-${entry.command}`} data-state={entry.ok ? 'passed' : 'failed'}>
            <b>监控 {entry.ok ? '✓' : '×'} {entry.command}</b><span>{entry.output.slice(-600) || '无输出'}</span></p>)}
          {current.releaseRun.error && <p className="dt-gov-fix">{current.releaseRun.error}</p>}
        </div> : <p className="dt-gov-muted">发布门通过后，在这里填发布命令；不填命令就按“人工确认已发布”记录。</p>}
        {current.status === 'awaiting-release' && <div className="dt-gov-project-release-form">
          <textarea className="dt-gov-textarea" rows={3} value={releaseCommands}
            placeholder="每行一条发布命令，例如 npm run deploy；留空表示人工确认已发布"
            onChange={event => setReleaseCommands(event.target.value)} />
          <Input value={releaseEnvironment} placeholder="环境，例如 production / staging" onChange={event => setReleaseEnvironment(event.target.value)} />
          <textarea className="dt-gov-textarea" rows={2} value={releaseRollback}
            placeholder="每行一条回滚命令，发布失败时使用" onChange={event => setReleaseRollback(event.target.value)} />
          <textarea className="dt-gov-textarea" rows={2} value={releaseMonitor}
            placeholder="每行一条发布后监控命令，例如冒烟测试 / 健康检查" onChange={event => setReleaseMonitor(event.target.value)} />
          <Input value={releaseEvidence} placeholder="发布说明 / 审批依据（必填）" onChange={event => setReleaseEvidence(event.target.value)} />
          <Button variant="outline" size="sm" disabled={busy} onClick={() => runRelease(current.id)}>执行发布</Button>
        </div>}
        {current.releaseRun?.status === 'failed' && (current.releasePlan?.rollback?.length ?? 0) > 0 && <div className="dt-gov-project-release-form">
          <Input value={releaseEvidence} placeholder="回滚原因（必填）" onChange={event => setReleaseEvidence(event.target.value)} />
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => rollbackRelease(current.id)}>执行回滚</Button>
        </div>}
        <h4>任务 DAG</h4>
        <table className="dt-table dt-gov-project-items">
          <thead><tr><th>#</th><th>任务</th><th>岗位 / 负责人</th><th>流程节点 / skill</th><th>前置</th><th>状态</th><th /></tr></thead>
          <tbody>{current.workItems.map((item, index) => <tr key={item.id}>
            <td>{index + 1}</td>
            <td><strong>{item.title}</strong><br /><span className="dt-gov-muted">{item.objective}</span></td>
            <td>{item.roleName}<br /><span className="dt-gov-muted">{item.owner?.profileName ?? '空缺'}</span></td>
            <td><span className="dt-gov-muted">{item.flowNode ?? '—'}</span><br /><span className="dt-gov-muted">{item.flowSkill ?? (item.flowNode === 'release' ? '人签字' : '—')}</span></td>
            <td>{item.dependsOn.length ? item.dependsOn.join(', ') : '—'}</td>
            <td><span className="dt-gov-project-item-state" data-state={item.status}>{itemState[item.status] ?? item.status}</span></td>
            <td className="dt-gov-row-actions">{item.status === 'blocked' && <Button size="sm" variant="outline"
              disabled={busy} onClick={() => void reopen(current.id, item.id)}>重开</Button>}
              {item.ticketId && <Button size="sm" variant="ghost"
              onClick={() => navigate({ page: 'execution', id: item.ticketId! })}>工单</Button>}</td>
          </tr>)}</tbody>
        </table>
        <div className="dt-gov-project-actions">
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
        <h4>项目事件</h4>
        <div className="dt-gov-project-events">{[...current.events].slice(-10).reverse().map((event, index) =>
          <p key={`${event.at}-${index}`}><time>{new Date(event.at).toLocaleString()}</time>
            <b>{event.actor}</b> {event.action} · {event.detail}</p>)}
          {current.events.length === 0 && <p className="dt-gov-muted">还没有事件</p>}</div>
        <p className="dt-hint">普通项目由内部代码审查、QA 和发布门过，不逐个 PR 找人批；只有高风险发布需要你确认一次。代码作者不能自审。</p>
      </div>
    </div></div> : <p className="dt-hint">还没有项目。先提一个需求，系统会给出建议团队和任务 DAG。</p>}
  </Section>
}

function Status({ value }: { value: 'ok' | 'warn' | 'error' }) {
  return <span className="dt-gov-status" data-state={value}>{value === 'ok' ? '✓' : value === 'warn' ? '!' : '×'}</span>
}

function Doctor({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  return <Section title={t('governance.doctor')} count={`${data.doctor.checks.filter(check => check.status === 'ok').length}/${data.doctor.checks.length}`}
    hint={t('governance.sub')} icon="shield">
    <div className="dt-gov-doctor" data-state={data.doctor.overall}>
      {data.doctor.checks.map(check => <article className="dt-gov-check" key={check.id} data-state={check.status}>
        <header><Status value={check.status} /><strong>{check.title}</strong><span className="dt-gov-area">{check.area}</span></header>
        <p>{check.detail}</p>
        {check.fix && check.status !== 'ok' && <p className="dt-gov-fix">{t('governance.fix')}: {check.fix}</p>}
      </article>)}
    </div>
  </Section>
}

function Models({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  const fallback = data.models.default
  return <Section title={t('governance.models')} icon="settings">
    <table className="dt-table">
      <tbody>
        <tr><th>{t('governance.defaultModel')}</th><td>{fallback.provider} / {fallback.model}</td></tr>
        <tr><th>{t('governance.routable')}</th><td>{data.models.routableProviders.join(', ') || '—'}</td></tr>
        <tr><th>熔断器</th><td>{data.circuits.length === 0 ? '无失败记录' : data.circuits.map(item =>
          `${item.provider}: ${item.failures} 次${item.open ? '（熔断中）' : ''}`).join('；')}</td></tr>
        {data.models.failures.map(failure => <tr key={failure.id}><th>{failure.name}</th><td>{failure.message}</td></tr>)}
      </tbody>
    </table>
  </Section>
}

function Budget({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  const usage = data.usage.month
  const cost = (usage.inputTokens * data.usage.inputPrice + usage.outputTokens * data.usage.outputPrice) / 1_000_000
  return <Section title={t('governance.budget')} icon="clock">
    <div className="dt-gov-kpis">
      <div className="dt-gov-kpi"><b>{count(usage.totalTokens)}</b><span>{t('governance.monthTokens')}</span>
        <em>{percent(usage.totalTokens, data.usage.monthLimit)} / {count(data.usage.monthLimit)}</em></div>
      <div className="dt-gov-kpi"><b>{cny(cost)}</b><span>{t('governance.cost')}</span>
        <em>{t('governance.ticketLimit')} {count(data.usage.ticketLimit)}</em></div>
      <div className="dt-gov-kpi"><b>{count(usage.inputTokens)}</b><span>{t('governance.inputTokens')}</span><em>{cny(data.usage.inputPrice)} / M</em></div>
      <div className="dt-gov-kpi"><b>{count(usage.outputTokens)}</b><span>{t('governance.outputTokens')}</span><em>{cny(data.usage.outputPrice)} / M</em></div>
    </div>
    <p className="dt-hint">{t('governance.tokensEstimate')}</p>
  </Section>
}

function Config({ data, restore }: { data: GovernanceView; restore: (revision: number) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Section title={t('governance.config')} count={`r${data.config.revision}`} icon="history">
    {data.config.snapshots.length === 0 ? <p className="dt-hint">{t('governance.noData')}</p> : <table className="dt-table">
      <thead><tr><th>{t('governance.snapshot')}</th><th>{t('governance.action')}</th><th>{t('governance.at')}</th><th /></tr></thead>
      <tbody>{data.config.snapshots.map(snapshot => <tr key={snapshot.revision}>
        <td><strong>r{snapshot.revision}</strong>{snapshot.revision === data.config.revision && <span className="dt-gov-tag">{t('governance.current')}</span>}</td>
        <td>{snapshot.action}<br /><span className="dt-gov-muted">{snapshot.actor}</span></td>
        <td>{at(snapshot.at)}</td>
        <td><ConfirmButton label={t('governance.restore')} title={t('governance.restore')}
          message={`${t('governance.restore')} r${snapshot.revision}?`} onConfirm={() => restore(snapshot.revision)} /></td>
      </tr>)}</tbody>
    </table>}
  </Section>
}

function Registry({ data, retire, sweep }: { data: GovernanceView; retire: (id: string) => Promise<unknown>; sweep: () => Promise<unknown> }) {
  const active = data.agents.filter(agent => agent.status === 'active').length
  const orphan = data.agents.filter(agent => agent.status === 'orphaned').length
  return <Section title="Agent 注册表" count={`${data.agents.length} · 活跃 ${active}`} icon="user">
    {data.agents.length === 0 ? <p className="dt-hint">还没有已登记的 worker；下一条工单创建时会自动登记。</p> : <table className="dt-table">
      <thead><tr><th>Agent</th><th>状态</th><th>Owner</th><th>版本</th><th>模型</th><th>工具/数据范围</th><th>最后心跳</th><th /></tr></thead>
      <tbody>{data.agents.map(agent => <tr key={agent.id}>
        <td><strong>{agent.name}</strong><br /><span className="dt-gov-muted">{agent.ticket.slice(0, 12)}</span></td>
        <td><span className="dt-gov-agent-state" data-state={agent.status}>{agent.status}</span></td>
        <td>{agent.owner}</td><td>{agent.version}</td><td>{agent.model}</td>
        <td>{agent.tools.length ? agent.tools.join(', ') : '角色默认'}<br /><span className="dt-gov-muted">{agent.dataScopes.join(', ') || '—'}</span></td>
        <td>{at(agent.lastSeen)}</td>
        <td>{agent.status === 'active' && <Button size="sm" variant="ghost" onClick={() => void retire(agent.id)}>退役</Button>}</td>
      </tr>)}</tbody>
    </table>}
    <div className="dt-gov-totals">孤儿 {orphan} 个；孤儿只标记，不自动回收，也不允许其继续执行。
      <Button size="sm" variant="ghost" onClick={() => void sweep()}>扫描孤儿</Button></div>
  </Section>
}

function Policies({ data, save }: { data: GovernanceView; save: (rules: GovernanceView['policy']['rules']) => Promise<unknown> }) {
  const [text, setText] = useState(() => JSON.stringify(data.policy.rules, null, 2))
  const [error, setError] = useState('')
  const apply = async () => {
    try { setError(''); await save(JSON.parse(text) as GovernanceView['policy']['rules']) }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  return <Section title="Policy-as-code" count={data.policy.version} icon="shield">
    <div className="dt-gov-kpis">
      <div className="dt-gov-kpi"><b>{data.policy.rules.length}</b><span>规则</span><em>首个命中生效</em></div>
      <div className="dt-gov-kpi"><b>{data.policy.rules.filter(rule => rule.effect === 'deny').length}</b><span>Deny</span><em>直接拒绝</em></div>
      <div className="dt-gov-kpi"><b>{data.policy.rules.filter(rule => rule.effect === 'approval').length}</b><span>Approval</span><em>人审一次</em></div>
      <div className="dt-gov-kpi"><b>{data.policy.updatedAt ? at(data.policy.updatedAt) : '默认'}</b><span>更新时间</span><em>{data.policy.actor}</em></div>
    </div>
    <p className="dt-hint">规则在任何 worker 工具调用前执行：工具名、路径、域名、参数正则。保存后版本哈希会变化，旧审批不会套用到新策略。</p>
    <textarea className="dt-gov-textarea dt-gov-policy" value={text} rows={14} spellCheck={false}
      onChange={event => setText(event.target.value)} />
    {error && <p className="dt-gov-fix">{error}</p>}
    <Button variant="outline" size="sm" onClick={() => void apply()}>保存策略</Button>
  </Section>
}

function Brake({ data, set }: { data: GovernanceView; set: (active: boolean, reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('')
  return <Section title="全局刹车" count={data.killSwitch.active ? '已启用' : '正常'} icon="shield">
    <div className="dt-gov-totals" data-state={data.killSwitch.active ? 'error' : 'ok'}>
      {data.killSwitch.active ? `已停止：${data.killSwitch.reason || '操作者停止'}（${data.killSwitch.actor} · ${at(data.killSwitch.at)}）`
        : '未启用。启用后新工单不派发，所有 worker 工具调用被拒绝。'}
    </div>
    {data.killSwitch.active
      ? <Button variant="outline" size="sm" onClick={() => void set(false, '')}>解除刹车</Button>
      : <div className="dt-gov-knowledge-form"><Input value={reason} placeholder="刹车原因（可选）" onChange={event => setReason(event.target.value)} />
        <Button variant="outline" size="sm" onClick={() => void set(true, reason)}>启用刹车</Button></div>}
  </Section>
}

function Traces({ data }: { data: GovernanceView }) {
  return <Section title="OpenTelemetry 追踪" count={data.traces.length} icon="lanes">
    <p className="dt-hint">每个工单一个 traceId；关键动作是 span，导出为 OTLP/JSON，可直接接 collector。</p>
    {data.traces.length === 0 ? <p className="dt-hint">还没有 trace。</p> : <table className="dt-table">
      <thead><tr><th>Trace</th><th>工单</th><th>Spans</th><th>最后活动</th><th>状态</th></tr></thead>
      <tbody>{data.traces.map(trace => <tr key={trace.traceId}>
        <td><code className="dt-gov-muted">{trace.traceId.slice(0, 12)}</code></td>
        <td>{trace.ticket.slice(0, 12)}</td><td>{trace.spans}</td><td>{at(trace.lastAt)}</td>
        <td><span className="dt-gov-agent-state" data-state={trace.status === 'error' ? 'orphaned' : 'active'}>{trace.status}</span></td>
      </tr>)}</tbody>
    </table>}
  </Section>
}

function Scores({ data }: { data: GovernanceView }) {
  const { t } = usePanel()
  return <Section title={t('governance.scores')} count={data.scores.rows.length} icon="user">
    {data.scores.rows.length === 0 ? <p className="dt-hint">{t('governance.noData')}</p> : <table className="dt-table">
      <thead><tr><th>{t('governance.role')}</th><th>{t('governance.assigned')}</th><th>{t('governance.completed')}</th>
        <th>失败</th><th>丢弃</th><th>停止</th><th>返工</th><th>一次通过</th><th>审查通过</th>
        <th>{t('governance.tokens')}</th><th>{t('governance.cost')}</th><th>成功率</th><th>单次成本</th><th>{t('governance.avgMinutes')}</th></tr></thead>
      <tbody>{data.scores.rows.map(row => <tr key={`${row.kind}:${row.id}`}>
        <td><strong>{row.name}</strong><br /><span className="dt-gov-muted">{row.role}</span></td>
        <td>{row.assigned}</td><td>{row.completed}</td><td>{row.failed}</td><td>{row.dropped}</td><td>{row.stopped}</td>
        <td>{row.rework} <span className="dt-gov-muted">({row.reworkRate}%)</span></td><td>{row.firstPass}</td>
        <td>{row.reviewPass} <span className="dt-gov-muted">({row.reviewPassRate}%)</span></td>
        <td>{count(row.tokens)}</td><td>{cny(row.cost)}</td><td>{row.successRate}%</td><td>{row.costPerSuccess === null ? '—' : cny(row.costPerSuccess)}</td>
        <td>{minutes(row.averageMinutes)}</td>
      </tr>)}</tbody>
    </table>}
    <div className="dt-gov-totals">{t('governance.assigned')} {data.scores.totals.assigned} · {t('governance.completed')} {data.scores.totals.completed} ·
      {' '}失败 {data.scores.totals.failed} · 丢弃 {data.scores.totals.dropped} · 停止 {data.scores.totals.stopped} ·
      {' '}返工 {data.scores.totals.rework} · 成功率 {data.scores.totals.successRate}% ·
      {' '}{t('governance.tokens')} {count(data.scores.totals.tokens)} · {t('governance.cost')} {cny(data.scores.totals.cost)} ·
      {' '}单次成功成本 {data.scores.totals.costPerSuccess === null ? '—' : cny(data.scores.totals.costPerSuccess)}</div>
  </Section>
}

function Attempts({ data, open, check, merge, revert, evalFrom }: { data: GovernanceView; open: (id: string) => void;
  check: (id: string) => Promise<unknown>; merge: (id: string) => Promise<unknown>; revert: (id: string) => Promise<unknown>;
  evalFrom: (id: string) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Section title={t('governance.attempts')} count={data.attempts.length} icon="review">
    {data.attempts.length === 0 ? <p className="dt-hint">{t('governance.noAttempt')}</p> : data.attempts.map(ticket =>
      <div className="dt-gov-attempt" key={ticket.ticketId}>
        <header>
          <button type="button" className="dt-gov-ticket-link" onClick={() => open(ticket.ticketId)}>{ticket.title}</button>
          <span className="dt-gov-muted">{ticket.ticketId.slice(0, 12)} · {count(ticket.tokens)} tokens</span>
          <span className="dt-gov-merge" data-allowed={ticket.merge.allowed || undefined}>
            {t('governance.mergeGate')}: {ticket.merge.allowed ? t('governance.mergeAllowed') : t('governance.mergeBlocked')}
          </span>
        </header>
        <p className="dt-gov-muted">{t('governance.mergeReason')}: {ticket.merge.reason}
          {ticket.merge.directory && <> · {t('governance.worktreePath')}: <code>{ticket.merge.directory}</code></>}
          {ticket.merge.branch && <> · {t('governance.worktreeBranch')}: <code>{ticket.merge.branch}</code></>}
        </p>
        <div className="dt-gov-checks">{ticket.merge.checks.map(item => <span key={item.key} className="dt-gov-check-pill"
          data-state={item.ok ? 'ok' : 'bad'} title={item.detail}>{item.ok ? '✓' : '×'} {item.label}</span>)}</div>
        <div className="dt-gov-row-actions">
          <Button size="sm" variant="outline" onClick={() => void check(ticket.ticketId)}>重新检查门禁</Button>
          <ConfirmButton label={ticket.merge.merged ? '再次合并' : '合并到仓库'} title="合并工单"
            message={`将 ${ticket.ticketId.slice(0, 12)} 合并到当前仓库分支？`} onConfirm={() => merge(ticket.ticketId)} />
          {ticket.merge.merged && <ConfirmButton label="回滚这次合并" title="回滚合并"
            message={`回滚 ${ticket.merge.mergeCommit?.slice(0, 12) ?? ''}？`} onConfirm={() => revert(ticket.ticketId)} />}
          <Button size="sm" variant="ghost" onClick={() => void evalFrom(ticket.ticketId)}>加入评测集</Button>
        </div>
        <table className="dt-table">
          <thead><tr><th>#</th><th>{t('governance.state')}</th><th>{t('governance.duration')}</th><th>Tokens</th><th>{t('governance.report')}</th>
            <th>{t('governance.diff')}</th></tr></thead>
          <tbody>{ticket.attempts.map(attempt => <tr key={attempt.id}>
            <td>#{attempt.index}</td><td>{attempt.state}</td>
            <td>{attempt.durationMs === null ? '—' : `${Math.round(attempt.durationMs / 60_000)}m`}</td>
            <td>{count(attempt.tokens)}<br /><span className="dt-gov-muted">{cny(attempt.cost)}</span></td>
            <td>{attempt.report ? <>{attempt.report.state}<br /><span className="dt-gov-muted">{attempt.report.summary.slice(0, 140)}</span></> : '—'}</td>
            <td>{attempt.diff ? <>
              <strong>{attempt.diff.files} files</strong>{attempt.diff.truncated ? ' (truncated)' : ''}
              <br /><span className="dt-gov-muted">{attempt.diff.base?.slice(0, 8) ?? '?'}..{attempt.diff.head?.slice(0, 8) ?? '?'}</span>
              <div className="dt-gov-muted">{attempt.diff.paths.slice(0, 6).join(', ')}</div>
              <details><summary>patch</summary><pre className="dt-gov-patch">{attempt.diff.patch.slice(0, 2000)}</pre></details>
              {attempt.dirtyAtStart && <div className="dt-gov-muted">起点有未提交改动；未跟踪 {attempt.untracked?.length ?? 0}</div>}
            </> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>)}
  </Section>
}

function Evals({ data, run, remove, promote }: { data: GovernanceView; run: (id: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>; promote: (id: string) => Promise<unknown> }) {
  const { t } = usePanel()
  return <Section title="Agent 评测集" count={data.evals.length} icon="hash">
    {data.evals.length === 0 ? <p className="dt-hint">用任意已结束工单的“加入评测集”建立回归样本。</p> : <table className="dt-table">
      <thead><tr><th>案例</th><th>最近结果</th><th>Judge</th><th>灰度/晋升</th><th>基线</th><th>运行</th><th /></tr></thead>
      <tbody>{data.evals.map(item => <tr key={item.id}>
        <td><strong>{item.title}</strong>{item.adversarial && <span className="dt-gov-tag">对抗</span>}<br />
          <span className="dt-gov-muted">{item.tags.join(', ')}</span></td>
        <td>{item.last ? `${item.last.success ? '通过' : '失败'} · ${item.last.report ?? '—'} · ${count(item.last.tokens)} tokens · ${item.last.attempts}次`
          : item.runTicket ? `运行中 ${item.runTicket.slice(0, 12)}` : '未运行'}</td>
        <td>{item.last?.judge ? <><strong>{item.last.judge.score}</strong> / {item.last.judge.threshold}
          <div className="dt-gov-muted">{item.last.judge.passed ? '通过' : '未通过'}</div></> : '—'}
          {item.last?.judge?.checks.some(check => !check.ok) && <div className="dt-gov-muted">
            {item.last.judge.checks.filter(check => !check.ok).map(check => check.label).join('；')}</div>}</td>
        <td>{item.canary ?? 100}%{item.promotion && <div className="dt-gov-muted">
          {item.promotion.passed ? '已晋升' : '未晋升'}：{item.promotion.reason}</div>}</td>
        <td>{item.baseline ? `${item.baseline.success ? '通过' : '失败'} · ${count(item.baseline.tokens)} tokens` : '—'}
          {item.regression && <div className="dt-gov-muted">回归：失败或 token 超基线 30%</div>}</td>
        <td>{item.runs.length}</td>
        <td className="dt-gov-row-actions"><Button size="sm" variant="outline" disabled={!!item.runTicket}
          onClick={() => void run(item.id)}>运行</Button>
          <Button size="sm" variant="ghost" disabled={!item.last?.judge} onClick={() => void promote(item.id)}>晋升门禁</Button>
          <Button size="sm" variant="ghost" onClick={() => void remove(item.id)}>{t('governance.delete')}</Button></td>
      </tr>)}</tbody>
    </table>}
  </Section>
}

function Approvals({ data, decide }: { data: GovernanceView; decide: (id: string, state: 'approved' | 'denied') => Promise<unknown> }) {
  const { t } = usePanel()
  const pending = data.approvals.filter(item => item.state === 'pending')
  return <Section title={t('governance.approvals')} count={pending.length} icon="shield">
    {pending.length === 0 ? <p className="dt-hint">{t('governance.emptyApprovals')}</p> : <table className="dt-table">
      <thead><tr><th>{t('governance.command')}</th><th>{t('governance.category')}</th><th>{t('governance.ticket')}</th><th>{t('governance.at')}</th><th /></tr></thead>
      <tbody>{pending.map(item => <tr key={item.id}>
        <td><code className="dt-gov-command">{item.command}</code>
          {item.detail && <div className="dt-gov-muted">{item.detail}</div>}
          {item.evidence && <div className="dt-gov-muted">证据：{item.evidence}</div>}</td>
        <td>{item.category}<br /><span className="dt-gov-muted">签署 {item.approvals?.length ?? 0}/{item.requiredApprovals ?? 1}
          {item.expiresAt ? ` · 到期 ${at(item.expiresAt)}` : ''}</span></td>
        <td>{item.ticket.slice(0, 12)}</td><td>{at(item.at)}</td>
        <td className="dt-gov-row-actions"><Button size="sm" variant="outline" onClick={() => void decide(item.id, 'approved')}>{t('governance.approve')}</Button>
          <Button size="sm" variant="ghost" onClick={() => void decide(item.id, 'denied')}>{t('governance.deny')}</Button></td>
      </tr>)}</tbody>
    </table>}
  </Section>
}

function Audit({ data, reseal }: { data: GovernanceView; reseal: () => Promise<unknown> }) {
  const { t } = usePanel()
  return <Section title={t('governance.audit')} count={data.audit.length} icon="list">
    <div className="dt-gov-totals">操作者：{data.actor} · 哈希链：{data.auditIntegrity.ok ? `完整 ${data.auditIntegrity.checked} 条`
      : `断裂于 #${data.auditIntegrity.brokenAt ?? '?'}（${data.auditIntegrity.reason ?? '未知'}）`}
      {!data.auditIntegrity.ok && <Button size="sm" variant="outline" onClick={() => void reseal()}>重新封存</Button>}</div>
    {data.audit.length === 0 ? <p className="dt-hint">{t('governance.noData')}</p> : <table className="dt-table">
      <thead><tr><th>#</th><th>{t('governance.at')}</th><th>{t('governance.category')}</th><th>{t('governance.action')}</th><th>{t('governance.detail')}</th><th>Hash</th></tr></thead>
      <tbody>{data.audit.slice().reverse().map(event => <tr key={event.seq}>
        <td>{event.seq}</td><td>{at(event.at)}</td><td>{event.kind}</td><td>{event.action}<br /><span className="dt-gov-muted">{event.actor}</span></td>
        <td>{event.detail}{event.ticket && <div className="dt-gov-muted">{event.ticket.slice(0, 12)}</div>}</td>
        <td><code className="dt-gov-muted">{event.hash?.slice(0, 10) ?? 'legacy'}</code></td>
      </tr>)}</tbody>
    </table>}
  </Section>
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
    <Section title={t('governance.capabilities')} count={data.capabilities.skills.length + data.capabilities.tools.length} icon="hash">
      <div className="dt-gov-cap-grid">
        <div><h3>{t('governance.skills')}</h3><table className="dt-table"><tbody>
          {data.capabilities.skills.map(skill => <tr key={skill.name}><th><code>{skill.name}</code></th><td>{skill.owners.join(', ')}</td></tr>)}
        </tbody></table></div>
        <div><h3>{t('governance.tools')}</h3><table className="dt-table"><tbody>
          {data.capabilities.tools.map(tool => <tr key={tool.name}><th><code>{tool.name}</code></th>
            <td>{tool.owners.length ? tool.owners.join(', ') : <span className="dt-gov-muted">—</span>}</td></tr>)}
        </tbody></table></div>
      </div>
      <h3>{t('governance.memory')}</h3>
      {data.capabilities.memory.length === 0 ? <p className="dt-hint">{t('governance.noData')}</p> : <table className="dt-table">
        <tbody>{data.capabilities.memory.map(item => <tr key={item.id}><th>{item.name}<br /><span className="dt-gov-muted">{item.role}</span></th>
          <td>{item.memory}</td></tr>)}</tbody>
      </table>}
    </Section>
    <Section title={t('governance.knowledge')} count={data.capabilities.knowledge.length} icon="inbox">
      {data.capabilities.knowledge.length === 0 ? <p className="dt-hint">{t('governance.emptyKnowledge')}</p> : <table className="dt-table">
        <thead><tr><th>{t('governance.knowledgeTitle')}</th><th>{t('governance.detail')}</th><th /></tr></thead>
        <tbody>{data.capabilities.knowledge.map(item => <tr key={item.id}><td><strong>{item.title}</strong><br />
          <span className="dt-gov-muted">{item.tags.join(', ')} · {item.status === 'candidate' ? '候选' : '已确认'} · 引用 {item.uses ?? 0}</span></td>
          <td>{item.body}</td>
          <td className="dt-gov-row-actions">{item.status === 'candidate' && <Button size="sm" variant="outline"
            onClick={() => void confirm(item.id)}>确认入库</Button>}
          <Button size="sm" variant="ghost" icon={<Icon name="trash" size={14} />} onClick={() => void remove(item.id)}>{t('governance.delete')}</Button></td>
        </tr>)}</tbody>
      </table>}
      <div className="dt-gov-knowledge-form">
        <Input value={title} placeholder={t('governance.knowledgeTitle')} onChange={event => setTitle(event.target.value)} />
        <Input value={tags} placeholder={t('governance.knowledgeTags')} onChange={event => setTags(event.target.value)} />
        <textarea className="dt-gov-textarea" value={body} placeholder={t('governance.knowledgeBody')} rows={3}
          onChange={event => setBody(event.target.value)} />
        <Button variant="outline" size="sm" disabled={busy || !title.trim() || !body.trim()} onClick={() => void add()}>{t('governance.add')}</Button>
      </div>
    </Section>
  </>
}

function Flows({ data, open }: { data: GovernanceView; open: (id: string) => void }) {
  const { t } = usePanel()
  return <Section title={t('governance.flows')} count={data.flows.length} icon="lanes">
    <p className="dt-hint">接单、点将、执行、审查、质量、收尾各有一个主流程 skill；bug 修复再挂 flow-debug，威胁建模与安全审查再挂 flow-security；发布由人签字并执行真实命令，不挂 skill。</p>
    {data.flows.length === 0 ? <p className="dt-hint">{t('governance.noData')}</p> : data.flows.map(flow =>
      <div className="dt-gov-flow" key={flow.ticketId}>
        <header><button type="button" className="dt-gov-ticket-link" onClick={() => open(flow.ticketId)}>{flow.title}</button>
          <span className="dt-gov-muted">{flow.state}</span>
          {flow.execution && <span className="dt-gov-muted">当前节点 {flow.execution.node} · {flow.execution.skills.join(', ') || '人签字'}</span>}</header>
        <div className="dt-gov-flow-track">{flow.nodes.map((node, index) => {
          const nodeSkills = node.skills ?? (node.skill ? [node.skill] : [])
          return <Fragment key={node.key}>
            {index > 0 && <span className="dt-gov-flow-arrow">→</span>}
            <span className="dt-gov-node" data-state={node.status} data-skill-state={node.skillState}
              title={[node.at ? at(node.at) : '', nodeSkills.length ? `${nodeSkills.join(' + ')} · ${node.skillState}` : ''].filter(Boolean).join(' · ') || undefined}>{node.label}
              {nodeSkills.length > 0 && <small className="dt-gov-muted"> · {nodeSkills.join(' + ')}</small>}</span>
          </Fragment>
        })}</div>
      </div>)}
  </Section>
}

export function GovernancePage() {
  const { t, call, navigate, notify } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET governance'), [])
  const [busy, setBusy] = useState(false)
  const [actor, setActor] = useState(() => { try { return localStorage.getItem('dsh-orchestrator-actor') || 'Admin' } catch { return 'Admin' } })
  const act = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await work(); await reload() }
    catch (failure) { notify(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  const restore = (revision: number) => act(() => call('POST governance/config/restore', { body: { revision } }))
  const decide = (id: string, state: 'approved' | 'denied') => act(() => call('POST governance/approvals/:id', { id, body: { state } }))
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
  return <div className="dt-governance">
    <div className="dt-board-head">
      <div className="dt-board-lead"><h1 className="dt-board-title">{t('governance.title')}</h1>
        <p className="dt-board-sub">{t('governance.sub')}</p></div>
      <div className="dt-board-head-side">
        <span className="dt-gov-muted">操作者</span>
        <Input value={actor} onChange={event => changeActor(event.target.value)} aria-label="操作者" />
        <span className="dt-gov-muted">{t('governance.at')} {at(data?.at)}</span>
        <Button variant="ghost" size="sm" icon={<Icon name="refresh" />} disabled={busy} onClick={() => void act(async () => undefined)}>
          {t('governance.refresh')}</Button></div>
    </div>
    <LoadState error={error} loading={!data} />
    {data && <>
      <Projects data={data} reload={reload} />
      <Doctor data={data} />
      <div className="dt-gov-two"><Models data={data} /><Budget data={data} /></div>
      <div className="dt-gov-two"><Config data={data} restore={restore} /><Approvals data={data} decide={decide} /></div>
      <Registry data={data} retire={retireAgent} sweep={sweepAgents} />
      <Policies data={data} save={savePolicy} />
      <div className="dt-gov-two"><Brake data={data} set={setBrake} /><Traces data={data} /></div>
      <Scores data={data} />
      <Attempts data={data} open={open} check={check} merge={merge} revert={revert} evalFrom={evalFrom} />
      <Evals data={data} run={runEval} remove={removeEval} promote={promoteEval} />
      <Capabilities data={data} remove={remove} confirm={confirm} reload={reload} />
      <Flows data={data} open={open} />
      <Audit data={data} reseal={reseal} />
    </>}
  </div>
}