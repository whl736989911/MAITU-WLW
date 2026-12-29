import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { GripVertical } from 'lucide-react'
import { motion, Reorder, useDragControls } from 'motion/react'
import type { ReactNode } from 'react'
import { Button } from './ui/button'

type OrderItem = { id: string; name: string }
export function OrderList({ items, label, onCommit, action }: {
  items: OrderItem[]; label: string; onCommit: (ids: string[]) => void; action?: (item: OrderItem) => ReactNode
}) {
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items])
  const savedIds = useMemo(() => Array.from(byId.keys()), [byId])
  const [draft, setDraft] = useState<string[] | null>(null)
  const latestDrag = useRef<string[] | null>(null)
  const focusAfterMove = useRef<HTMLButtonElement | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const ids = draft ?? savedIds

  useLayoutEffect(() => {
    focusAfterMove.current?.focus()
    focusAfterMove.current = null
  }, [savedIds])

  function move(from: number, to: number, keyboardHandle?: HTMLButtonElement) {
    if (latestDrag.current || from === to || to < 0 || to >= ids.length) return
    const next = [...ids]
    const id = next[from]
    next.splice(from, 1)
    next.splice(to, 0, id)
    if (keyboardHandle) focusAfterMove.current = keyboardHandle
    setAnnouncement(`${byId.get(id)!.name}已移至第 ${to + 1} 位`)
    onCommit(next)
  }

  function moveWithKeyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (!direction) return
    event.preventDefault()
    move(index, index + direction, event.currentTarget)
  }

  function endDrag(event: MouseEvent | TouchEvent | PointerEvent) {
    const next = latestDrag.current
    if (!next) return
    latestDrag.current = null
    setDraft(null)
    if (event.type === 'pointerup' && next.some((id, index) => id !== savedIds[index])) onCommit(next)
  }

  return <>
    <motion.div layoutScroll className="scope-unit-order-scroll">
      <Reorder.Group as="ol" axis="y" className="scope-unit-order-list" aria-label={label} values={ids}
        onReorder={next => { latestDrag.current = next; setDraft(next) }}>
        {ids.map((id, index) => <OrderRow key={id} item={byId.get(id)!} action={action} first={index === 0}
          onKeyDown={event => moveWithKeyboard(event, index)} onPin={() => move(index, 0)} onDragEnd={endDrag}/>)}
      </Reorder.Group>
    </motion.div>
    <span role="status" className="sr-only">{announcement}</span>
  </>
}

function OrderRow({ item, first, onKeyDown, onPin, onDragEnd, action }: {
  item: OrderItem; action?: (item: OrderItem) => ReactNode; first: boolean; onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onPin: () => void; onDragEnd: (event: MouseEvent | TouchEvent | PointerEvent) => void;
}) {
  const drag = useDragControls()
  return <Reorder.Item value={item.id} dragListener={false} dragControls={drag} dragMomentum={false} onDragEnd={onDragEnd}
    whileDrag={{ backgroundColor: 'var(--card)', boxShadow: '0 3px 12px rgb(0 0 0 / 12%)' }}>
    <div className="scope-unit-order-row">
      <Button size="icon-sm" variant="ghost" className="scope-unit-order-handle" aria-label={`移动${item.name}`}
        aria-keyshortcuts="ArrowUp ArrowDown" title="拖动排序，或按方向键移动" onKeyDown={onKeyDown}
        onPointerDown={event => drag.start(event)}><GripVertical size={17} aria-hidden="true"/></Button>
      <span>{item.name}</span>
      {action ? action(item) : <Button size="sm" variant="ghost" disabled={first} aria-label={`置顶${item.name}`} onClick={onPin}>置顶</Button>}
    </div>
  </Reorder.Item>
}
