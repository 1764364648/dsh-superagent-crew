/** Execution-tab registries for digital employees (Wakers) and the groups that execute tickets through Agent Teams. */
import { useState } from 'react'
import { Button, Icon, Input, Modal, Pill } from './controls.tsx'
import { usePoll, type WorkforceView } from './api.ts'
import { usePanel } from './provider.tsx'
import type { ExecutionView } from './route.ts'
import { errorText } from './text.ts'
import { ConfirmButton, Hint, LoadState, Section } from './widgets.tsx'

type WakerForm = { name: string; role: string; brief: string; instruction: string; directory: string; skills: string
  tools: string; memory: string; model: string; match: string; enabled: boolean }
type GroupForm = { name: string; brief: string; leaderId: string; memberIds: string[]; instruction: string; directory: string
  match: string; enabled: boolean }
const blankWaker = (): WakerForm => ({ name: '', role: '', brief: '', instruction: '', directory: '', skills: '', tools: '',
  memory: '', model: '', match: '', enabled: true })
const blankGroup = (): GroupForm => ({ name: '', brief: '', leaderId: '', memberIds: [], instruction: '', directory: '',
  match: '', enabled: true })
const list = (text: string): string[] => text.split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
const modelOf = (text: string): { provider: string; model: string } | undefined => {
  const trimmed = text.trim()
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  return { provider: trimmed.slice(0, slash).trim(), model: trimmed.slice(slash + 1).trim() }
}
const useWorkforce = () => {
  const { call } = usePanel()
  return usePoll(() => call('GET workforce'), [])
}
function TeamBadge({ team }: { team: WorkforceView['team'] }) {
  const { t } = usePanel()
  return <span className="dt-workforce-team" data-ready={team.available || undefined}>
    <Icon name={team.available ? 'decision' : 'alert'} size={13} />
    {t(team.available ? 'workforceTeamReady' : 'workforceTeamOff')}
  </span>
}
function WakerFormModal({ open, initial, editing, onClose, onSaved }: {
  open: boolean; initial: WakerForm; editing: string | undefined; onClose: () => void; onSaved: (value: WorkforceView) => void
}) {
  const { t, call, notify } = usePanel()
  const [form, setForm] = useState<WakerForm>(initial)
  const [busy, setBusy] = useState(false)
  const edit = (next: Partial<WakerForm>) => setForm(current => ({ ...current, ...next }))
  const save = async () => {
    setBusy(true)
    try {
      const value = await call('POST workforce/wakers', { body: { ...editing ? { id: editing } : {},
        draft: { name: form.name, role: form.role, brief: form.brief, instruction: form.instruction, directory: form.directory,
          skills: list(form.skills), tools: list(form.tools), memory: form.memory, match: list(form.match), enabled: form.enabled,
          ...(modelOf(form.model) ? { model: modelOf(form.model)! } : {}) } } })
      onSaved(value)
      onClose()
    } catch (error) { notify(errorText(error)) } finally { setBusy(false) }
  }
  return <Modal open={open} onClose={onClose} title={t(editing ? 'workforceEditWaker' : 'workforceNewWaker')} closeLabel={t('close')}
    description={t('workforceWakerFormHint')}
    footer={<><Button onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || !form.name.trim() || !form.role.trim()}
      onClick={() => { void save() }}>{t('save')}</Button></>}>
    <div className="dt-form dt-workforce-form">
      <label className="dt-field"><span>{t('workforceName')}</span><Input value={form.name} maxLength={40}
        placeholder={t('workforceNamePlaceholder')} onChange={event => edit({ name: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceRole')}</span><Input value={form.role} maxLength={40}
        placeholder={t('workforceRolePlaceholder')} onChange={event => edit({ role: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceBrief')}</span><Input value={form.brief} maxLength={160}
        placeholder={t('workforceBriefPlaceholder')} onChange={event => edit({ brief: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceInstruction')}</span><textarea className="dt-textarea" rows={4} maxLength={4000}
        value={form.instruction} placeholder={t('workforceInstructionPlaceholder')}
        onChange={event => edit({ instruction: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceSkills')}</span><Input value={form.skills} placeholder="loglens-android-dev, systematic-debugging"
        onChange={event => edit({ skills: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceTools')}</span><Input value={form.tools} placeholder={t('workforceToolPlaceholder')}
        onChange={event => edit({ tools: event.target.value })} /></label>
      <label className="dt-field"><span>专属模型（留空继承全局）</span><Input value={form.model} maxLength={120}
        placeholder="provider/model，例如 deepseek/deepseek-v3" onChange={event => edit({ model: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceMatch')}</span><Input value={form.match} placeholder={t('workforceMatchPlaceholder')}
        onChange={event => edit({ match: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceDirectory')}</span><Input className="dt-mono" value={form.directory}
        placeholder={t('workforceDirectoryPlaceholder')} spellCheck={false}
        onChange={event => edit({ directory: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceMemory')}</span><textarea className="dt-textarea" rows={3} maxLength={4000}
        value={form.memory} placeholder={t('workforceMemoryPlaceholder')}
        onChange={event => edit({ memory: event.target.value })} /></label>
      <label className="dt-check"><input type="checkbox" checked={form.enabled} onChange={event => edit({ enabled: event.target.checked })} />
        <span>{t('workforceEnabled')}</span></label>
    </div>
  </Modal>
}
function GroupFormModal({ open, initial, editing, wakers, onClose, onSaved }: {
  open: boolean; initial: GroupForm; editing: string | undefined; wakers: WorkforceView['wakers']
  onClose: () => void; onSaved: (value: WorkforceView) => void
}) {
  const { t, call, notify } = usePanel()
  const [form, setForm] = useState<GroupForm>(initial)
  const [busy, setBusy] = useState(false)
  const enabled = wakers.filter(waker => waker.enabled)
  const edit = (next: Partial<GroupForm>) => setForm(current => ({ ...current, ...next }))
  const toggle = (id: string) => {
    if (id === form.leaderId) return
    edit({ memberIds: form.memberIds.includes(id) ? form.memberIds.filter(item => item !== id) : [...form.memberIds, id] })
  }
  const save = async () => {
    setBusy(true)
    try {
      const members = [...new Set([form.leaderId, ...form.memberIds])].filter(Boolean)
      const value = await call('POST workforce/groups', { body: { ...editing ? { id: editing } : {},
        draft: { name: form.name, brief: form.brief, leaderId: form.leaderId, memberIds: members, instruction: form.instruction,
          directory: form.directory, match: list(form.match), enabled: form.enabled } } })
      onSaved(value)
      onClose()
    } catch (error) { notify(errorText(error)) } finally { setBusy(false) }
  }
  const ready = form.name.trim() && form.leaderId && form.memberIds.filter(id => id !== form.leaderId).length
  return <Modal open={open} onClose={onClose} title={t(editing ? 'workforceEditGroup' : 'workforceNewGroup')} closeLabel={t('close')}
    description={t('workforceGroupFormHint')}
    footer={<><Button onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || !ready}
      onClick={() => { void save() }}>{t('save')}</Button></>}>
    <div className="dt-form dt-workforce-form">
      <label className="dt-field"><span>{t('workforceName')}</span><Input value={form.name} maxLength={40}
        placeholder={t('workforceGroupNamePlaceholder')} onChange={event => edit({ name: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceBrief')}</span><Input value={form.brief} maxLength={160}
        onChange={event => edit({ brief: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceLeader')}</span><select className="dt-select" value={form.leaderId}
        onChange={event => edit({ leaderId: event.target.value, memberIds: form.memberIds.filter(id => id !== event.target.value) })}>
        <option value="">{t('workforcePickLeader')}</option>
        {enabled.map(waker => <option key={waker.id} value={waker.id}>{waker.name} · {waker.role}</option>)}
      </select></label>
      <div className="dt-field"><span>{t('workforceMembers')}</span>
        <div className="dt-workforce-members">{enabled.filter(waker => waker.id !== form.leaderId).map(waker =>
          <Pill key={waker.id} active={form.memberIds.includes(waker.id)} onClick={() => toggle(waker.id)}>{waker.name}</Pill>)}</div>
      </div>
      <label className="dt-field"><span>{t('workforceInstruction')}</span><textarea className="dt-textarea" rows={4} maxLength={4000}
        value={form.instruction} placeholder={t('workforceGroupInstructionPlaceholder')}
        onChange={event => edit({ instruction: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceMatch')}</span><Input value={form.match} placeholder={t('workforceMatchPlaceholder')}
        onChange={event => edit({ match: event.target.value })} /></label>
      <label className="dt-field"><span>{t('workforceDirectory')}</span><Input className="dt-mono" value={form.directory}
        placeholder={t('workforceDirectoryPlaceholder')} spellCheck={false}
        onChange={event => edit({ directory: event.target.value })} /></label>
      <label className="dt-check"><input type="checkbox" checked={form.enabled} onChange={event => edit({ enabled: event.target.checked })} />
        <span>{t('workforceEnabled')}</span></label>
    </div>
  </Modal>
}
function WakerCard({ waker, onEdit, onDelete, onDefault }: {
  waker: WorkforceView['wakers'][number]; onEdit: () => void; onDelete: () => Promise<unknown>; onDefault: () => void
}) {
  const { t } = usePanel()
  return <article className="dt-workforce-card" data-disabled={!waker.enabled || undefined}>
    <header className="dt-workforce-card-head">
      <div><h3>{waker.name}{waker.fallback && <span className="dt-workforce-default">{t('workforceDefault')}</span>}</h3>
        <p>{waker.role}</p></div>
      <span className="dt-workforce-avatar">{waker.name.slice(0, 1).toLocaleUpperCase()}</span>
    </header>
    {waker.brief && <p className="dt-workforce-brief">{waker.brief}</p>}
    <div className="dt-workforce-stats">
      <span>{t('workforceAssigned', { count: waker.assigned })}</span><span>{t('workforceWorking', { count: waker.working })}</span>
      {!waker.executable && <span className="dt-workforce-warn">{t('workforceNotExecutable')}</span>}
    </div>
    {!!waker.match.length && <div className="dt-workforce-tags">{waker.match.map(word => <span key={word} className="dt-tag">{word}</span>)}</div>}
    {!!waker.skills.length && <div className="dt-workforce-tags"><span className="dt-workforce-taglabel">{t('workforceSkills')}</span>
      {waker.skills.map(skill => <span key={skill} className="dt-tag dt-mono">{skill}</span>)}</div>}
    {!!waker.tools.length && <div className="dt-workforce-tags"><span className="dt-workforce-taglabel">{t('workforceTools')}</span>
      {waker.tools.map(tool => <span key={tool} className="dt-tag dt-mono">{tool}</span>)}</div>}
    {waker.directory && <p className="dt-workforce-dir dt-mono">{waker.directory}</p>}
    <footer className="dt-workforce-actions">
      <Button size="sm" onClick={onEdit}>{t('workforceEdit')}</Button>
      {!waker.fallback && waker.executable && <Button size="sm" onClick={onDefault}>{t('workforceSetDefault')}</Button>}
      <ConfirmButton label={t('workforceDelete')} title={t('workforceDelete')} message={t('workforceDeleteConfirm', { name: waker.name })}
        onConfirm={onDelete} />
    </footer>
  </article>
}
function GroupCard({ group, onEdit, onDelete, onDefault }: {
  group: WorkforceView['groups'][number]; onEdit: () => void; onDelete: () => Promise<unknown>; onDefault: () => void
}) {
  const { t } = usePanel()
  return <article className="dt-workforce-card" data-disabled={!group.enabled || undefined}>
    <header className="dt-workforce-card-head">
      <div><h3>{group.name}{group.fallback && <span className="dt-workforce-default">{t('workforceDefault')}</span>}</h3>
        <p>{group.leader ? `${t('workforceLeader')}：${group.leader.name} · ${group.leader.role}` : t('workforceMissingLeader')}</p></div>
      <span className="dt-workforce-avatar">{group.name.slice(0, 1).toLocaleUpperCase()}</span>
    </header>
    {group.brief && <p className="dt-workforce-brief">{group.brief}</p>}
    <div className="dt-workforce-stats">
      <span>{t('workforceMemberCount', { count: group.members.length })}</span>
      <span>{t('workforceAssigned', { count: group.assigned })}</span><span>{t('workforceWorking', { count: group.working })}</span>
      {!group.executable && <span className="dt-workforce-warn">{t('workforceNotExecutable')}</span>}
    </div>
    <div className="dt-workforce-members">{group.members.map((member, index) => <span key={member.id} className="dt-tag" data-lead={index === 0 || undefined}>
      {index === 0 ? '★ ' : ''}{member.name}</span>)}</div>
    {!!group.match.length && <div className="dt-workforce-tags">{group.match.map(word => <span key={word} className="dt-tag">{word}</span>)}</div>}
    {group.directory && <p className="dt-workforce-dir dt-mono">{group.directory}</p>}
    <footer className="dt-workforce-actions">
      <Button size="sm" onClick={onEdit}>{t('workforceEdit')}</Button>
      {!group.fallback && group.executable && <Button size="sm" onClick={onDefault}>{t('workforceSetDefault')}</Button>}
      <ConfirmButton label={t('workforceDelete')} title={t('workforceDelete')} message={t('workforceDeleteConfirm', { name: group.name })}
        onConfirm={onDelete} />
    </footer>
  </article>
}
/** Waker and group registries under the Execution tab. */
export function WorkforcePage({ kind }: { kind: Exclude<ExecutionView, 'board'> }) {
  const { t, call, notify } = usePanel()
  const { data, error, reload } = useWorkforce()
  const [waker, setWaker] = useState<{ open: boolean; editing?: string; form: WakerForm }>({ open: false, form: blankWaker() })
  const [group, setGroup] = useState<{ open: boolean; editing?: string; form: GroupForm }>({ open: false, form: blankGroup() })
  const [busy, setBusy] = useState(false)
  const apply = (_value: WorkforceView) => { void reload() }
  const setDefault = async (kind: 'waker' | 'group', id: string) => {
    setBusy(true)
    try { await call('POST workforce/fallback', { body: { kind, id } }); await reload() }
    catch (failure) { notify(errorText(failure)) } finally { setBusy(false) }
  }
  const clearDefault = async () => {
    setBusy(true)
    try { await call('POST workforce/fallback', { body: {} }); await reload() }
    catch (failure) { notify(errorText(failure)) } finally { setBusy(false) }
  }
  const remove = async (target: 'wakers' | 'groups', id: string): Promise<void> => {
    try {
      if (target === 'wakers') await call('DELETE workforce/wakers/:id', { id })
      else await call('DELETE workforce/groups/:id', { id })
      await reload()
    } catch (failure) { notify(errorText(failure)) }
  }
  return <>
    <div className="dt-board-head">
      <div className="dt-board-lead">
        <h1 className="dt-board-title">{t(kind === 'wakers' ? 'workforceWakers' : 'workforceGroups')}</h1>
        <p className="dt-board-sub">{t(kind === 'wakers' ? 'workforceWakersIntro' : 'workforceGroupsIntro')}</p>
      </div>
      <div className="dt-board-head-side">
        {data && <TeamBadge team={data.team} />}
        {data?.fallback && <span className="dt-workforce-fallback">{t('workforceFallback', { name: data.fallback.name })}
          <Button size="sm" onClick={() => { void clearDefault() }}>{t('workforceClearDefault')}</Button></span>}
        <Button variant="outline" icon={<Icon name="plus" />} disabled={busy}
          onClick={() => kind === 'wakers' ? setWaker({ open: true, form: blankWaker() })
            : setGroup({ open: true, form: blankGroup() })}>{t(kind === 'wakers' ? 'workforceNewWaker' : 'workforceNewGroup')}</Button>
      </div>
    </div>
    {kind === 'groups' && data && !data.team.available && <p className="dt-workforce-alert"><Icon name="alert" size={14} />
      {t('workforceTeamOffHint')}</p>}
    <LoadState error={error} loading={!data} />
    {data && <>
      {kind === 'wakers' ? <Section title={t('workforceWakers')} count={data.wakers.length}>
        {data.wakers.length ? <div className="dt-workforce-grid">{data.wakers.map(item => <WakerCard key={item.id} waker={item}
          onEdit={() => setWaker({ open: true, editing: item.id, form: { name: item.name, role: item.role, brief: item.brief,
            instruction: item.instruction, directory: item.directory, skills: item.skills.join(', '), tools: item.tools.join(', '), memory: item.memory,
            model: item.model ? `${item.model.provider}/${item.model.model}` : '', match: item.match.join(', '), enabled: item.enabled } })}
          onDelete={() => remove('wakers', item.id)} onDefault={() => { void setDefault('waker', item.id) }} />)}</div>
          : <div className="dt-board-empty"><Icon name="user" size={20} /><span>{t('workforceNoWakers')}</span></div>}
      </Section> : <Section title={t('workforceGroups')} count={data.groups.length}>
        {data.groups.length ? <div className="dt-workforce-grid">{data.groups.map(item => <GroupCard key={item.id} group={item}
          onEdit={() => setGroup({ open: true, editing: item.id, form: { name: item.name, brief: item.brief,
            leaderId: item.leader?.id ?? '', memberIds: item.members.filter(member => member.id !== item.leader?.id).map(member => member.id),
            instruction: item.instruction, directory: item.directory, match: item.match.join(', '), enabled: item.enabled } })}
          onDelete={() => remove('groups', item.id)} onDefault={() => { void setDefault('group', item.id) }} />)}</div>
          : <div className="dt-board-empty"><Icon name="user" size={20} /><span>{t('workforceNoGroups')}</span></div>}
      </Section>}
      <Hint>{t('workforcePermissionHint')}</Hint>
    </>}
    <WakerFormModal key={`waker-${waker.editing ?? 'new'}-${waker.open}`} open={waker.open} initial={waker.form} editing={waker.editing}
      onClose={() => setWaker(current => ({ ...current, open: false }))} onSaved={apply} />
    <GroupFormModal key={`group-${group.editing ?? 'new'}-${group.open}`} open={group.open} initial={group.form} editing={group.editing}
      wakers={data?.wakers ?? []} onClose={() => setGroup(current => ({ ...current, open: false }))} onSaved={apply} />
  </>
}
