/** Layout kit for the console surfaces: one ruled block, one metric strip, one chip language across board, employees and governance. */
import type { ReactNode } from 'react'
import { Icon, type IconName } from './controls.tsx'

export type Tone = 'ok' | 'live' | 'bad' | 'plain' | 'quiet'

export function ConsoleHead({ title, sub, side }: { title: string; sub?: string; side?: ReactNode }) {
  return <div className="ct-head">
    <div className="ct-head-main"><h1 className="ct-title">{title}</h1>{sub && <p className="ct-sub">{sub}</p>}</div>
    {side && <div className="ct-head-side">{side}</div>}
  </div>
}

export function Block({ id, title, count, hint, side, actions, tone, flush, children }: {
  id?: string; title: ReactNode; count?: ReactNode; hint?: ReactNode; side?: ReactNode; actions?: ReactNode
  tone?: 'bad'; flush?: boolean; children: ReactNode
}) {
  return <section className="ct-block" id={id} data-tone={tone}>
    <header className="ct-block-head">
      <h2 className="ct-block-title">{title}</h2>
      {count !== undefined && <span className="ct-block-count">{count}</span>}
      {hint && <span className="ct-block-hint">{hint}</span>}
      {(side || actions) && <div className="ct-block-side">{side}{actions}</div>}
    </header>
    <div className="ct-block-body" data-flush={flush || undefined}>{children}</div>
  </section>
}

export function Metric({ value, label, note, active, onClick }: {
  value: ReactNode; label: ReactNode; note?: ReactNode; active?: boolean; onClick?: () => void
}) {
  const body = <>
    <span className="ct-metric-value">{value}</span>
    <span className="ct-metric-label">{label}</span>
    {note && <span className="ct-metric-note">{note}</span>}
  </>
  return onClick ? <button type="button" className="ct-metric" data-active={active || undefined} onClick={onClick}>{body}</button>
    : <div className="ct-metric">{body}</div>
}

export function Chip({ tone = 'plain', label, plain }: { tone?: Tone; label: ReactNode; plain?: boolean }) {
  return <span className="ct-chip" data-tone={tone} data-plain={plain || undefined}>{label}</span>
}

export function Tag({ children, mono, lead }: { children: ReactNode; mono?: boolean; lead?: boolean }) {
  return <span className="ct-tag" data-mono={mono || undefined} data-lead={lead || undefined}>{children}</span>
}

export function Empty({ icon, text }: { icon: IconName; text: string }) {
  return <div className="ct-empty"><Icon name={icon} size={20} /><span>{text}</span></div>
}

export function Meter({ value, max }: { value: number; max: number }) {
  const share = max > 0 ? Math.min(100, Math.round(value / max * 100)) : 0
  return <div className="ct-meter" role="presentation"><span style={{ width: `${share}%` }} /></div>
}

export function Avatar({ name, size }: { name: string; size?: 'md' }) {
  return <span className="ct-avatar" data-size={size} aria-hidden="true">{name.slice(0, 1).toLocaleUpperCase()}</span>
}

export function Figure({ value, label }: { value: ReactNode; label: ReactNode }) {
  return <div className="ct-figure"><div className="ct-figure-value">{value}</div><div className="ct-figure-label">{label}</div></div>
}
