/** Execution status view (global task board and pause control) and Execution settings group (Executor capacity and workspace environment). */
import { useRef, useState, type ReactNode } from 'react'
import type { TicketFilter } from '../app/api.ts'
import { LIMITS } from '../limits.ts'
import { usePoll, type SettingsView, type SourceView, type StateView, type TicketRow } from './api.ts'
import { Button, DisclosureRow, Icon, InfoTip, Input, Pill, SegmentedControl } from './controls.tsx'
import { SaveBar } from './draft.tsx'
import { ticketMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { EXECUTION_VIEWS, settingsRoute, type ExecutionView } from './route.ts'
import { ConfigHistory, Field, Fields, ModelField, numberOf, useBlockDraft, useSettings } from './settings-kit.tsx'
import { actorName, localized, valueLabel, when } from './text.ts'
import { ConfirmButton, Hint, LabelValue, LoadState, Section, StageMark, When } from './widgets.tsx'
import { WorkforcePage } from './workforce.tsx'

type BoardFilter = 'all' | 'working' | 'person' | 'idle' | 'ended'
type BoardMode = 'list' | 'lanes'
const BOARD_FILTERS: readonly BoardFilter[] = ['all', 'working', 'person', 'idle', 'ended']
const boardFilter = (filter: TicketFilter | undefined): BoardFilter => filter === 'open' ? 'all' : filter ?? 'all'
const laneOf = (ticket: TicketRow): 'idle' | 'working' | 'person' | 'ended' => ticket.state === 'ended' ? 'ended'
  : ticket.stage === 'person' ? 'person' : ticket.stage === 'working' && ticket.action !== 'queued' ? 'working' : 'idle'

function TicketStatus({ ticket }: { ticket: TicketRow }) {
  const { t } = usePanel()
  const mark = ticketMark(t, ticket)
  return <StageMark state={mark.dot} icon={mark.icon} label={mark.label} />
}

function BoardKpi({ value, label, note, active, onClick }: {
  value: number; label: string; note: string; active: boolean; onClick: () => void
}) {
  return <button type="button" className="dt-board-kpi" data-active={active || undefined} onClick={onClick}>
    <span className="dt-board-kpi-value">{value}</span>
    <span className="dt-board-kpi-label">{label}</span>
    <span className="dt-board-kpi-note">{note}</span>
  </button>
}

function BoardLane({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <section className="dt-board-lane">
    <header className="dt-board-lane-head"><span>{title}</span><span className="dt-board-lane-count">{count}</span></header>
    <div className="dt-board-lane-body">{children}</div>
  </section>
}

function ExecutionNav({ view, onChange }: { view: ExecutionView; onChange: (view: ExecutionView) => void }) {
  const { t } = usePanel()
  return <nav className="dt-execution-nav" aria-label={t('executionNavLabel')}>
    <SegmentedControl options={EXECUTION_VIEWS.map(value => ({ value, label: t(`executionNav.${value}`), title: t(`executionNav.${value}`) }))}
      value={view} label={t('executionNavLabel')} onChange={onChange} />
  </nav>
}

export function ExecutionStatus({ view, filter, state, reload }: {
  view: ExecutionView; filter?: TicketFilter; state: StateView; reload: () => Promise<void>
}) {
  const { navigate } = usePanel()
  const switchView = (next: ExecutionView) => navigate(next === 'board' ? { page: 'execution' } : { page: 'execution', query: { view: next } }, true)
  return <><ExecutionNav view={view} onChange={switchView} />
    {view === 'board' ? <BoardStatus filter={filter} state={state} reload={reload} /> : <WorkforcePage kind={view} />}</>
}

function BoardStatus({ filter: current, state, reload }: {
  filter?: TicketFilter; state: StateView; reload: () => Promise<void>
}) {
  const { t, call, navigate } = usePanel()
  const { data, error, reload: reloadBoard } = usePoll(() => call('GET tickets/board'), [])
  const [filter, setFilter] = useState<BoardFilter>(boardFilter(current))
  const [mode, setMode] = useState<BoardMode>('list')
  const [query, setQuery] = useState('')
  const [wakerFilter, setWakerFilter] = useState('')
  const { paused, load: { maxWorkers } } = state
  // Pausing uses its own block revision so toggling pause does not invalidate an open Execution settings draft.
  const pause = async () => { await call('POST executor/pause', { body: { paused: !paused } }); await reload() }
  const status = state.setup.problem ? { tone: 'warning', label: t('executorWaitingSetup') } : paused ? { tone: 'warning',
    label: t('processingPaused') }
    : { tone: 'ongoing', label: t('executorRunning') }
  const action = paused ? 'resumeProcessing' : 'pauseProcessing'
  const needle = query.trim().toLocaleLowerCase()
  const rows = (data?.items ?? []).filter(ticket => {
    const inFilter = filter === 'all' ? true : filter === 'ended' ? ticket.state === 'ended' : ticket.stage === filter
    if (!inFilter) return false
    if (wakerFilter && `${ticket.executor?.kind ?? 'none'}:${ticket.executor?.id ?? ''}` !== wakerFilter) return false
    if (!needle) return true
    const actor = actorName(t, ticket.actor)
    const executor = ticket.executor?.name ?? ''
    const threads = ticket.threads.map(thread => `${thread.title} ${valueLabel(t, 'source', thread.source)}`).join(' ')
    return `${ticket.title} ${actor} ${executor} ${threads}`.toLocaleLowerCase().includes(needle)
  })
  const attention = data?.person ?? []
  const counts = data?.counts
  const total = counts?.total ?? 0
  const scope = t('boardScope')
  const open = (id: string) => navigate({ page: 'execution', id })
  return <>
    <div className="dt-board-head">
      <div className="dt-board-lead">
        <h1 className="dt-board-title">{t('boardTitle')}<InfoTip text={t('boardIntro')} /></h1>
        <p className="dt-board-sub">{t('boardSub')}</p>
      </div>
      <div className="dt-board-head-side dt-status-head">
        <span className="dt-board-range"><Icon name="clock" size={12} />{scope}</span>
        <Button variant="ghost" size="sm" icon={<Icon name="settings" />}
          onClick={() => navigate(settingsRoute('execution'))}>{t('tab.settings')}</Button>
        <ConfirmButton variant="outline" icon={paused ? 'play' : 'pause'} label={t(action)} title={t(action)}
          message={t(paused ? 'resumeProcessingConfirm' : 'pauseProcessingConfirm')} onConfirm={pause} />
      </div>
    </div>
    <div className="dt-board-load">
      <span className="dt-status-text" data-state={status.tone}>{status.label}</span>
      {!state.setup.problem && <><LabelValue label={t('executingLabel')} value={`${state.load.running} / ${maxWorkers}`} />
        <LabelValue label={t('queuedLabel')} value={state.load.queued} /></>}
    </div>
    <LoadState error={error} loading={!data} />
    {data && <>
      <Section title={t('boardWorkLog')}>
        <div className="dt-board-kpis">
          <BoardKpi value={total} label={t('boardTotal')} note={t('boardTotalNote')} active={filter === 'all'}
            onClick={() => setFilter('all')} />
          <BoardKpi value={counts?.working ?? 0} label={t('boardWorking')} note={t('boardWorkingNote')}
            active={filter === 'working'} onClick={() => setFilter('working')} />
          <BoardKpi value={counts?.person ?? 0} label={t('boardAttention')} note={t('boardAttentionNote')}
            active={filter === 'person'} onClick={() => setFilter('person')} />
          <BoardKpi value={counts?.ended ?? 0} label={t('boardEnded')} note={t('boardEndedNote')} active={filter === 'ended'}
            onClick={() => setFilter('ended')} />
        </div>
      </Section>
      {!!data.executors.length && <Section title={t('workforceExecutors')} count={data.executors.filter(item => item.working).length}
        action={wakerFilter ? <Button size="sm" onClick={() => setWakerFilter('')}>{t('workforceAllExecutors')}</Button> : undefined}>
        <div className="dt-board-executors">{data.executors.map(executor => {
          const key = `${executor.kind}:${executor.id}`
          return <button type="button" key={key} className="dt-board-executor" data-active={wakerFilter === key || undefined}
            onClick={() => setWakerFilter(current => current === key ? '' : key)}>
            <span className="dt-board-executor-avatar">{executor.name.slice(0, 1).toLocaleUpperCase()}</span>
            <span className="dt-board-executor-body">
              <span className="dt-board-executor-name">{executor.name}{executor.fallback && <span className="dt-workforce-default">{t('workforceDefault')}</span>}</span>
              <span className="dt-board-executor-role">{executor.kind === 'group' ? t('workforceGroup') : executor.role}</span>
            </span>
            <span className="dt-board-executor-count"><b>{executor.working}</b>/{executor.assigned}</span>
          </button>
        })}</div>
      </Section>}
      <Section title={t('boardAttentionTitle')} count={attention.length}>
        {attention.length ? <ul className="dt-board-attention">{attention.map(ticket => {
          const mark = ticketMark(t, ticket)
          return <li key={ticket.id} className="dt-board-attention-row">
            <span className="dt-board-attention-icon" data-state={mark.dot}><Icon name={mark.icon} size={16} /></span>
            <div className="dt-board-attention-body">
              <button type="button" className="dt-open dt-board-attention-title" onClick={() => open(ticket.id)}>{ticket.title}</button>
              <p className={ticket.note?.error ? 'dt-board-note-error' : undefined}>{ticket.note?.text ?? t('boardWaiting')}</p>
            </div>
            <div className="dt-board-attention-meta"><TicketStatus ticket={ticket} /><When at={ticket.updatedAt} /></div>
          </li>
        })}</ul> : <div className="dt-board-empty"><Icon name="decision" size={20} /><span>{t('boardAttentionNone')}</span></div>}
      </Section>
      <Section title={t('boardAllTasks')} count={filter === 'all' && !needle && !wakerFilter ? total : rows.length}
        action={<div className="dt-board-tools">
          <Input icon={<Icon name="search" size={13} />} className="dt-board-search" value={query}
            placeholder={t('boardSearch')} aria-label={t('boardSearch')}
            onChange={event => setQuery(event.target.value)} />
          <SegmentedControl options={[{ value: 'list', label: t('boardList'), title: t('boardList') },
            { value: 'lanes', label: t('boardLanes'), title: t('boardLanes') }]} value={mode} label={t('boardView')}
            className="dt-board-mode" onChange={setMode} />
        </div>}>
        <div className="dt-board-filters">{BOARD_FILTERS.map(value => <Pill key={value} active={filter === value}
          onClick={() => setFilter(value)}>{t(`boardFilter.${value}`)}</Pill>)}</div>
        {mode === 'list' ? (rows.length ? <>
          <div className="dt-board-table" role="table">
            <div className="dt-board-columns" role="row">
              <span>{t('boardTask')}</span><span>{t('boardExecutor')}</span><span>{t('boardOrigin')}</span>
              <span>{t('boardStatus')}</span><span>{t('boardUpdated')}</span>
            </div>
            {rows.map(ticket => {
              const thread = ticket.threads[0]
              return <div className="dt-board-row" role="row" key={ticket.id}>
                <div className="dt-board-task">
                  <button type="button" className="dt-open" onClick={() => open(ticket.id)}>{ticket.title}</button>
                  <span className="dt-board-task-meta">{actorName(t, ticket.actor) || t('boardUnknown')}{ticket.summary && ` · ${ticket.summary}`}</span>
                </div>
                <span className="dt-board-actor">{ticket.executor ? <>{ticket.executor.name}
                  <small>{ticket.executor.kind === 'group' ? t('workforceGroup') : ticket.executor.role}</small></> : t('boardUnassigned')}</span>
                <span className="dt-board-origin" data-source={thread?.source}>
                  {thread ? <>{valueLabel(t, 'source', thread.source)}{ticket.threads.length > 1
                    ? ` +${ticket.threads.length - 1}` : ''}</> : t('boardLocal')}
                </span>
                <span className="dt-board-status"><TicketStatus ticket={ticket} /></span>
                <span className="dt-board-updated"><When at={ticket.updatedAt} /></span>
              </div>
            })}
          </div>
          {data.items.length < total && <p className="dt-board-more">{t('boardShowing', { shown: data.items.length, total })}</p>}
        </> : <div className="dt-board-empty"><Icon name="decision" size={20} /><span>{t('boardNone')}</span></div>) : (
          <div className="dt-board-lanes">{([
            ['idle', t('boardFilter.idle')], ['working', t('boardFilter.working')], ['person', t('boardFilter.person')],
            ['ended', t('boardFilter.ended')]] as const).map(([lane, label]) => {
            const items = rows.filter(ticket => laneOf(ticket) === lane)
            return <BoardLane key={lane} title={label} count={items.length}>
              {items.length ? items.map(ticket => <article className="dt-board-card" key={ticket.id}>
                <button type="button" className="dt-open" onClick={() => open(ticket.id)}>{ticket.title}</button>
                <p className={ticket.note?.error ? 'dt-board-note-error' : undefined}>{ticket.note?.text ?? ticket.summary}</p>
                <div className="dt-board-card-meta"><span>{ticket.executor?.name ?? t('boardUnassigned')}</span>
                  <When at={ticket.updatedAt} /></div>
                <TicketStatus ticket={ticket} />
              </article>) : <p className="dt-board-lane-empty">{t('boardNone')}</p>}
            </BoardLane>
          })}</div>
        )}
      </Section>
    </>}
  </>
}

const firstSentence = (text: string): string => /^[^。；;.]*(?:[。；;]|\.(?=\s|$))?/.exec(text)?.[0] ?? text
function EnvironmentVariables({ groups, sources,
  onPick }: { groups: SettingsView['environment']['variables']; sources: SourceView[]; onPick: (key: string) => void }) {
  const { t } = usePanel()
  const [open, setOpen] = useState(false)
  const owner = (id: string) => id === 'executor' ? t('term.executor') : localized(t, sources.find(source => source.id === id)?.title ?? id)
  const count = groups.reduce((sum, group) => sum + group.variables.length, 0)
  return <DisclosureRow icon={<Icon name="hash" />} title={<>{t('environmentVariables')} <span className="dt-count">{count}</span></>}
    open={open} onToggle={() => setOpen(!open)}>
    <div className="dt-disclosure-body">
      <Hint>{t('environmentPick')}</Hint>
      <table className="dt-table">
        <thead><tr><th>{t('environmentKey')}</th><th>{t('environmentDescription')}</th><th>{t('environmentOwner')}</th></tr></thead>
        <tbody>{groups.flatMap(group => group.variables.map(variable => <tr key={variable.key}>
          <td><button type="button" className="dt-textlink dt-mono" onClick={() => onPick(variable.key)}>{variable.key}</button></td>
          <td title={localized(t, variable.description)}>{firstSentence(localized(t, variable.description))}</td>
          <td>{owner(group.owner)}{!group.enabled && <span className="dt-hint"> · {t('sourceOff')}</span>}</td>
        </tr>))}</tbody>
      </table>
    </div>
  </DisclosureRow>
}
export function ExecutionSettings() {
  const { t } = usePanel()
  const { blocks, environment, sources } = useSettings().settings
  // Keep raw user text (such as separators between blocked commands) in the draft and parse only on save.
  const executor = blocks.executor.value
  const saved = { ...executor, maxWorkers: String(executor.maxWorkers), lengthContinuations: String(executor.lengthContinuations),
    routerShards: String(executor.routerShards), blockedCommands: executor.blockedCommands.join(' '),
    ticketTokenLimit: String(executor.ticketTokenLimit), monthTokenLimit: String(executor.monthTokenLimit),
    inputPricePerMillion: String(executor.inputPricePerMillion), outputPricePerMillion: String(executor.outputPricePerMillion) }
  const draft = useBlockDraft('executor', saved, blocks.executor.revision,
    value => ({ ...value, maxWorkers: numberOf(value.maxWorkers), lengthContinuations: numberOf(value.lengthContinuations),
      routerShards: numberOf(value.routerShards), blockedCommands: value.blockedCommands.split(/[\s,]+/).filter(Boolean),
      ticketTokenLimit: numberOf(value.ticketTokenLimit), monthTokenLimit: numberOf(value.monthTokenLimit),
      inputPricePerMillion: numberOf(value.inputPricePerMillion), outputPricePerMillion: numberOf(value.outputPricePerMillion) }))
  const value = draft.value
  const edit = (next: Partial<typeof value>) => draft.edit({ ...value, ...next })
  const prepare = useRef<HTMLTextAreaElement>(null)
  const insert = (key: string) => {
    const field = prepare.current
    const at = field?.selectionStart ?? value.prepare.length, to = field?.selectionEnd ?? at
    edit({ prepare: `${value.prepare.slice(0, at)}"$${key}"${value.prepare.slice(to)}` })
    requestAnimationFrame(() => { field?.focus(); const caret = at + key.length + 3; field?.setSelectionRange(caret, caret) })
  }
  return <div className="dt-form">
    <form className="dt-form" onSubmit={event => { void draft.submit(event) }}>
      <Fields disabled={draft.busy}>
        <div className="dt-form dt-block">
          <h2 className="dt-block-title">{t('term.executor')}<InfoTip text={t('executorIntro')} /></h2>
          <Section title={t('executorModel')} hint={t('executorModelHint')}><ModelField id="dt-worker-model" value={value.model}
            onChange={model => edit({ model })} /></Section>
          <Section title={t('governance.fallback')} hint={t('governance.tokensEstimate')}>
            <ModelField id="dt-worker-fallback" value={value.fallbackModel} onChange={fallbackModel => edit({ fallbackModel })} /></Section>
          <Field label={t('maxWorkers')} hint={t('maxWorkersHint')}>
            <Input type="number" min={LIMITS.maxWorkers.min} max={LIMITS.maxWorkers.max} required value={value.maxWorkers}
              onChange={event => edit({ maxWorkers: event.target.value })} />
          </Field>
          <Field label={t('lengthContinuations')} hint={t('lengthContinuationsHint')}>
            <Input type="number" min={LIMITS.lengthContinuations.min} max={LIMITS.lengthContinuations.max} required
              value={value.lengthContinuations} onChange={event => edit({ lengthContinuations: event.target.value })} />
          </Field>
          <Field label={t('routerShards')} hint={t('routerShardsHint')}>
            <Input type="number" min={LIMITS.routerShards.min} max={LIMITS.routerShards.max} required value={value.routerShards}
              onChange={event => edit({ routerShards: event.target.value })} />
          </Field>
          <Field label={t('verifyCommand')} hint={t('verifyCommandHint')}>
            <Input className="dt-mono" value={value.verify} placeholder={t('verifyCommandEmpty')} spellCheck={false}
              onChange={event => edit({ verify: event.target.value })} />
          </Field>
        </div>
        <div className="dt-form dt-block">
          <h2 className="dt-block-title">{t('term.environment')}<InfoTip text={t('environmentIntro')} /></h2>
          <Field label={t('executionWorkspaceMode')} hint={t('executionWorkspaceHint')}>
            <SegmentedControl className="dt-segmented dt-field-segmented" label={t('executionWorkspaceMode')} value={value.workspace}
              options={[{ value: 'shared', label: t('executionWorkspaceShared'), title: t('executionWorkspaceShared') },
                { value: 'isolated', label: t('executionWorkspaceIsolated'), title: t('executionWorkspaceIsolated') }]}
              onChange={workspace => edit({ workspace })} />
          </Field>
          <Field label={t('executionDirectory')} hint={value.workspace === 'shared'
            ? t('executionDirectoryHintShared') : t('executionDirectoryHint')} note={value.directory ? undefined
            : t('executionDirectoryDefault', { root: environment.root })}>
            <Input className="dt-mono" value={value.directory} placeholder={t('executionDirectoryEmpty')} spellCheck={false} pattern="/.*"
              onChange={event => edit({ directory: event.target.value })} />
          </Field>
          <Field label={t('change.repository')} hint={t('governance.worktree')}>
            <Input className="dt-mono" value={value.repository} placeholder="/absolute/path/to/repository" spellCheck={false}
              onChange={event => edit({ repository: event.target.value })} />
          </Field>
          <Field label={t('prepareCommand')} hint={t('prepareCommandHint')}>
            <textarea ref={prepare} className="dt-textarea dt-mono" rows={3} maxLength={LIMITS.prepareCommand} spellCheck={false}
              placeholder={t('prepareCommandEmpty')} value={value.prepare}
              onChange={event => edit({ prepare: event.target.value })} />
          </Field>
          <EnvironmentVariables groups={environment.variables} sources={sources} onPick={insert} />
          <Field label={t('blockedCommands')} hint={t('blockedCommandsHint')}>
            <Input className="dt-mono" value={value.blockedCommands} placeholder={t('blockedCommandsNone')} spellCheck={false}
              onChange={event => edit({ blockedCommands: event.target.value })} />
          </Field>
        </div>
        <div className="dt-form dt-block">
          <h2 className="dt-block-title">{t('governance.budget')}<InfoTip text={t('governance.tokensEstimate')} /></h2>
          <Field label={t('governance.ticketLimit')} hint={t('governance.tokensEstimate')}>
            <Input type="number" min={0} value={value.ticketTokenLimit} onChange={event => edit({ ticketTokenLimit: event.target.value })} />
          </Field>
          <Field label={t('governance.monthLimit')} hint={t('governance.tokensEstimate')}>
            <Input type="number" min={0} value={value.monthTokenLimit} onChange={event => edit({ monthTokenLimit: event.target.value })} />
          </Field>
          <Field label={t('change.inputPrice')} hint={t('governance.tokensEstimate')}>
            <Input type="number" min={0} step="0.01" value={value.inputPricePerMillion}
              onChange={event => edit({ inputPricePerMillion: event.target.value })} />
          </Field>
          <Field label={t('change.outputPrice')} hint={t('governance.tokensEstimate')}>
            <Input type="number" min={0} step="0.01" value={value.outputPricePerMillion}
              onChange={event => edit({ outputPricePerMillion: event.target.value })} />
          </Field>
        </div>
      </Fields>
      <SaveBar {...draft} onDiscard={draft.discard} />
    </form>
    <ConfigHistory blocks={['executor', 'pause']} />
  </div>
}
