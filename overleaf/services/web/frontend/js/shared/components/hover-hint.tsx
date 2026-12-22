import { cloneElement, useId, type ReactElement } from 'react'
import OLTooltip from './ol/ol-tooltip'

export default function HoverHint({
  description,
  disabled = false,
  block = false,
  children,
}: {
  description?: string
  disabled?: boolean
  block?: boolean
  children: ReactElement
}) {
  const id = useId()
  if (!description) return children

  return (
    <OLTooltip id={id} description={description}>
      {disabled ? (
        <span
          className={block ? 'd-block' : 'd-inline-block'}
          role="group"
          aria-label={children.props['aria-label']}
          aria-describedby={`${id}-reason`}
          tabIndex={0}
        >
          {cloneElement(children, {
            style: { ...children.props.style, pointerEvents: 'none' },
          })}
          <span id={`${id}-reason`} className="visually-hidden">
            {description}
          </span>
        </span>
      ) : (
        children
      )}
    </OLTooltip>
  )
}
