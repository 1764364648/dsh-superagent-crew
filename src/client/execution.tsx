/** Execution tab shell: the task board plus the Execution settings group (executor capacity and workspace environment). */
import { useRef, useState } from 'react'
import type { SettingsView, SourceView, StateView } from './api.ts'
import { BoardStatus } from './board.tsx'
import { Button, DisclosureRow, Icon, InfoTip, Input, SegmentedControl } from './controls.tsx'
import { SaveBar } from './draft.tsx'
import { LIMITS } from '../limits.ts'
import { ROLE_LIBRARY } from '../app/projects.ts'
import { rolesInTier, type RoleTier } from '../app/role-routing.ts'

/** Every tier in display order; a seat belongs to exactly one, and each may carry its own route. */
const TIERS: RoleTier[] = ['lead', 'deep', 'build', 'fast']
import { usePanel } from './provider.tsx'
import { EXECUTION_VIEWS, settingsRoute, type ExecutionView } from './route.ts'
import { ConfigHistory, Field, Fields, ModelField, numberOf, useBlockDraft, useSettings } from './settings-kit.tsx'
import { localized } from './text.ts'
import { Hint, Section } from './widgets.tsx'
import { WorkforcePage } from './workforce.tsx'

export function ExecutionStatus({ view, filter, state, reload }: {
  view: ExecutionView; filter?: import('../app/api.ts').TicketFilter; state: StateView; reload: () => Promise<void>
}) {
  const { t, navigate } = usePanel()
  const switchView = (next: ExecutionView) => navigate(next === 'board' ? { page: 'execution' } : { page: 'execution', query: { view: next } }, true)
  return <>
    <nav className="ct-subnav" aria-label={t('executionNavLabel')}>
      <SegmentedControl options={EXECUTION_VIEWS.map(value => ({ value, label: t(`executionNav.${value}`), title: t(`executionNav.${value}`) }))}
        value={view} label={t('executionNavLabel')} onChange={switchView} />
    </nav>
    {view === 'board' ? <BoardStatus filter={filter} state={state} reload={reload} /> : <WorkforcePage kind={view} />}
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
          <Section title={t('roleRoutes')} hint={t('roleRoutesHint')}>
            {TIERS.map(tier => <div key={tier} className="dt-tier-row">
              <div className="dt-field-head">{t(`tier.${tier}`)}<span className="dt-hint"> · {rolesInTier(tier)
                .map(role => ROLE_LIBRARY[role].name).join(' / ')}</span></div>
              <ModelField id={`dt-tier-${tier}`} value={value.roleTiers[tier]}
                onChange={route => edit({ roleTiers: { ...value.roleTiers, [tier]: route } })} />
            </div>)}
          </Section>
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
