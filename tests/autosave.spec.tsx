// @vitest-environment jsdom
// Saving a Source's credentials as the fields are filled in, so the card needs no Save button.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutoSave } from '../src/client/draft.tsx'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Harness({ submit, when, value }: { submit: () => Promise<void>; when: boolean; value: unknown }) {
  useAutoSave(submit, when, value)
  return null
}

let root: ReturnType<typeof createRoot> | undefined

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { act(() => { root?.unmount() }); root = undefined; vi.useRealTimers() })

function mount(submit: () => Promise<void>, when: boolean, value: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root!.render(<Harness submit={submit} when={when} value={value} />) })
}

describe('Auto-saving a Source card', () => {
  it('saves once a filled-in field has been left alone for a second', async () => {
    const submit = vi.fn(async () => {})
    mount(submit, true, { appId: '1906301963' })
    await act(async () => { vi.advanceTimersByTime(900) })
    expect(submit).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('waits for the last edit instead of saving on every keystroke', async () => {
    const submit = vi.fn(async () => {})
    mount(submit, true, { secret: 'f' })
    await act(async () => { vi.advanceTimersByTime(600) })
    act(() => { root!.render(<Harness submit={submit} when value={{ secret: 'fX' }} />) })
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(submit).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(400) })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('leaves a card alone until something is edited, and stops waiting once the save starts', async () => {
    const submit = vi.fn(async () => {})
    mount(submit, false, { secret: 'f' })
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(submit).not.toHaveBeenCalled()
    act(() => { root!.render(<Harness submit={submit} when value={{ secret: 'fX' }} />) })
    act(() => { root!.render(<Harness submit={submit} when={false} value={{ secret: 'fX' }} />) })
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(submit).not.toHaveBeenCalled()
  })
})
