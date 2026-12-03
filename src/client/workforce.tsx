/** Digital employees (Wakers) and the groups that take tickets through Agent Teams, in one card language. */
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ApiError, usePoll, type WorkforceView } from './api.ts'
import type { ApiResponse } from '../app/api.ts'
import { Avatar, Block, Chip, ConsoleHead, Empty, Figure, Tag } from './console-kit.tsx'
import { Button, Icon, Input, Modal, Pill } from './controls.tsx'
import { usePanel } from './provider.tsx'
import type { ExecutionView } from './route.ts'
import { errorText } from './text.ts'
import type { DshSuperagentKey } from './locales.ts'
import { ConfirmButton, LoadState } from './widgets.tsx'

type WakerForm = { name: string; role: string; handle: string; brief: string; instruction: string; directory: string; skills: string
  tools: string; memory: string; model: string; match: string; enabled: boolean }
type GroupForm = { name: string; brief: string; leaderId: string; memberIds: string[]; instruction: string; directory: string
  match: string; enabled: boolean }
const blankWaker = (): WakerForm => ({ name: '', role: '', handle: '', brief: '', instruction: '', directory: '', skills: '', tools: '',
  memory: '', model: '', match: '', enabled: true })
const blankGroup = (): GroupForm => ({ name: '', brief: '', leaderId: '', memberIds: [], instruction: '', directory: '',
  match: '', enabled: true })
const list = (text: string): string[] => text.split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
const IMPORT_LIMIT_BYTES = 16 * 1024 * 1024
const IMPORT_SKIP = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '__MACOSX'])
const skillImportPath = (file: File): string | undefined => {
  const relative = file.webkitRelativePath || file.name
  const parts = relative.split('/')
  const path = parts.length > 1 ? parts.slice(1).join('/') : relative
  if (!path || path.split('/').some(part => IMPORT_SKIP.has(part) || part === '.DS_Store' || part === 'Thumbs.db')) return undefined
  return path
}
const fileBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}
const modelOf = (text: string): { provider: string; model: string } | undefined => {
  const trimmed = text.trim()
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  return { provider: trimmed.slice(0, slash).trim(), model: trimmed.slice(slash + 1).trim() }
}
/** Provider and model selects backed by the live model catalog, so an employee never has to spell a route by hand. */
function WakerModelField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const { t, call } = usePanel()
  const [catalog, setCatalog] = useState<ApiResponse<'GET models'>>()
  const [failure, setFailure] = useState<string>()
  useEffect(() => {
    let active = true
    call('GET models').then(next => { if (active) setCatalog(next) }, error => { if (active) setFailure(errorText(error)) })
    return () => { active = false }
  }, [call])
  const slash = value.indexOf('/')
  const provider = slash > 0 ? value.slice(0, slash) : ''
  const model = slash > 0 ? value.slice(slash + 1) : ''
  const groups = catalog?.groups ?? []
  const group = groups.find(item => item.id === provider)
  const models = group?.models ?? []
  const pickProvider = (next: string) => {
    if (!next) return onChange('')
    const picked = groups.find(item => item.id === next)
    const preferred = catalog?.default.provider === next ? catalog.default.model : undefined
    const first = preferred && picked?.models.some(item => item.id === preferred) ? preferred : picked?.models[0]?.id
    onChange(first ? `${next}/${first}` : next)
  }
  return <>
    <label className="ct-label"><span>{t('workforceModelVendor')}</span>
      <select className="dt-select" aria-label={t('workforceModelVendor')} value={provider} onChange={event => pickProvider(event.target.value)}>
        <option value="">{t('workforceModelInherit')}</option>
        {groups.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
        {provider && !group && <option value={provider}>{t('workforceModelCurrent', { name: provider })}</option>}
      </select></label>
    <label className="ct-label"><span>{t('modelName')}</span>
      <select className="dt-select" aria-label={t('modelName')} value={model} disabled={!provider}
        onChange={event => onChange(event.target.value ? `${provider}/${event.target.value}` : provider)}>
        <option value="">{provider ? t('workforceModelPick') : t('workforceModelFirst')}</option>
        {models.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
        {model && !models.some(item => item.id === model) && <option value={model}>{t('workforceModelCurrent', { name: model })}</option>}
      </select></label>
    <p className="ct-muted ct-span2" style={{ margin: 0 }}>
      {t('workforceModelHint')}{failure && ` ${t('workforceModelCatalogFailure', { error: failure })}`}
    </p>
  </>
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

type SkillItem = ApiResponse<'GET skills'>['skills'][number]
type SkillFilter = 'all' | 'selected' | 'project' | 'user'
const skillSourceKind = (source: string): Exclude<SkillFilter, 'all' | 'selected'> =>
  source.startsWith('project') ? 'project' : source.startsWith('user') ? 'user' : 'user'
const skillSourceLabel = (source: string): 'workforceSkillProject' | 'workforceSkillUser' | 'workforceSkillOther' =>
  source.startsWith('project') ? 'workforceSkillProject' : source.startsWith('user') ? 'workforceSkillUser' : 'workforceSkillOther'
const TOOL_GROUPS: { id: string; keys: string[]; label: DshSuperagentKey; hint: DshSuperagentKey }[] = [
  { id: 'read', keys: ['read', 'read_image', 'glob', 'grep', 'skill', 'todo_write'],
    label: 'workforceToolRead', hint: 'workforceToolReadHint' },
  { id: 'write', keys: ['write', 'edit'], label: 'workforceToolWrite', hint: 'workforceToolWriteHint' },
  { id: 'shell', keys: ['bash', 'pwsh', 'job_output', 'job_list', 'job_kill'],
    label: 'workforceToolShell', hint: 'workforceToolShellHint' },
  { id: 'network', keys: ['web_search', 'web_fetch', 'fetch_page'], label: 'workforceToolNetwork', hint: 'workforceToolNetworkHint' },
  { id: 'team', keys: ['subagent', 'send_message', 'list_agents', 'interrupt_agent', 'spawn_teammate',
    'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'wait_agent'],
    label: 'workforceToolTeam', hint: 'workforceToolTeamHint' },
  { id: 'memory', keys: ['orchestrator_memory', 'orchestrator_knowledge'],
    label: 'workforceToolMemory', hint: 'workforceToolMemoryHint' },
  { id: 'review', keys: ['orchestrator_review_submit'], label: 'workforceToolReview', hint: 'workforceToolReviewHint' },
]
const GROUP_TOOLS = new Set(TOOL_GROUPS.flatMap(group => group.keys))
type PermissionPresetView = WorkforceView['permissionPresets'][number]
type PresetOption = { id: string; name: string; description: string; tools: string[]; builtIn: boolean }
const BUILTIN_PRESETS = [
  { id: 'builtin:readonly', name: 'workforcePresetReadonly', description: 'workforcePresetReadonlyHint',
    tools: [...TOOL_GROUPS[0]!.keys, ...TOOL_GROUPS[5]!.keys] },
  { id: 'builtin:build', name: 'workforcePresetBuild', description: 'workforcePresetBuildHint',
    tools: [...TOOL_GROUPS[0]!.keys, ...TOOL_GROUPS[1]!.keys, ...TOOL_GROUPS[2]!.keys, ...TOOL_GROUPS[4]!.keys,
      ...TOOL_GROUPS[5]!.keys, ...TOOL_GROUPS[6]!.keys] },
  { id: 'builtin:research', name: 'workforcePresetResearch', description: 'workforcePresetResearchHint',
    tools: [...TOOL_GROUPS[0]!.keys, ...TOOL_GROUPS[3]!.keys, ...TOOL_GROUPS[5]!.keys] },
  { id: 'builtin:delivery', name: 'workforcePresetDelivery', description: 'workforcePresetDeliveryHint',
    tools: [...new Set(TOOL_GROUPS.flatMap(group => group.keys))] },
] satisfies { id: string; name: DshSuperagentKey; description: DshSuperagentKey; tools: string[] }[]
const DEFAULT_SCOPED_TOOLS = BUILTIN_PRESETS[1]!.tools
const sameTools = (left: string[], right: string[]): boolean =>
  [...left].sort().join('\u0000') === [...right].sort().join('\u0000')
const capabilitiesOf = (tools: string[]): DshSuperagentKey[] =>
  TOOL_GROUPS.filter(group => group.keys.some(key => tools.includes(key))).map(group => group.label)
const orderedTools = (tools: string[]): string[] => {
  const known = TOOL_GROUPS.flatMap(group => group.keys).filter(key => tools.includes(key))
  return [...known, ...tools.filter(tool => !GROUP_TOOLS.has(tool))]
}

function SkillPicker({ value, locked, onChange }: { value: string; locked: string[]; onChange: (next: string) => void }) {
  const { t, call, notify } = usePanel()
  const [catalog, setCatalog] = useState<ApiResponse<'GET skills'>>()
  const [failure, setFailure] = useState<string>()
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<SkillFilter>('all')
  const [activeName, setActiveName] = useState<string>()
  const [detail, setDetail] = useState<ApiResponse<'GET skills/:name'>>()
  const [detailFailure, setDetailFailure] = useState<string>()
  const upload = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let active = true
    call('GET skills').then(next => { if (active) setCatalog(next) }, error => { if (active) setFailure(errorText(error)) })
    return () => { active = false }
  }, [call])
  useEffect(() => {
    if (!open || !activeName) return
    let active = true
    setDetail(undefined)
    setDetailFailure(undefined)
    call('GET skills/:name', { name: activeName })
      .then(next => { if (active) setDetail(next) }, error => { if (active) setDetailFailure(errorText(error)) })
    return () => { active = false }
  }, [activeName, call, open])
  const selected = list(value)
  const lockedSet = new Set(locked)
  const chips = [...new Set([...selected, ...locked])]
  const add = (name: string) => {
    if (!selected.includes(name)) onChange([...selected, name].join(', '))
    setQuery('')
    setActiveName(name)
  }
  const remove = (name: string) => {
    if (!lockedSet.has(name)) onChange(selected.filter(item => item !== name).join(', '))
  }
  const keyword = query.trim().toLowerCase()
  const installed = catalog?.skills ?? []
  const known = new Set(installed.map(item => item.name))
  const visible = installed.filter(item => {
    if (filter === 'selected' && !chips.includes(item.name)) return false
    if (filter === 'project' && skillSourceKind(item.source) !== 'project') return false
    if (filter === 'user' && skillSourceKind(item.source) !== 'user') return false
    return !keyword || `${item.name} ${item.description} ${item.source}`.toLowerCase().includes(keyword)
  })
  const activeItem = installed.find(item => item.name === activeName)
  const manual = keyword && !known.has(keyword) && !chips.includes(keyword) && /^[a-z0-9][a-z0-9._-]*$/.test(keyword)
    ? keyword : undefined
  const toggleLibrary = () => {
    const next = !open
    setOpen(next)
    if (next && !activeName) setActiveName(chips[0] ?? visible[0]?.name)
  }
  const importFolder = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const picked = input.files
    if (!picked?.length) return
    const folder = picked[0]?.webkitRelativePath?.split('/')[0] || ''
    setImporting(true)
    try {
      const files: { path: string; content: string }[] = []
      let total = 0
      for (const file of Array.from(picked)) {
        const path = skillImportPath(file)
        if (!path) continue
        total += file.size
        if (total > IMPORT_LIMIT_BYTES) throw new Error(t('workforceSkillImportTooLarge', { max: IMPORT_LIMIT_BYTES / 1024 / 1024 }))
        files.push({ path, content: fileBase64(await file.arrayBuffer()) })
      }
      if (!files.length) throw new Error(t('workforceSkillImportEmpty'))
      const body = { folder, files }
      let result: ApiResponse<'POST skills/import'>
      try { result = await call('POST skills/import', { body }) }
      catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error
        const name = error.message.match(/"([^"]+)"/)?.[1] ?? folder
        if (!window.confirm(t('workforceSkillImportOverwrite', { name }))) return
        result = await call('POST skills/import', { body: { ...body, overwrite: true } })
      }
      setCatalog(result.catalog)
      setFailure(undefined)
      add(result.imported.name)
      setOpen(true)
      notify(t('workforceSkillImportDone', { name: result.imported.name, files: result.imported.files }))
    } catch (error) { notify(errorText(error)) }
    finally { setImporting(false); input.value = '' }
  }
  const filters: { id: SkillFilter; label: string }[] = [
    { id: 'all', label: t('workforceSkillAll') },
    { id: 'selected', label: `${t('workforceSkillSelected')} ${chips.length}` },
    { id: 'project', label: t('workforceSkillProject') },
    { id: 'user', label: t('workforceSkillUser') },
  ]
  return <div className="ct-skill-picker ct-span2">
    <div className="ct-skill-head">
      <div className="ct-skill-head-copy">
        <span className="ct-label-text">{t('workforceSkills')}</span>
        <p className="ct-muted">{t('workforceSkillHint', { count: installed.length })}</p>
      </div>
      <div className="ct-skill-head-actions">
        <Button size="sm" variant="outline" disabled={importing} onClick={() => upload.current?.click()}>
          {importing ? t('workforceSkillImporting') : t('workforceSkillImport')}
        </Button>
        <Button size="sm" variant={open ? 'primary' : 'outline'} onClick={toggleLibrary} aria-expanded={open}>
          {open ? t('workforceSkillCollapse') : t('workforceSkillBrowse', { count: installed.length })}
        </Button>
      </div>
    </div>
    <input ref={upload} type="file" multiple aria-label={t('workforceSkillImport')} style={{ display: 'none' }}
      {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={importFolder} />
    <div className="ct-skill-chips">
      {chips.length ? chips.map(name => <span key={name} className="ct-skill-chip" data-locked={lockedSet.has(name) || undefined}>
        <span className="ct-skill-chip-name">{name}</span>
        {lockedSet.has(name) ? <span className="ct-skill-lock" title={t('workforceSkillLocked')}>🔒</span>
          : <button type="button" className="ct-skill-remove" title={t('workforceSkillRemove')}
            aria-label={t('workforceSkillRemove', { name })} onClick={() => remove(name)}>×</button>}
      </span>) : <span className="ct-muted">{t('workforceSkillEmpty')}</span>}
    </div>
    {open && <div className="ct-skill-browser">
      <section className="ct-skill-browser-list" aria-label={t('workforceSkills')}>
        <Input value={query} placeholder={t('workforceSkillSearch')} onChange={event => setQuery(event.target.value)} />
        <div className="ct-skill-filters" role="group" aria-label={t('workforceSkills')}>
          {filters.map(item => <button type="button" key={item.id} className="ct-skill-filter"
            aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>)}
        </div>
        <p className="ct-skill-count">{t('workforceSkillShowing', { shown: visible.length, total: installed.length })}</p>
        <div className="ct-skill-list" role="listbox" aria-label={t('workforceSkills')}>
          {visible.map(item => <button type="button" role="option" key={item.name} className="ct-skill-row"
            data-active={activeName === item.name || undefined} aria-selected={activeName === item.name}
            onClick={() => setActiveName(item.name)}>
            <span className="ct-skill-row-head">
              <span className="ct-skill-option-name">{item.name}</span>
              {chips.includes(item.name) && <span className="ct-skill-state">{lockedSet.has(item.name)
                ? t('workforceSkillForced') : t('workforceSkillInUse')}</span>}
            </span>
            <span className="ct-skill-row-source">{t(skillSourceLabel(item.source))} · {item.source}</span>
            <span className="ct-skill-option-desc">{item.description}</span>
          </button>)}
          {manual && <button type="button" role="option" aria-selected={false} className="ct-skill-row"
            onClick={() => add(manual)}>
            <span className="ct-skill-row-head"><span className="ct-skill-option-name">{t('workforceSkillManual', { name: manual })}</span></span>
            <span className="ct-skill-row-source">{t('workforceSkillOther')}</span>
          </button>}
          {!visible.length && !manual && <p className="ct-skill-empty">{t('workforceSkillNoMatch')}</p>}
        </div>
      </section>
      <aside className="ct-skill-detail" aria-live="polite">
        {activeItem ? <>
          <header className="ct-skill-detail-head">
            <div>
              <h3>{activeItem.name}</h3>
              <p>{t(skillSourceLabel(activeItem.source))} · {activeItem.source}</p>
            </div>
            {lockedSet.has(activeItem.name) ? <span className="ct-skill-state">{t('workforceSkillForced')}</span>
              : chips.includes(activeItem.name) ? <span className="ct-skill-state">{t('workforceSkillInUse')}</span>
                : <Button size="sm" variant="primary" onClick={() => add(activeItem.name)}>{t('workforceSkillAdd')}</Button>}
          </header>
          <section className="ct-skill-detail-section">
            <h4>{t('workforceSkillDescription')}</h4>
            <p className="ct-skill-detail-text">{activeItem.description}</p>
          </section>
          <section className="ct-skill-detail-section">
            <h4>{t('workforceSkillBody')}</h4>
            {detailFailure ? <p className="ct-muted">{detailFailure}</p>
              : detail ? <>
                <pre className="ct-skill-body">{detail.body}</pre>
                {detail.files.length > 0 && <div className="ct-skill-badges">
                  {detail.files.map(file => <span key={file} className="ct-skill-badge ct-mono">{file}</span>)}
                </div>}
              </> : <p className="ct-muted">{t('workforceSkillLoading')}</p>}
          </section>
          <section className="ct-skill-detail-section">
            <h4>{t('workforceSkillCall')}</h4>
            <div className="ct-skill-badges">
              <span className="ct-skill-badge">{activeItem.modelInvocable ? t('workforceSkillModelAuto') : t('workforceSkillModelManual')}</span>
              <span className="ct-skill-badge">{activeItem.userInvocable ? t('workforceSkillUserYes') : t('workforceSkillUserNo')}</span>
            </div>
          </section>
          <section className="ct-skill-detail-section">
            <h4>{t('workforceSkillTools')}</h4>
            {activeItem.tools?.length
              ? <div className="ct-skill-badges">{activeItem.tools.map(tool => <span key={tool} className="ct-skill-badge ct-mono">{tool}</span>)}</div>
              : <p className="ct-muted">{t('workforceSkillToolsNone')}</p>}
          </section>
          <p className="ct-skill-security">{t('workforceSkillSecurity')}</p>
        </> : <div className="ct-skill-detail-empty">
          <strong>{t('workforceSkillPick')}</strong>
          <span>{t('workforceSkillHint', { count: installed.length })}</span>
        </div>}
      </aside>
    </div>}
    {failure && <p className="ct-muted" style={{ margin: 0 }}>{t('workforceSkillCatalogFailure', { error: failure })}</p>}
  </div>
}

function ToolScopeField({ value, scopeMode, onMode, onChange, presets, onPresetsChanged }: {
  value: string; scopeMode: 'inherit' | 'scoped'; onMode: (next: 'inherit' | 'scoped') => void; onChange: (next: string) => void
  presets: PermissionPresetView[]; onPresetsChanged: () => void
}) {
  const { t, call, notify } = usePanel()
  const [extra, setExtra] = useState<PermissionPresetView[]>()
  const [builderOpen, setBuilderOpen] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftTools, setDraftTools] = useState<string[]>([])
  const [expandedGroup, setExpandedGroup] = useState<string>()
  const [busy, setBusy] = useState(false)
  const tools = list(value)
  const saved = extra ?? presets
  const options: PresetOption[] = [
    ...BUILTIN_PRESETS.map(item => ({ ...item, name: t(item.name), description: t(item.description), builtIn: true })),
    ...saved.map(item => ({ ...item, builtIn: false })),
  ]
  const selected = options.find(item => sameTools(item.tools, tools))
  const extraTools = tools.filter(tool => !GROUP_TOOLS.has(tool))
  const count = tools.length
  const openBuilder = (seed?: string[], name = '') => {
    setDraftName(name)
    setDraftDescription('')
    setDraftTools(orderedTools(seed ?? tools))
    setExpandedGroup(undefined)
    setBuilderOpen(true)
  }
  const toggleDraftTool = (tool: string) => {
    setDraftTools(current => current.includes(tool) ? current.filter(item => item !== tool)
      : orderedTools([...current, tool]))
  }
  const toggleDraftGroup = (group: typeof TOOL_GROUPS[number]) => {
    const on = group.keys.every(key => draftTools.includes(key))
    setDraftTools(current => on ? current.filter(tool => !group.keys.includes(tool))
      : orderedTools([...current, ...group.keys]))
  }
  const savePreset = async () => {
    setBusy(true)
    try {
      const result = await call('POST workforce/permissions', { body: {
        draft: { name: draftName.trim(), description: draftDescription.trim(), tools: orderedTools(draftTools) } } })
      setExtra(result.presets)
      onChange(result.preset.tools.join(', '))
      setBuilderOpen(false)
      onPresetsChanged()
      notify(t('workforcePermissionSaved', { name: result.preset.name }))
    } catch (error) { notify(errorText(error)) } finally { setBusy(false) }
  }
  const removePreset = async (preset: PermissionPresetView) => {
    if (!window.confirm(t('workforcePermissionDeleteConfirm', { name: preset.name }))) return
    setBusy(true)
    try {
      const result = await call('DELETE workforce/permissions/:id', { id: preset.id })
      setExtra(result.presets)
      onPresetsChanged()
      notify(t('workforcePermissionDeleted', { name: preset.name }))
    } catch (error) { notify(errorText(error)) } finally { setBusy(false) }
  }
  const selectedName = selected ? selected.name : t('workforcePermissionCustom')
  return <div className="ct-tool-scope ct-span2">
    <div className="ct-form-section-head">
      <h3>{t('workforceTools')}</h3>
      <p>{t('workforcePermissionHint')}</p>
    </div>
    <div className="ct-scope-modes">
      <label className="ct-scope-option" data-active={scopeMode === 'inherit' || undefined}>
        <input type="radio" name="waker-tool-scope" checked={scopeMode === 'inherit'} onChange={() => onMode('inherit')} />
        <span><strong>{t('workforceToolInherit')}</strong><small>{t('workforceToolInheritHint')}</small></span>
      </label>
      <label className="ct-scope-option" data-active={scopeMode === 'scoped' || undefined}>
        <input type="radio" name="waker-tool-scope" checked={scopeMode === 'scoped'} onChange={() => onMode('scoped')} />
        <span><strong>{t('workforcePermissionUse')}</strong><small>{t('workforcePermissionUseHint')}</small></span>
      </label>
    </div>
    {scopeMode === 'scoped' && <>
      <div className="ct-preset-head">
        <span className="ct-preset-head-title">{t('workforcePermissionPresets')}</span>
        <span className="ct-tool-count">{t('workforceToolCount', { count })}</span>
      </div>
      <div className="ct-preset-grid">
        {options.map(preset => <button type="button" key={preset.id} className="ct-preset-card"
          data-active={selected?.id === preset.id || undefined} aria-pressed={selected?.id === preset.id}
          onClick={() => onChange(preset.tools.join(', '))}>
          <span className="ct-preset-card-head">
            <strong>{preset.name}</strong>
            {preset.builtIn
              ? <span className="ct-preset-badge">{t('workforcePermissionBuiltin')}</span>
              : <span className="ct-preset-badge" data-custom>{t('workforcePermissionMine')}</span>}
          </span>
          <span className="ct-preset-desc">{preset.description}</span>
          <span className="ct-preset-meta">{t('workforceToolCount', { count: preset.tools.length })}</span>
          <span className="ct-preset-caps">{capabilitiesOf(preset.tools).map(label => <span key={label}>{t(label)}</span>)}</span>
        </button>)}
        {tools.length > 0 && !selected && <div className="ct-preset-card" data-active aria-current="true">
          <span className="ct-preset-card-head"><strong>{t('workforcePermissionCustom')}</strong>
            <span className="ct-preset-badge" data-custom>{t('workforcePermissionUnnamed')}</span></span>
          <span className="ct-preset-desc">{t('workforcePermissionCustomHint')}</span>
          <span className="ct-preset-meta">{t('workforceToolCount', { count })}</span>
          <span className="ct-preset-caps">{capabilitiesOf(tools).map(label => <span key={label}>{t(label)}</span>)}</span>
        </div>}
        <button type="button" className="ct-preset-card ct-preset-new" onClick={() => openBuilder()}>
          <span className="ct-preset-new-icon">+</span>
          <strong>{t('workforcePermissionCreate')}</strong>
          <span className="ct-preset-desc">{t('workforcePermissionCreateHint')}</span>
        </button>
      </div>
      <div className="ct-preset-actions">
        {selected && <span className="ct-preset-selected">{t('workforcePermissionSelected', { name: selectedName })}</span>}
        <span className="ct-spacer" />
        {tools.length > 0 && <Button size="sm" variant="outline" disabled={busy}
          onClick={() => openBuilder(tools, selected ? `${selectedName} · 调整` : '')}>{t('workforcePermissionCopy')}</Button>}
        {selected && !selected.builtIn && <Button size="sm" variant="outline" disabled={busy}
          onClick={() => { const preset = saved.find(item => item.id === selected.id); if (preset) void removePreset(preset) }}>
          {t('workforcePermissionDelete')}</Button>}
      </div>
      {!builderOpen && tools.length > 0 && <details className="ct-tool-advanced">
        <summary>{t('workforcePermissionAdvanced')}</summary>
        <div className="ct-tool-grid">
          {TOOL_GROUPS.map(group => {
            const on = group.keys.every(key => tools.includes(key))
            return <label key={group.id} className="ct-tool-group" data-checked={on || undefined}>
              <input type="checkbox" checked={on} onChange={() => {
                const kept = tools.filter(tool => !group.keys.includes(tool))
                onChange([...kept, ...(on ? [] : group.keys)].join(', '))
              }} />
              <span className="ct-tool-group-copy">
                <strong>{t(group.label)}</strong>
                <small>{t(group.hint)}</small>
                <span className="ct-tool-group-keys ct-mono">{group.keys.join(', ')}</span>
              </span>
            </label>
          })}
        </div>
        <label className="ct-label ct-tool-extra"><span>{t('workforceToolExtra')}</span>
          <Input className="dt-mono" value={extraTools.join(', ')} placeholder={t('workforceToolExtraPlaceholder')}
            onChange={event => onChange([...tools.filter(tool => GROUP_TOOLS.has(tool)), ...list(event.target.value)].join(', '))} />
        </label>
      </details>}
      {builderOpen && <div className="ct-preset-builder">
        <div className="ct-form-section-head">
          <h3>{t('workforcePermissionBuilderTitle')}</h3>
          <p>{t('workforcePermissionBuilderHint')}</p>
        </div>
        <div className="ct-preset-builder-fields">
          <label className="ct-label"><span>{t('workforcePermissionName')}<small>{t('workforcePermissionNameHint')}</small></span>
            <Input value={draftName} maxLength={40} placeholder={t('workforcePermissionNamePlaceholder')}
              onChange={event => setDraftName(event.target.value)} /></label>
          <label className="ct-label"><span>{t('workforcePermissionDescription')}<small>{t('workforcePermissionDescriptionHint')}</small></span>
            <Input value={draftDescription} maxLength={160} placeholder={t('workforcePermissionDescriptionPlaceholder')}
              onChange={event => setDraftDescription(event.target.value)} /></label>
        </div>
        <div className="ct-preset-builder-bar">
          <span>{t('workforceToolCount', { count: draftTools.length })}</span>
          <span className="ct-spacer" />
          <Button size="sm" variant="outline" onClick={() => setDraftTools([...new Set(TOOL_GROUPS.flatMap(group => group.keys))])}>
            {t('workforcePermissionSelectAll')}</Button>
          <Button size="sm" variant="outline" onClick={() => setDraftTools([])}>{t('workforcePermissionClear')}</Button>
        </div>
        <div className="ct-tool-grid ct-tool-grid-detail">
          {TOOL_GROUPS.map(group => {
            const on = group.keys.every(key => draftTools.includes(key))
            const partial = !on && group.keys.some(key => draftTools.includes(key))
            const open = expandedGroup === group.id
            return <div key={group.id} className="ct-tool-group" data-checked={on || undefined} data-partial={partial || undefined}>
              <input type="checkbox" checked={on} aria-label={t(group.label)} onChange={() => toggleDraftGroup(group)} />
              <span className="ct-tool-group-copy">
                <strong>{t(group.label)}</strong>
                <small>{t(group.hint)}</small>
                <button type="button" className="ct-tool-expand" aria-expanded={open}
                  onClick={() => setExpandedGroup(open ? undefined : group.id)}>
                  {open ? t('workforcePermissionCollapseTools') : t('workforcePermissionExpandTools', { count: group.keys.length })}
                </button>
                {open && <span className="ct-tool-checklist">
                  {group.keys.map(key => <label key={key} className="ct-tool-check">
                    <input type="checkbox" checked={draftTools.includes(key)} onChange={() => toggleDraftTool(key)} />
                    <span className="ct-mono">{key}</span>
                  </label>)}
                </span>}
              </span>
            </div>
          })}
        </div>
        <label className="ct-label"><span>{t('workforceToolExtra')}<small>{t('workforceToolExtraHint')}</small></span>
          <Input className="dt-mono" value={draftTools.filter(tool => !GROUP_TOOLS.has(tool)).join(', ')}
            placeholder={t('workforceToolExtraPlaceholder')}
            onChange={event => setDraftTools(orderedTools([
              ...draftTools.filter(tool => GROUP_TOOLS.has(tool)),
              ...list(event.target.value),
            ]))} /></label>
        <div className="ct-preset-builder-actions">
          <Button onClick={() => setBuilderOpen(false)} disabled={busy}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy || !draftName.trim() || draftTools.length === 0}
            onClick={() => { void savePreset() }}>{t('workforcePermissionSave')}</Button>
        </div>
      </div>}
      {!count && !builderOpen && <p className="ct-note" data-tone="bad">{t('workforceToolEmpty')}</p>}
      <p className="ct-note">{t('workforcePermissionBoundary')}</p>
    </>}
  </div>
}

function WakerFormModal({ open, initial, editing, locked, presets, onPresetsChanged, onClose, onSaved }: {
  open: boolean; initial: WakerForm; editing: string | undefined; locked: string[]; presets: PermissionPresetView[]
  onPresetsChanged: () => void; onClose: () => void; onSaved: (value: WorkforceView) => void
}) {
  const { t, call, notify } = usePanel()
  const [form, setForm] = useState<WakerForm>(initial)
  const [scopeMode, setScopeMode] = useState<'inherit' | 'scoped'>(initial.tools.trim() ? 'scoped' : 'inherit')
  const [busy, setBusy] = useState(false)
  const edit = (next: Partial<WakerForm>) => setForm(current => ({ ...current, ...next }))
  const changeScopeMode = (next: 'inherit' | 'scoped') => {
    setScopeMode(next)
    if (next === 'inherit') edit({ tools: '' })
    else if (!list(form.tools).length) edit({ tools: DEFAULT_SCOPED_TOOLS.join(', ') })
  }
  const invalidScope = scopeMode === 'scoped' && !list(form.tools).length
  const save = async () => {
    setBusy(true)
    try {
      const value = await call('POST workforce/wakers', { body: { ...editing ? { id: editing } : {},
        draft: { name: form.name, role: form.role, ...(form.handle.trim() ? { handle: form.handle.trim() } : {}),
          brief: form.brief, instruction: form.instruction, directory: form.directory,
          skills: list(form.skills), ...(form.skills !== initial.skills ? { skillsCustom: true } : {}),
          tools: list(form.tools), memory: form.memory, match: list(form.match), enabled: form.enabled,
          ...(modelOf(form.model) ? { model: modelOf(form.model)! } : {}) } } })
      onSaved(value)
      onClose()
    } catch (error) { notify(errorText(error)) } finally { setBusy(false) }
  }
  return <Modal open={open} onClose={onClose} title={t(editing ? 'workforceEditWaker' : 'workforceNewWaker')} closeLabel={t('close')}
    description={t('workforceWakerFormHint')} className="dt-waker-modal"
    footer={<><Button onClick={onClose}>{t('cancel')}</Button><Button variant="primary"
      disabled={busy || !form.name.trim() || !form.role.trim() || invalidScope}
      onClick={() => { void save() }}>{t('save')}</Button></>}>
    <div className="ct-waker-form">
      <section className="ct-form-section">
        <div className="ct-form-section-head">
          <h3>{t('workforceBasics')}</h3>
          <p>{t('workforceBasicsHint')}</p>
        </div>
        <div className="ct-form-grid">
          <label className="ct-label"><span>{t('workforceName')}<small>{t('workforceNameHint')}</small></span>
            <Input value={form.name} maxLength={40} placeholder={t('workforceNamePlaceholder')}
              onChange={event => edit({ name: event.target.value })} /></label>
          <label className="ct-label"><span>{t('workforceRole')}<small>{t('workforceRoleHint')}</small></span>
            <Input value={form.role} maxLength={40} placeholder={t('workforceRolePlaceholder')}
              onChange={event => edit({ role: event.target.value })} /></label>
          <label className="ct-label ct-span2"><span>{t('workforceHandle')}<small>{t('workforceHandleHint')}</small></span>
            <Input value={form.handle} maxLength={40} placeholder={t('workforceHandlePlaceholder')}
              spellCheck={false} onChange={event => edit({ handle: event.target.value })} /></label>
          <label className="ct-label ct-span2"><span>{t('workforceBrief')}<small>{t('workforceBriefHint')}</small></span>
            <Input value={form.brief} maxLength={160} placeholder={t('workforceBriefPlaceholder')}
              onChange={event => edit({ brief: event.target.value })} /></label>
          <label className="ct-label ct-span2"><span>{t('workforceInstruction')}<small>{t('workforceInstructionHint')}</small></span>
            <textarea className="dt-textarea" rows={4} maxLength={4000} value={form.instruction}
              placeholder={t('workforceInstructionPlaceholder')} onChange={event => edit({ instruction: event.target.value })} /></label>
        </div>
      </section>
      <section className="ct-form-section">
        <SkillPicker value={form.skills} locked={locked} onChange={skills => edit({ skills })} />
        <ToolScopeField value={form.tools} scopeMode={scopeMode} onMode={changeScopeMode}
          presets={presets} onPresetsChanged={onPresetsChanged}
          onChange={tools => edit({ tools })} />
      </section>
      <section className="ct-form-section">
        <div className="ct-form-section-head">
          <h3>{t('workforceRuntime')}</h3>
          <p>{t('workforceRuntimeHint')}</p>
        </div>
        <div className="ct-form-grid">
          <WakerModelField value={form.model} onChange={model => edit({ model })} />
          <label className="ct-label"><span>{t('workforceMatch')}</span><Input value={form.match}
            placeholder={t('workforceMatchPlaceholder')} onChange={event => edit({ match: event.target.value })} /></label>
          <label className="ct-label ct-span2"><span>{t('workforceDirectory')}</span><Input className="dt-mono" value={form.directory}
            placeholder={t('workforceDirectoryPlaceholder')} spellCheck={false}
            onChange={event => edit({ directory: event.target.value })} /></label>
          <label className="ct-label ct-span2"><span>{t('workforceMemory')}</span><textarea className="dt-textarea" rows={3} maxLength={4000}
            value={form.memory} placeholder={t('workforceMemoryPlaceholder')}
            onChange={event => edit({ memory: event.target.value })} /></label>
        </div>
        <label className="ct-check"><input type="checkbox" checked={form.enabled}
          onChange={event => edit({ enabled: event.target.checked })} /><span>{t('workforceEnabled')}</span></label>
      </section>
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
        <div className="ct-card-role">{waker.role}{waker.handle && waker.handle !== waker.name && <span className="ct-muted"> · {t('workforceHandle')}: {waker.handle}</span>}</div>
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
  const lockedSkills = waker.editing
    ? (() => { const profile = data?.wakers.find(item => item.id === waker.editing)?.roleProfile
        return profile ? [...profile.gateSkills, ...profile.flowSkills] : [] })()
    : []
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
        onEdit={() => setWaker({ open: true, editing: item.id, form: { name: item.name, role: item.role, handle: item.handle, brief: item.brief,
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
      locked={lockedSkills} presets={data?.permissionPresets ?? []} onPresetsChanged={() => { void reload() }}
      onClose={() => setWaker(current => ({ ...current, open: false }))} onSaved={apply} />
    <GroupFormModal key={`group-${group.editing ?? 'new'}-${group.open}`} open={group.open} initial={group.form} editing={group.editing}
      wakers={data?.wakers ?? []} onClose={() => setGroup(current => ({ ...current, open: false }))} onSaved={apply} />
  </div>
}
