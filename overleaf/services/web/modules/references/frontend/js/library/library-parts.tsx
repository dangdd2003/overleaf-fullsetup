import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { AddMode, AddReferencesPrimaryButton } from './add-references'

export function LibrarySearch({
  value,
  onChange,
  label,
  placeholder = `${label}…`,
  size,
  inputRef,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
  size?: 'sm'
  inputRef?: React.Ref<HTMLInputElement>
}) {
  const { t } = useTranslation()
  return (
    <div className="bibtex-search" role="search">
      <OLFormControl
        type="text"
        value={value}
        onChange={event => onChange(event.target.value)}
        ref={inputRef}
        size={size}
        placeholder={placeholder}
        aria-label={label}
        prepend={<MaterialIcon type="search" />}
        append={
          value.length > 0 && (
            <button
              type="button"
              className="form-control-search-clear-btn"
              aria-label={t('clear_search')}
              onClick={() => onChange('')}
            >
              <MaterialIcon type="clear" />
            </button>
          )
        }
      />
    </div>
  )
}

export function EmptyLibrary({
  onChoose,
}: {
  onChoose: (mode: AddMode) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="library-empty-state">
      <img
        src="/img/website-redesign/stickers/library-empty-state.svg"
        alt=""
        width={560}
        height={360}
        className="library-empty-state-image"
        role="presentation"
      />
      <h2 className="library-empty-state-heading">
        {t('your_references_ready_to_use_anywhere')}
      </h2>
      <p className="library-empty-state-body">
        {t('add_references_to_library_once_and_insert_them_into_any_project')}
      </p>
      <AddReferencesPrimaryButton onChoose={onChoose} />
    </div>
  )
}

export function EmptyTrash() {
  const { t } = useTranslation()
  return (
    <div className="trash-empty-state">
      <div className="trash-empty-state-icon">
        <MaterialIcon type="delete" unfilled />
      </div>
      <h2 className="trash-empty-state-heading">{t('no_trashed_references')}</h2>
      <p className="trash-empty-state-body">
        {t('deleted_references_kept_in_trash_for_30_days')}
      </p>
    </div>
  )
}

/** The info icon next to the heading, linking to the Library docs. */
export function LibraryInfoLink() {
  const { t } = useTranslation()
  const label = t('library_has_just_been_released_click_to_learn_more')
  return (
    <OLTooltip
      id="library-release-tooltip"
      description={label}
      overlayProps={{ placement: 'bottom' }}
    >
      <a
        href="https://docs.overleaf.com/citing-and-references/library"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="visually-hidden">{label}</span>
        <MaterialIcon type="info" className="align-middle info-badge" />
      </a>
    </OLTooltip>
  )
}

export function NoResults({
  query,
  trashed,
  onClear,
}: {
  query: string
  trashed: boolean
  onClear: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="library-empty-state">
      <h2 className="library-empty-state-heading">
        {t('no_results_for_query', { query })}
      </h2>
      <p className="library-empty-state-body">
        {trashed
          ? t('try_a_different_term')
          : t('try_a_different_term_or_add_a_new_reference')}
      </p>
      <OLButton variant="secondary" onClick={onClear}>
        {t('clear_search_button')}
      </OLButton>
    </div>
  )
}
