/** Digital employees (Wakers) and the groups that take tickets through Agent Teams, in one card language. */
import { useState } from 'react'
import { usePoll, type WorkforceView } from './api.ts'
import { Avatar, Block, Chip, ConsoleHead, Empty, Figure, Tag } from './console-kit.tsx'
import { Button, Icon, Input, Modal, Pill } from './controls.tsx'
import { usePanel } from './provider.tsx'
import type { ExecutionView } from './route.ts'
import { errorText } from './text.ts'
import { ConfirmButton, LoadState } from './widgets.tsx'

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

function TagList({ label, items, max = 4 }: { label: string; items: string[]; max?: number }) {
  if (!items.length) return null
  const shown = items.slice(0, max)
  return <div className="ct-tags"><span className="ct-tags-label">{label}</span>
    {shown.map(item => <Tag key={item} mono>{item}</Tag>)}
    {items.length > max && <Tag>+{items.length - max}</Tag>}</div>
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
      <div className="ct-form-grid">
        <label className="ct-label"><span>{t('workforceName')}</span><Input value={form.name} maxLength={40}
          placeholder={t('workforceNamePlaceholder')} onChange={event => edit({ name: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceRole')}</span><Input value={form.role} maxLength={40}
          placeholder={t('workforceRolePlaceholder')} onChange={event => edit({ role: event.target.value })} /></label>
        <label className="ct-label ct-span2"><span>{t('workforceBrief')}</span><Input value={form.brief} maxLength={160}
          placeholder={t('workforceBriefPlaceholder')} onChange={event => edit({ brief: event.target.value })} /></label>
        <label className="ct-label ct-span2"><span>{t('workforceInstruction')}</span><textarea className="dt-textarea" rows={4} maxLength={4000}
          value={form.instruction} placeholder={t('workforceInstructionPlaceholder')}
          onChange={event => edit({ instruction: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceSkills')}</span><Input value={form.skills} placeholder="loglens-android-dev, systematic-debugging"
          onChange={event => edit({ skills: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceTools')}</span><Input value={form.tools} placeholder={t('workforceToolPlaceholder')}
          onChange={event => edit({ tools: event.target.value })} /></label>
        <label className="ct-label"><span>专属模型（留空继承全局）</span><Input value={form.model} maxLength={120}
          placeholder="provider/model，例如 deepseek/deepseek-v3" onChange={event => edit({ model: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceMatch')}</span><Input value={form.match} placeholder={t('workforceMatchPlaceholder')}
          onChange={event => edit({ match: event.target.value })} /></label>
        <label className="ct-label ct-span2"><span>{t('workforceDirectory')}</span><Input className="dt-mono" value={form.directory}
          placeholder={t('workforceDirectoryPlaceholder')} spellCheck={false}
          onChange={event => edit({ directory: event.target.value })} /></label>
        <label className="ct-label ct-span2"><span>{t('workforceMemory')}</span><textarea className="dt-textarea" rows={3} maxLength={4000}
          value={form.memory} placeholder={t('workforceMemoryPlaceholder')}
          onChange={event => edit({ memory: event.target.value })} /></label>
      </div>
      <label className="ct-check"><input type="checkbox" checked={form.enabled} onChange={event => edit({ enabled: event.target.checked })} />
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
      <div className="ct-form-grid">
        <label className="ct-label"><span>{t('workforceName')}</span><Input value={form.name} maxLength={40}
          placeholder={t('workforceGroupNamePlaceholder')} onChange={event => edit({ name: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceBrief')}</span><Input value={form.brief} maxLength={160}
          onChange={event => edit({ brief: event.target.value })} /></label>
        <label className="ct-label ct-span2"><span>{t('workforceLeader')}</span><select className="dt-select" value={form.leaderId}
          onChange={event => edit({ leaderId: event.target.value, memberIds: form.memberIds.filter(id => id !== event.target.value) })}>
          <option value="">{t('workforcePickLeader')}</option>
          {enabled.map(waker => <option key={waker.id} value={waker.id}>{waker.name} · {waker.role}</option>)}
        </select></label>
        <div className="ct-label ct-span2"><span>{t('workforceMembers')}</span>
          <div className="ct-tags">{enabled.filter(waker => waker.id !== form.leaderId).map(waker =>
            <Pill key={waker.id} active={form.memberIds.includes(waker.id)} onClick={() => toggle(waker.id)}>{waker.name}</Pill>)}
            {!enabled.length && <span className="ct-muted">还没有启用的员工</span>}</div>
        </div>
        <label className="ct-label ct-span2"><span>{t('workforceInstruction')}</span><textarea className="dt-textarea" rows={4} maxLength={4000}
          value={form.instruction} placeholder={t('workforceGroupInstructionPlaceholder')}
          onChange={event => edit({ instruction: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceMatch')}</span><Input value={form.match} placeholder={t('workforceMatchPlaceholder')}
          onChange={event => edit({ match: event.target.value })} /></label>
        <label className="ct-label"><span>{t('workforceDirectory')}</span><Input className="dt-mono" value={form.directory}
          placeholder={t('workforceDirectoryPlaceholder')} spellCheck={false}
          onChange={event => edit({ directory: event.target.value })} /></label>
      </div>
      <label className="ct-check"><input type="checkbox" checked={form.enabled} onChange={event => edit({ enabled: event.target.checked })} />
        <span>{t('workforceEnabled')}</span></label>
    </div>
  </Modal>
}

function WakerCard({ waker, onEdit, onDelete, onDefault }: {
  waker: WorkforceView['wakers'][number]; onEdit: () => void; onDelete: () => Promise<unknown>; onDefault: () => void
}) {
  const { t } = usePanel()
  return <article className="ct-card" data-disabled={!waker.enabled || undefined}>
    <header className="ct-card-head">
      <Avatar name={waker.name} size="md" />
      <div className="ct-card-id">
        <div className="ct-card-name">{waker.name}{waker.fallback && <Tag lead>{t('workforceDefault')}</Tag>}</div>
        <div className="ct-card-role">{waker.role}</div>
      </div>
      <Chip tone={waker.enabled ? 'ok' : 'quiet'} label={waker.enabled ? '已启用' : '已停用'} plain />
    </header>
    {waker.brief && <p className="ct-card-brief">{waker.brief}</p>}
    <div className="ct-figure-row">
      <Figure value={waker.assigned} label={t('governance.assigned')} />
      <Figure value={waker.working} label={t('executingLabel')} />
      <Figure value={waker.model?.model ?? t('workforceDefault')} label="模型" />
    </div>
    <TagList label={t('workforceSkills')} items={waker.skills} />
    <TagList label={t('workforceTools')} items={waker.tools} max={3} />
    <TagList label={t('workforceMatch')} items={waker.match} />
    {waker.directory && <p className="ct-muted ct-mono" style={{ margin: 0, overflowWrap: 'anywhere' }}>{waker.directory}</p>}
    {!waker.executable && <p className="ct-note" data-tone="bad">{t('workforceNotExecutable')}</p>}
    <footer className="ct-card-foot">
      <Button size="sm" onClick={onEdit}>{t('workforceEdit')}</Button>
      {!waker.fallback && waker.executable && <Button size="sm" onClick={onDefault}>{t('workforceSetDefault')}</Button>}
      <span className="ct-spacer" />
      <ConfirmButton label={t('workforceDelete')} title={t('workforceDelete')} message={t('workforceDeleteConfirm', { name: waker.name })}
        onConfirm={onDelete} />
    </footer>
  </article>
}
function GroupCard({ group, onEdit, onDelete, onDefault }: {
  group: WorkforceView['groups'][number]; onEdit: () => void; onDelete: () => Promise<unknown>; onDefault: () => void
}) {
  const { t } = usePanel()
  return <article className="ct-card" data-disabled={!group.enabled || undefined}>
    <header className="ct-card-head">
      <Avatar name={group.name} size="md" />
      <div className="ct-card-id">
        <div className="ct-card-name">{group.name}{group.fallback && <Tag lead>{t('workforceDefault')}</Tag>}</div>
        <div className="ct-card-role">{group.leader ? `${t('workforceLeader')}：${group.leader.name} · ${group.leader.role}`
          : t('workforceMissingLeader')}</div>
      </div>
      <Chip tone={group.enabled ? 'ok' : 'quiet'} label={group.enabled ? '已启用' : '已停用'} plain />
    </header>
    {group.brief && <p className="ct-card-brief">{group.brief}</p>}
    <div className="ct-figure-row">
      <Figure value={group.members.length} label="Members" />
      <Figure value={group.assigned} label={t('governance.assigned')} />
      <Figure value={group.working} label={t('executingLabel')} />
    </div>
    <div className="ct-org">
      {group.members.map((member, index) => <span key={member.id} style={{ display: 'contents' }}>
        {index > 0 && <span className="ct-arrow">·</span>}
        <Tag lead={index === 0} mono={false}>{index === 0 ? `★ ${member.name}` : member.name}</Tag>
      </span>)}
    </div>
    <TagList label={t('workforceMatch')} items={group.match} />
    {group.directory && <p className="ct-muted ct-mono" style={{ margin: 0, overflowWrap: 'anywhere' }}>{group.directory}</p>}
    {!group.executable && <p className="ct-note" data-tone="bad">{t('workforceNotExecutable')}</p>}
    <footer className="ct-card-foot">
      <Button size="sm" onClick={onEdit}>{t('workforceEdit')}</Button>
      {!group.fallback && group.executable && <Button size="sm" onClick={onDefault}>{t('workforceSetDefault')}</Button>}
      <span className="ct-spacer" />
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
  const fillRoles = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await call('POST workforce/roles', { body: {} })
      await reload()
      notify(result.created.length
        ? t('workforceFillRolesDone', { count: result.created.length, seats: result.seats, names: result.created.join('、') })
        : t('workforceFillRolesIdle', { seats: result.seats }))
    } catch (failure) { notify(errorText(failure)) } finally { setBusy(false) }
  }
  const remove = async (target: 'wakers' | 'groups', id: string): Promise<void> => {
    try {
      if (target === 'wakers') await call('DELETE workforce/wakers/:id', { id })
      else await call('DELETE workforce/groups/:id', { id })
      await reload()
    } catch (failure) { notify(errorText(failure)) }
  }
  const noun = kind === 'wakers' ? '员工' : '员工群'
  return <div className="ct-page">
    <ConsoleHead title={t(kind === 'wakers' ? 'workforceWakers' : 'workforceGroups')}
      sub={t(kind === 'wakers' ? 'workforceWakersIntro' : 'workforceGroupsIntro')} side={<>
        {data && <Chip tone={data.team.available ? 'ok' : 'bad'} plain label={t(data.team.available ? 'workforceTeamReady' : 'workforceTeamOff')} />}
        {data?.fallback && <Chip tone="quiet" label={t('workforceFallback', { name: data.fallback.name })} plain />}
        {data?.fallback && <Button size="sm" disabled={busy} onClick={() => { void clearDefault() }}>{t('workforceClearDefault')}</Button>}
        {kind === 'wakers' && <Button size="sm" variant="outline" disabled={busy} onClick={() => { void fillRoles() }}>{t('workforceFillRoles')}</Button>}
        <Button variant="outline" icon={<Icon name="plus" />} disabled={busy}
          onClick={() => kind === 'wakers' ? setWaker({ open: true, form: blankWaker() })
            : setGroup({ open: true, form: blankGroup() })}>{t(kind === 'wakers' ? 'workforceNewWaker' : 'workforceNewGroup')}</Button>
      </>} />
    {kind === 'groups' && data && !data.team.available && <p className="ct-note" data-tone="bad">
      <Icon name="alert" size={13} /> {t('workforceTeamOffHint')}</p>}
    <LoadState error={error} loading={!data} />
    {data && <Block title={t(kind === 'wakers' ? 'workforceWakers' : 'workforceGroups')}
      count={kind === 'wakers' ? data.wakers.length : data.groups.length}
      hint={`每个${noun}一张卡：能派什么活、正在跑几张、绑了什么技能。`}>
      <p className="ct-muted" style={{ margin: 0 }}>{t('workforcePermissionHint')}</p>
      {kind === 'wakers' ? (data.wakers.length ? <div className="ct-cards">{data.wakers.map(item => <WakerCard key={item.id} waker={item}
        onEdit={() => setWaker({ open: true, editing: item.id, form: { name: item.name, role: item.role, brief: item.brief,
          instruction: item.instruction, directory: item.directory, skills: item.skills.join(', '), tools: item.tools.join(', '), memory: item.memory,
          model: item.model ? `${item.model.provider}/${item.model.model}` : '', match: item.match.join(', '), enabled: item.enabled } })}
        onDelete={() => remove('wakers', item.id)} onDefault={() => { void setDefault('waker', item.id) }} />)}</div>
        : <Empty icon="user" text={t('workforceNoWakers')} />) : (data.groups.length ? <div className="ct-cards">{data.groups.map(item => <GroupCard key={item.id} group={item}
        onEdit={() => setGroup({ open: true, editing: item.id, form: { name: item.name, brief: item.brief,
          leaderId: item.leader?.id ?? '', memberIds: item.members.filter(member => member.id !== item.leader?.id).map(member => member.id),
          instruction: item.instruction, directory: item.directory, match: item.match.join(', '), enabled: item.enabled } })}
        onDelete={() => remove('groups', item.id)} onDefault={() => { void setDefault('group', item.id) }} />)}</div>
        : <Empty icon="user" text={t('workforceNoGroups')} />)}
    </Block>}
    <WakerFormModal key={`waker-${waker.editing ?? 'new'}-${waker.open}`} open={waker.open} initial={waker.form} editing={waker.editing}
      onClose={() => setWaker(current => ({ ...current, open: false }))} onSaved={apply} />
    <GroupFormModal key={`group-${group.editing ?? 'new'}-${group.open}`} open={group.open} initial={group.form} editing={group.editing}
      wakers={data?.wakers ?? []} onClose={() => setGroup(current => ({ ...current, open: false }))} onSaved={apply} />
  </div>
}
