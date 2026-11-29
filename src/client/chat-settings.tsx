/** Chat settings group: the chief-of-staff mode for newly created ordinary DSH conversations. */
import { Button, Input, Pill, SegmentedControl, Switch } from './controls.tsx'
import { SaveBar } from './draft.tsx'
import { usePanel } from './provider.tsx'
import { ConfigHistory, Field, Fields, numberOf, useBlockDraft, useSettings } from './settings-kit.tsx'
import { Hint } from './widgets.tsx'
import { CUSTOM_TOOL_GROUPS, MAX_TEAM_ROLES } from '../chat-router/tool-groups.ts'

export function ChatSettings() {
  const { t } = usePanel()
  const { blocks } = useSettings().settings
  const chat = blocks.chatRouter.value
  // Keep the number as raw text in the draft, as the Execution settings do, so a person can clear and retype it.
  const saved = { ...chat, worker: { ...chat.worker, maxParallel: String(chat.worker.maxParallel) } }
  const draft = useBlockDraft('chatRouter', saved, blocks.chatRouter.revision,
    value => ({ ...value, worker: { ...value.worker, maxParallel: numberOf(value.worker.maxParallel) } }))
  const value = draft.value
  const edit = (next: Partial<typeof value>) => draft.edit({ ...value, ...next })

  const grouped = new Set(CUSTOM_TOOL_GROUPS.flatMap(group => [...group.tools]))
  const extras = value.tools.allow.filter(name => !grouped.has(name))
  const kept = (group: (typeof CUSTOM_TOOL_GROUPS)[number]) => group.tools.every(name => value.tools.allow.includes(name))
  const toggleGroup = (group: (typeof CUSTOM_TOOL_GROUPS)[number]) => {
    const allow = kept(group)
      ? value.tools.allow.filter(name => !group.tools.includes(name))
      : [...new Set([...value.tools.allow, ...group.tools])]
    edit({ tools: { ...value.tools, allow } })
  }

  const roles = value.team.roles
  const setRole = (index: number, next: Partial<(typeof roles)[number]>) =>
    edit({ team: { roles: roles.map((role, at) => at === index ? { ...role, ...next } : role) } })
  const addRole = () => edit({ team: { roles: [...roles, { id: 'reviewer', name: '审查员', instruction: '逐行审查改动，按严重程度报告缺陷；不要顺手改代码。', model: null }] } })
  const removeRole = (index: number) => edit({ team: { roles: roles.filter((_, at) => at !== index) } })
  // A model route needs both provider and name: a half-filled pair would fail the settings schema, so it stays unset.
  const setModelPart = (index: number, part: 'provider' | 'model', text: string) => {
    const current = roles[index]?.model
    const provider = part === 'provider' ? text : current?.provider ?? ''
    const model = part === 'model' ? text : current?.model ?? ''
    setRole(index, { model: provider.trim() !== '' && model.trim() !== ''
      ? { provider: provider.trim(), model: model.trim(), ...(current?.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}) }
      : null })
  }

  return <div className="dt-form">
    <form className="dt-form" onSubmit={event => { void draft.submit(event) }}>
      <Fields disabled={draft.busy}>
        <div className="dt-form dt-block">
          <Field label={t('chatRouterEnabled')} hint={t('chatRouterEnabledHint')}>
            <Switch checked={value.enabled} label={t('chatRouterEnabled')} onChange={enabled => edit({ enabled })} />
          </Field>
          <Field label={t('chatRouterTools')} hint={t('chatRouterToolsHint')}>
            <SegmentedControl value={value.tools.preset} label={t('chatRouterTools')}
              options={[{ value: 'strict', label: t('chatRouterPresetStrict') }, { value: 'standard', label: t('chatRouterPresetStandard') },
                { value: 'custom', label: t('chatRouterPresetCustom') }]}
              onChange={preset => edit({ tools: { ...value.tools, preset: preset as typeof value.tools.preset } })} />
          </Field>
          {value.tools.preset === 'custom' && <Field label={t('chatRouterGroups')} hint={t('chatRouterGroupsHint')}>
            <div className="dt-row">
              {CUSTOM_TOOL_GROUPS.map(group =>
                <Pill key={group.id} active={kept(group)} onClick={() => toggleGroup(group)}>{t(`chatToolGroup.${group.id}` as never)}</Pill>)}
            </div>
          </Field>}
          {value.tools.preset === 'custom' && <Field label={t('chatRouterExtras')} hint={t('chatRouterExtrasHint')}>
            <Input value={extras.join(' ')} placeholder={t('chatRouterAllowEmpty')}
              onChange={event => edit({ tools: { ...value.tools, allow: [
                ...value.tools.allow.filter(name => grouped.has(name)), ...event.target.value.split(/[\s,]+/).filter(Boolean)] } })} />
          </Field>}
          <Field label={t('chatRouterForceDispatch')} hint={t('chatRouterForceDispatchHint')}>
            <Switch checked={value.forceDispatch} label={t('chatRouterForceDispatch')}
              onChange={forceDispatch => edit({ forceDispatch })} />
          </Field>
          <Field label={t('chatRouterReply')} hint={t('chatRouterReplyHint')}>
            <SegmentedControl value={value.reply.mode} label={t('chatRouterReply')}
              options={[{ value: 'brief', label: t('chatRouterReplyBrief') }, { value: 'none', label: t('chatRouterReplyNone') }]}
              onChange={mode => edit({ reply: { ...value.reply, mode: mode as typeof value.reply.mode } })} />
          </Field>
          <Field label={t('chatRouterOnProgress')} hint={t('chatRouterOnProgressHint')}>
            <Switch checked={value.reply.onProgress} label={t('chatRouterOnProgress')}
              onChange={onProgress => edit({ reply: { ...value.reply, onProgress } })} />
          </Field>
          <Field label={t('chatRouterWorkerPreset')} hint={t('chatRouterWorkerPresetHint')}>
            <SegmentedControl value={value.worker.preset} label={t('chatRouterWorkerPreset')}
              options={[{ value: 'dsh-superagent-worker', label: t('chatRouterWorkerPresetWorker') },
                { value: 'standard', label: t('chatRouterWorkerPresetStandard') }]}
              onChange={preset => edit({ worker: { ...value.worker, preset: preset as typeof value.worker.preset } })} />
          </Field>
          <Field label={t('chatRouterMaxParallel')} hint={t('chatRouterMaxParallelHint')}>
            <Input type="number" min={1} max={8} required value={value.worker.maxParallel}
              onChange={event => edit({ worker: { ...value.worker, maxParallel: event.target.value } })} />
          </Field>
          <Hint>{t('chatRouterNote')}</Hint>
        </div>
        <div className="dt-form dt-block">
          <Field label={t('chatRouterRoles')} hint={t('chatRouterRolesHint')}>
            <div className="dt-detail">{roles.length} / {MAX_TEAM_ROLES}</div>
          </Field>
          {roles.map((role, index) => <div className="dt-block" key={index}>
            <Field label={t('chatRouterRoleId')} hint={t('chatRouterRoleIdHint')}>
              <Input aria-label={t('chatRouterRoleId')} value={role.id} placeholder="reviewer"
                onChange={event => setRole(index, { id: event.target.value })} />
            </Field>
            <Field label={t('chatRouterRoleName')}>
              <Input aria-label={t('chatRouterRoleName')} value={role.name} placeholder={t('chatRouterRoleName')}
                onChange={event => setRole(index, { name: event.target.value })} />
            </Field>
            <Field label={t('chatRouterRoleInstruction')} hint={t('chatRouterRoleInstructionHint')}>
              <textarea className="dt-textarea" rows={3} aria-label={t('chatRouterRoleInstruction')} value={role.instruction}
                onChange={event => setRole(index, { instruction: event.target.value })} />
            </Field>
            <Field label={t('chatRouterRoleModel')} hint={t('chatRouterRoleModelHint')}>
              <div className="dt-row">
                <Input aria-label={t('chatRouterRoleModelProvider')} value={role.model?.provider ?? ''}
                  placeholder={t('chatRouterRoleModelProvider')}
                  onChange={event => setModelPart(index, 'provider', event.target.value)} />
                <Input aria-label={t('chatRouterRoleModelName')} value={role.model?.model ?? ''}
                  placeholder={t('chatRouterRoleModelName')}
                  onChange={event => setModelPart(index, 'model', event.target.value)} />
              </div>
            </Field>
            <Button onClick={() => removeRole(index)}>{t('chatRouterRoleRemove')}</Button>
          </div>)}
          {roles.length < MAX_TEAM_ROLES && <Button onClick={addRole}>{t('chatRouterRoleAdd')}</Button>}
          <Hint>{t('chatRouterRolesNote')}</Hint>
        </div>
      </Fields>
      <SaveBar {...draft} onDiscard={draft.discard} />
    </form>
    <ConfigHistory blocks={['chatRouter']} />
  </div>
}
