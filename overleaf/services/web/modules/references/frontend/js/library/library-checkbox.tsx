import { useId } from 'react'
import classNames from 'classnames'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'

/** A checkbox with a 40px round click target around it. */
export default function LibraryCheckbox({
  checked,
  onChange,
  ariaLabel,
  className,
  disabled,
  inputRef,
}: {
  checked: boolean
  onChange: () => void
  ariaLabel: string
  className?: string
  disabled?: boolean
  inputRef?: React.MutableRefObject<HTMLInputElement | null>
}) {
  const id = useId()
  return (
    <div
      className={classNames('wide-target-checkbox', className)}
      // Cards open on click; ticking the box must not
      onClick={event => event.stopPropagation()}
    >
      <span className="wide-target-checkbox-box">
        <OLFormCheckbox
          id={id}
          autoComplete="off"
          aria-label={ariaLabel}
          checked={checked}
          disabled={disabled}
          inputRef={inputRef}
          onChange={onChange}
        />
        <label
          htmlFor={id}
          className="wide-target-checkbox-target"
          aria-hidden="true"
        />
      </span>
    </div>
  )
}
