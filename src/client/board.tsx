/** Task board: the dispatch ledger for every ticket, its employees and what waits for a person. */
import { useState } from 'react'
import type { TicketFilter } from '../app/api.ts'
import { usePoll, type StateView, type TicketRow } from './api.ts'
import { Chip, ConsoleHead, Empty, Metric, type Tone } from './console-kit.tsx'
import { Button, Icon, Input, SegmentedControl, type DotState } from './controls.tsx'
import { ticketMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { settingsRoute } from './route.ts'
import { actorName, valueLabel } from './text.ts'
import { ConfirmButton, LoadState, When } from './widgets.tsx'

type BoardFilter = 'all' | 'working' | 'person' | 'idle' | 'ended'
type BoardMode = 'list' | 'lanes'
const BOARD_FILTERS: readonly BoardFilter[] = ['all', 'working', 'person', 'idle', 'ended']
const boardFilter = (filter: TicketFilter | undefined): BoardFilter => filter === 'open' ? 'all' : filter ?? 'all'
const laneOf = (ticket: TicketRow): 'idle' | 'working' | 'person' | 'ended' => ticket.state === 'ended' ? 'ended'
  : ticket.stage === 'person' ? 'person' : ticket.stage === 'working' && ticket.action !== 'queued' ? 'working' : 'idle'
const toneOf = (dot: DotState): Tone => dot === 'done' ? 'ok' : dot === 'error' ? 'bad' : dot === 'warning' || dot === 'ongoing'
  ? 'live' : 'quiet'

function TicketChip({ ticket }: { ticket: TicketRow }) {
  const { t } = usePanel()
  const mark = ticketMark(t, ticket)
  return <Chip tone={toneOf(mark.dot)} label={mark.label} />
}

/** Numbers on the strip double as the filter: counts, labels and rows never disagree. */
export function BoardStatus({ filter: current, state, reload }: {
  filter?: TicketFilter; state: StateView; reload: () => Promise<void>
}) {
  const { t, call, navigate } = usePanel()
  const { data, error } = usePoll(() => call('GET tickets/board'), [])
  const [filter, setFilter] = useState<BoardFilter>(boardFilter(current))
  const [mode, setMode] = useState<BoardMode>('list')
  const [query, setQuery] = useState('')
  const [wakerFilter, setWakerFilter] = useState('')
  const { paused, load: { maxWorkers } } = state
  const pause = async () => { await call('POST executor/pause', { body: { paused: !paused } }); await reload() }
  const status = state.setup.problem ? { tone: 'live' as Tone, label: t('executorWaitingSetup') } : paused
    ? { tone: 'live' as Tone, label: t('processingPaused') } : { tone: 'ok' as Tone, label: t('executorRunning') }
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
  const open = (id: string) => navigate({ page: 'execution', id })
  const segments = Math.max(1, Math.min(maxWorkers, 12))
  return <div className="ct-page">
    <ConsoleHead title={t('boardTitle')} sub={t('boardSub')} side={<>
      <Chip tone={status.tone} label={status.label} />
      <Button variant="ghost" size="sm" icon={<Icon name="settings" />}
        onClick={() => navigate(settingsRoute('execution'))}>{t('tab.settings')}</Button>
      <ConfirmButton variant="outline" icon={paused ? 'play' : 'pause'} label={t(action)} title={t(action)}
        message={t(paused ? 'resumeProcessingConfirm' : 'pauseProcessingConfirm')} onConfirm={pause} />
    </>} />

    <div className="ct-strip">
      <Metric value={total} label={t('boardTotal')} note={t('boardTotalNote')} active={filter === 'all'}
        onClick={() => setFilter('all')} />
      <Metric value={counts?.working ?? 0} label={t('boardWorking')} note={t('boardWorkingNote')}
        active={filter === 'working'} onClick={() => setFilter('working')} />
      <Metric value={counts?.person ?? 0} label={t('boardAttention')} note={t('boardAttentionNote')}
        active={filter === 'person'} onClick={() => setFilter('person')} />
      <Metric value={counts?.ended ?? 0} label={t('boardEnded')} note={t('boardEndedNote')}
        active={filter === 'ended'} onClick={() => setFilter('ended')} />
      <div className="ct-cap">
        <div className="ct-cap-head">
          <span>{t('executingLabel')}</span>
          <span className="ct-cap-num">{state.load.running} / {maxWorkers} · {t('queuedLabel')} {state.load.queued}</span>
        </div>
        <div className="ct-cap-bar" aria-hidden="true">
          {Array.from({ length: segments }, (_, index) => <span key={index} className="ct-cap-seg"
            data-on={index < Math.min(state.load.running, segments) || undefined}
            data-busy={index >= Math.min(state.load.running, segments) && index < Math.min(state.load.running + state.load.queued, segments)
              || undefined} />)}
        </div>
      </div>
    </div>

    <LoadState error={error} loading={!data} />
    {data && <div className="ct-split">
      <div className="ct-ledger">
        <div className="ct-ledger-tools">
          <Input icon={<Icon name="search" size={13} />} value={query} placeholder={t('boardSearch')}
            aria-label={t('boardSearch')} onChange={event => setQuery(event.target.value)} />
          <span className="ct-grow" />
          {wakerFilter && <Button size="sm" onClick={() => setWakerFilter('')}>{t('workforceAllExecutors')}</Button>}
          <SegmentedControl options={[{ value: 'list', label: t('boardList'), title: t('boardList') },
            { value: 'lanes', label: t('boardLanes'), title: t('boardLanes') }]} value={mode} label={t('boardView')}
            onChange={value => setMode(value as BoardMode)} />
        </div>
        {mode === 'list' ? (rows.length ? <>
          <div className="ct-ledger-cols" role="presentation">
            <span>#</span><span>{t('boardTask')}</span><span>{t('boardExecutor')}</span>
            <span>{t('boardOrigin')}</span><span>{t('boardUpdated')}</span>
          </div>
          {rows.map((ticket, index) => {
            const thread = ticket.threads[0]
            return <div className="ct-ledger-row" data-state={laneOf(ticket)} key={ticket.id} role="row">
              <span className="ct-idx">{String(index + 1).padStart(2, '0')}</span>
              <div style={{ minWidth: 0 }}>
                <div className="ct-row-head">
                  <button type="button" className="ct-open ct-row-title" onClick={() => open(ticket.id)}>{ticket.title}</button>
                  <TicketChip ticket={ticket} /></div>
                <div className="ct-row-meta"><span className="ct-meta-state">{ticketMark(t, ticket).label}</span>
                  {ticket.executor ? <span className="ct-who">{ticket.executor.name} · </span> : null}
                  {actorName(t, ticket.actor) || t('boardUnknown')}{ticket.summary ? ` · ${ticket.summary}` : ''}</div>
              </div>
              <span className="ct-cell">{ticket.executor ? <>{ticket.executor.name}
                <small>{ticket.executor.kind === 'group' ? t('workforceGroup') : ticket.executor.role}</small></> : t('boardUnassigned')}</span>
              <span className="ct-cell">{thread ? <>{valueLabel(t, 'source', thread.source)}{ticket.threads.length > 1
                ? ` +${ticket.threads.length - 1}` : ''}</> : t('boardLocal')}</span>
              <span className="ct-cell ct-mono"><When at={ticket.updatedAt} /></span>
            </div>
          })}
          {data.items.length < total && <p className="ct-block-hint" style={{ padding: '10px 14px' }}>
            {t('boardShowing', { shown: data.items.length, total })}
          </p>}
        </> : <Empty icon="decision" text={t('boardNone')} />) : (
          <div className="ct-lanes">
            {([['idle', t('boardFilter.idle')], ['working', t('boardFilter.working')], ['person', t('boardFilter.person')],
              ['ended', t('boardFilter.ended')]] as const).map(([lane, label]) => {
              const items = rows.filter(ticket => laneOf(ticket) === lane)
              return <section className="ct-lane" key={lane}>
                <header className="ct-lane-head"><span>{label}</span><span className="ct-block-count">{items.length}</span></header>
                <div className="ct-lane-body">
                  {items.length ? items.map(ticket => <article className="ct-lane-card" key={ticket.id}>
                    <button type="button" className="ct-open ct-lane-card-title" onClick={() => open(ticket.id)}>{ticket.title}</button>
                    <p className="ct-lane-card-note">{ticket.note?.text ?? ticket.summary}</p>
                    <div className="ct-attention-meta"><span>{ticket.executor?.name ?? t('boardUnassigned')}</span>
                      <When at={ticket.updatedAt} /></div>
                    <TicketChip ticket={ticket} />
                  </article>) : <p className="ct-block-hint">{t('boardNone')}</p>}
                </div>
              </section>
            })}
          </div>
        )}
      </div>

      <aside className="ct-rail">
        <div className="ct-mini">
          <header className="ct-mini-head">
            <Icon name="user" size={14} />
            <span>{t('workforceExecutors')}</span>
            <span className="ct-block-count">{data.executors.filter(item => item.working).length} 忙</span>
          </header>
          {data.executors.length ? data.executors.map(executor => {
            const key = `${executor.kind}:${executor.id}`
            const load = executor.assigned > 0 ? executor.working / executor.assigned : 0
            return <button type="button" key={key} className="ct-person-row" data-active={wakerFilter === key || undefined}
              onClick={() => setWakerFilter(current => current === key ? '' : key)}>
              <span className="ct-avatar">{executor.name.slice(0, 1).toLocaleUpperCase()}</span>
              <span style={{ minWidth: 0 }}>
                <span className="ct-person-name">{executor.name}{executor.fallback && <span className="ct-tag">默认</span>}</span>
                <span className="ct-person-role">{executor.kind === 'group' ? t('workforceGroup') : executor.role}</span>
                <span className="ct-loadbar"><span style={{ width: `${Math.round(load * 100)}%` }} /></span>
              </span>
              <span className="ct-person-load">{executor.working}/{executor.assigned}</span>
            </button>
          }) : <p className="ct-block-hint" style={{ padding: '10px 14px' }}>{t('workforceNoWakers')}</p>}
        </div>
        <div className="ct-mini">
          <header className="ct-mini-head"><Icon name="alert" size={14} /><span>{t('boardAttentionTitle')}</span>
            <span className="ct-block-count">{attention.length}</span></header>
          {attention.length ? <div className="ct-attention">{attention.map(ticket => <div className="ct-attention-row" key={ticket.id}>
            <div style={{ minWidth: 0 }}>
              <button type="button" className="ct-open ct-attention-title" onClick={() => open(ticket.id)}>{ticket.title}</button>
              <p className="ct-attention-note" data-error={ticket.note?.error || undefined}>{ticket.note?.text ?? t('boardWaiting')}</p>
              <div className="ct-attention-meta"><TicketChip ticket={ticket} /><When at={ticket.updatedAt} /></div>
            </div>
          </div>)}</div> : <Empty icon="decision" text={t('boardAttentionNone')} />}
        </div>
      </aside>
    </div>}
  </div>
}
