import { createContext, ReactNode, useContext } from 'react'
import { AdminSection } from '@/shared/components/admin-panel'
import OLCard from '@/shared/components/ol/ol-card'

type SectionCardProps = {
  title: string
  actions?: ReactNode
  className?: string
  children: ReactNode
}

// Use sections rather than nesting cards on the admin page.
export const NestedSectionContext = createContext(false)

// The native admin card (as in admin user management): title row, then the body
export default function SectionCard({
  title,
  actions,
  className,
  children,
}: SectionCardProps) {
  const nested = useContext(NestedSectionContext)

  if (nested) {
    return (
      <div className={className}>
        <AdminSection title={title} actions={actions}>
          {children}
        </AdminSection>
      </div>
    )
  }

  return (
    <OLCard className={className}>
      <div className="d-flex justify-content-between align-items-center gap-2 flex-wrap mb-3">
        <h2 className="h4 my-0">{title}</h2>
        {actions}
      </div>
      {children}
    </OLCard>
  )
}
