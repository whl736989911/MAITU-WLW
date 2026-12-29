import { CircleAlert, Wrench } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { SheetContent } from './ui/sheet'
import './incident-review-layout.css'

type ReviewFact = { label: string; value: ReactNode }

export function IncidentReviewSheet({ children, afterClose, wide }: { children: ReactNode; afterClose?: () => void; wide?: boolean }) {
  const width = wide ? 1040 : 760
  return <SheetContent drawerClassName="incident-review-drawer" drawerWidth={`min(${width}px, calc(100% - 72px))`} afterClose={afterClose}>{children}</SheetContent>
}

export function IncidentReviewSummary({ kind, device, states, facts }: {
  kind: 'alarm' | 'fault'; device: string; states: ReviewFact[]; facts: ReviewFact[]
}) {
  const Icon = kind === 'alarm' ? CircleAlert : Wrench
  return <div className="incident-review-summary">
    <div className="incident-review-device" data-kind={kind}>
      <span className="incident-review-icon"><Icon aria-hidden="true"/></span>
      <h2>{device}</h2>
    </div>
    <dl className="incident-review-states">{states.map(({ label, value }) => <div key={label}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>)}</dl>
    <dl className="incident-review-facts">{facts.map(({ label, value }) => <div key={label}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>)}</dl>
  </div>
}

export function IncidentReviewForm({ children, ...props }: Pick<ComponentProps<'form'>, 'children' | 'onSubmit'>) {
  return <form className="incident-review-form" {...props}>
    <h3>人工复核</h3>
    {children}
  </form>
}
