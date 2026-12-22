import type { ReactNode } from 'react'

type SectionBlockProps = {
  title: string
  actions?: ReactNode
  className?: string
  children: ReactNode
}

/** Bordered section block used inside the top-level admin OLCard so cards are never nested. */
export default function SectionBlock({
  title,
  actions,
  className,
  children,
}: SectionBlockProps) {
  return (
    <section className={`border rounded p-3 ${className ?? ''}`}>
      <div className="d-flex justify-content-between align-items-center gap-2 flex-wrap mb-3">
        <h2 className="h5 my-0">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  )
}
