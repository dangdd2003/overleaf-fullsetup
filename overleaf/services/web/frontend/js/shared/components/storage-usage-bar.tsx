import classNames from 'classnames'

/** How much of a limit is used. The caller formats the labels. */
export default function StorageUsageBar({
  usedBytes,
  limitBytes,
  label,
  ariaLabel,
}: {
  usedBytes: number
  limitBytes: number
  label: string
  ariaLabel: string
}) {
  const percent = Math.min(100, Math.round((usedBytes / limitBytes) * 100))
  return (
    <div className="storage-usage">
      <div
        className="progress storage-usage-bar"
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={label}
      >
        <div
          className={classNames('progress-bar', {
            'storage-usage-high': percent >= 80 && percent < 100,
            'storage-usage-full': percent >= 100,
          })}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="storage-usage-label" aria-hidden="true">
        {label}
      </span>
    </div>
  )
}
