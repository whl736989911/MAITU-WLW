import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'

const entrySelector = 'button[data-review-entry]:not(:disabled)'
type Anchor = { context: string; key: string; index: number; top: number }

export function useReviewListReturn(context: string, ready: boolean) {
  const area = useRef<HTMLDivElement>(null)
  const anchor = useRef<Anchor | null>(null)
  const [returning, setReturning] = useState<Anchor | null>(null)

  function remember(event: MouseEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(entrySelector) : null
    if (!target?.dataset.reviewEntry || !event.currentTarget.contains(target)) return
    const entries = [...event.currentTarget.querySelectorAll(entrySelector)]
    anchor.current = { context, key: target.dataset.reviewEntry, index: entries.indexOf(target), top: target.getBoundingClientRect().top }
    setReturning(null)
  }

  function restore() {
    if (anchor.current) setReturning(anchor.current)
    anchor.current = null
  }

  useLayoutEffect(() => {
    if (!returning) return
    if (returning.context !== context) { setReturning(null); return }
    if (!ready) return
    // Tabs can switch their visible panel in a layout update issued by the same commit.
    const frame = requestAnimationFrame(() => {
      const list = area.current
      if (!list) return
      setReturning(null)
      const entries = [...list.querySelectorAll<HTMLButtonElement>(entrySelector)]
      const target = entries.find(entry => entry.dataset.reviewEntry === returning.key) ?? entries[Math.min(returning.index, entries.length - 1)] ?? list
      target.focus({ preventScroll: true })
      const delta = target.getBoundingClientRect().top - returning.top
      if (Math.abs(delta) < 1) return
      let container = target.parentElement
      while (container && !(container.scrollHeight > container.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(container).overflowY))) container = container.parentElement
      const scroller = container ?? document.scrollingElement
      if (scroller) scroller.scrollTop += delta
    })
    return () => cancelAnimationFrame(frame)
  }, [context, ready, returning])
  return { listProps: { ref: area, tabIndex: -1, onClickCapture: remember }, restore }
}
