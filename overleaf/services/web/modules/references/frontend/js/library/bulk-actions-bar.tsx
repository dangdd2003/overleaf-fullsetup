import { ComponentProps, ReactNode, useEffect, useRef } from 'react'
import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import OLButton from '@/shared/components/ol/ol-button'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import LibraryCheckbox from './library-checkbox'

/** The bar above the list: select all, the count, and actions on the selection. */
export default function BulkActionsBar({
  checkedCount,
  totalCount,
  onCheckAll,
  onClear,
  children,
}: {
  checkedCount: number
  totalCount: number
  onCheckAll: () => void
  onClear: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const checkAllRef = useRef<HTMLInputElement | null>(null)
  const selected = checkedCount > 0
  const allChecked = totalCount > 0 && checkedCount === totalCount

  useEffect(() => {
    if (checkAllRef.current) {
      checkAllRef.current.indeterminate = selected && !allChecked
    }
  }, [selected, allChecked])

  return (
    <div
      className={classNames('bibtex-bulk-actions-bar', {
        'bibtex-bulk-actions-bar-selected': selected,
      })}
    >
      <LibraryCheckbox
        className="bibtex-bulk-actions-select-all"
        checked={allChecked}
        onChange={onCheckAll}
        inputRef={checkAllRef}
        ariaLabel={t('select_all_entries')}
        disabled={totalCount === 0}
      />
      <div className="bibtex-bulk-actions-count">
        {t('reference_count', { count: selected ? checkedCount : totalCount })}
      </div>
      {selected && children}
      {selected && (
        <OLIconButton
          icon="close"
          unfilled
          size="sm"
          variant="ghost"
          className="bibtex-bulk-actions-close"
          accessibilityLabel={t('clear_selection')}
          onClick={onClear}
        />
      )}
    </div>
  )
}

/** Delete and Download for the selected references. */
export function DeleteAndDownload({
  deleteProps,
  downloadProps,
}: {
  deleteProps: ComponentProps<typeof OLButton>
  downloadProps: ComponentProps<typeof OLButton>
}) {
  const { t } = useTranslation()
  return (
    <>
      <OLButton
        variant="ghost"
        size="sm"
        className="library-bulk-actions-delete-btn"
        aria-label={t('delete')}
        leadingIcon={<MaterialIcon type="delete" unfilled />}
        {...deleteProps}
      >
        <span className="bibtex-bulk-actions-btn-label">{t('delete')}</span>
      </OLButton>
      <OLButton
        variant="ghost"
        size="sm"
        className="library-bulk-actions-download-btn"
        aria-label={t('download')}
        leadingIcon="download"
        {...downloadProps}
      >
        <span className="bibtex-bulk-actions-btn-label">{t('download')}</span>
      </OLButton>
    </>
  )
}
