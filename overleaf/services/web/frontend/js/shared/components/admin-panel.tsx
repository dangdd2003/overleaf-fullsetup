import '../../../stylesheets/components/admin-panel.scss'
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classnames from 'classnames'
import MaterialIcon from '@/shared/components/material-icon'
import Pagination from '@/shared/components/pagination'
import OLTable, { TableContainer } from '@/shared/components/ol/ol-table'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import {
  OLDropdown,
  OLDropdownDivider,
  OLDropdownItem,
  OLDropdownMenu,
  OLDropdownToggle,
} from '@/shared/components/ol/ol-dropdown-menu'

// Shared parts of every admin list. Each list keeps its own data and
// actions; these only give them one look.

export type SortOrder = 'asc' | 'desc'

// ---- table ----

export function AdminTable({
  loading = false,
  label,
  className,
  children,
}: {
  loading?: boolean
  label?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={classnames('admin-panel-table-wrapper', {
        'admin-panel-loading': loading,
      })}
      aria-busy={loading || undefined}
    >
      <TableContainer bordered responsive>
        <OLTable
          container={false}
          className={classnames('admin-panel-table', className)}
          aria-label={label}
        >
          {children}
        </OLTable>
      </TableContainer>
    </div>
  )
}

export function EmptyRow({
  colSpan,
  children,
}: {
  colSpan: number
  children: ReactNode
}) {
  return (
    <tr>
      <td colSpan={colSpan} className="admin-panel-empty">
        {children}
      </td>
    </tr>
  )
}

// Move interactive controls rather than rendering two copies with the same ID.
export function useCompactTable() {
  const [media] = useState(() => window.matchMedia('(max-width: 767.98px)'))
  const [compact, setCompact] = useState(media.matches)
  useEffect(() => {
    const update = () => setCompact(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [media])
  return compact
}

// ---- headers ----

type SortButtonProps = {
  label: string
  active: boolean
  order: SortOrder
  onSort: () => void
}

export function SortButton({ label, active, order, onSort }: SortButtonProps) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      className="admin-panel-sort"
      aria-label={
        active
          ? t('reverse_x_sort_order', 'Reverse __x__ sort order', {
              x: label,
            })
          : t('sort_by_x', 'Sort by __x__', { x: label })
      }
      onClick={onSort}
    >
      <span>{label}</span>
      {active ? (
        <MaterialIcon
          type={order === 'asc' ? 'arrow_upward_alt' : 'arrow_downward_alt'}
        />
      ) : null}
    </button>
  )
}

export function SortHeader({
  className,
  ...sort
}: SortButtonProps & { className?: string }) {
  return (
    <th
      scope="col"
      className={className}
      aria-sort={sort.active ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <SortButton {...sort} />
    </th>
  )
}

export type FilterOption = {
  value: string
  label: string
  count?: number
  // explained in a tooltip beside the option
  help?: string
  indented?: boolean
  separated?: boolean
}

// core's ghost dropdown: the chosen option is ticked, counts on the right
export function FilterDropdown({
  id,
  toggleText,
  active = false,
  options,
  value,
  onChange,
  align,
  drop,
  size,
  disabled,
}: {
  id: string
  toggleText: string
  active?: boolean
  options: FilterOption[]
  value: string
  onChange: (value: string) => void
  align?: 'start' | 'end'
  drop?: 'up' | 'down'
  size?: 'sm'
  disabled?: boolean
}) {
  return (
    <OLDropdown align={align} drop={drop}>
      <OLDropdownToggle
        id={id}
        variant="ghost"
        size={size}
        disabled={disabled}
        className={classnames(
          'd-inline-flex align-items-center gap-1 no-default-caret admin-panel-filter-toggle',
          { active }
        )}
      >
        <span>{toggleText}</span>
        <MaterialIcon type="keyboard_arrow_down" />
      </OLDropdownToggle>
      {/* fixed, so a scrolling table panel does not cut the menu off */}
      <OLDropdownMenu
        className="admin-panel-menu"
        aria-labelledby={id}
        flip
        renderOnMount
        popperConfig={{ strategy: 'fixed' }}
      >
        {options.map(option => (
          <Fragment key={option.value}>
            {option.separated ? <OLDropdownDivider /> : null}
            <OLDropdownItem
              as="button"
              className={classnames({
                'admin-panel-filter-indented': option.indented,
              })}
              active={option.value === value}
              aria-current={option.value === value}
              leadingIcon={
                option.value === value ? (
                  'check'
                ) : (
                  <OLDropdownItem.EmptyLeadingIcon />
                )
              }
              trailingIcon={
                option.count === undefined ? undefined : (
                  <span className="admin-panel-filter-count">
                    {option.count}
                  </span>
                )
              }
              onClick={() => onChange(option.value)}
            >
              {option.label}
              {option.help ? (
                <OLTooltip
                  id={`${id}-${option.value}-help`}
                  description={option.help}
                  overlayProps={{ delay: 0, placement: 'right' }}
                >
                  <span className="ms-1">
                    <MaterialIcon type="help" className="align-text-bottom" />
                  </span>
                </OLTooltip>
              ) : null}
            </OLDropdownItem>
          </Fragment>
        ))}
      </OLDropdownMenu>
    </OLDropdown>
  )
}

// A column header that filters the list; shows "Title: choice" while set
export function FilterHeader({
  id,
  title,
  options,
  value,
  defaultValue = 'all',
  inline = false,
  onChange,
  className,
}: {
  id: string
  title: string
  options: FilterOption[]
  value: string
  defaultValue?: string
  inline?: boolean
  onChange: (value: string) => void
  className?: string
}) {
  const selected = options.find(option => option.value === value)
  const active = value !== defaultValue
  const filter = (
    <FilterDropdown
      id={id}
      size="sm"
      toggleText={
        active && selected ? `${title}: ${selected.label}` : title
      }
      active={active}
      options={options}
      value={value}
      onChange={onChange}
    />
  )
  return inline ? filter : (
    <th scope="col" className={className}>
      {filter}
    </th>
  )
}

// ---- toolbar ----

export function ListSearch({
  value,
  onChange,
  placeholder,
  loading = false,
  id,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  loading?: boolean
  id?: string
}) {
  const { t } = useTranslation()
  return (
    <form
      className="admin-panel-search"
      role="search"
      onSubmit={event => event.preventDefault()}
    >
      <OLFormControl
        id={id}
        type="text"
        value={value}
        placeholder={placeholder ?? t('search', 'Search')}
        aria-label={placeholder ?? t('search', 'Search')}
        prepend={<MaterialIcon type="search" />}
        loading={loading}
        append={
          value.length > 0 && !loading ? (
            <button
              type="button"
              className="form-control-search-clear-btn"
              onClick={() => onChange('')}
            >
              <MaterialIcon
                type="clear"
                accessibilityLabel={t('clear_search', 'clear search')}
              />
            </button>
          ) : undefined
        }
        onChange={event => onChange(event.target.value)}
      />
    </form>
  )
}

// Search on the left; bulk actions and the main button on the right
export function ListToolbar({
  search,
  actions,
}: {
  search?: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="admin-panel-toolbar">
      {search}
      {actions ? (
        <div className="admin-panel-toolbar-actions">{actions}</div>
      ) : null}
    </section>
  )
}

// ---- footer ----

export const PAGE_SIZES = [10, 20, 50, 100]

export function ListFooter({
  id,
  total,
  summary,
  page,
  totalPages,
  onPageChange,
  pageSize,
  disabled = false,
  pageSizes = PAGE_SIZES,
  onPageSizeChange,
}: {
  id: string
  total: number
  summary?: ReactNode
  page: number
  totalPages: number
  onPageChange: (page: number) => void
  pageSize?: number
  disabled?: boolean
  pageSizes?: number[]
  onPageSizeChange?: (pageSize: number) => void
}) {
  const { t, i18n } = useTranslation()
  const pages = Math.max(totalPages, 1)
  return (
    <footer className="admin-panel-footer">
      <span className="admin-panel-muted small" aria-live="polite">
        {summary ?? t(
          'admin_pagination_summary',
          'Showing page __page__ of __totalPages__ (__total__ total)',
          { page, totalPages: pages, total: total.toLocaleString(i18n.language) }
        )}
      </span>
      <fieldset disabled={disabled} className="admin-panel-pagination">
        {pages > 1 && page > 1 ? (
          <ul className="pagination">
            <li>
              <button
                type="button"
                aria-label={t('go_to_first_page', 'Go to first page')}
                onClick={() => onPageChange(1)}
              >
                <MaterialIcon type="first_page" />
              </button>
            </li>
          </ul>
        ) : null}
        {pages > 1 ? (
          <Pagination
            currentPage={page}
            totalPages={pages}
            handlePageClick={(_event: unknown, next: number) =>
              onPageChange(next)
            }
          />
        ) : null}
        {pages > 1 && page < pages ? (
          <ul className="pagination">
            <li>
              <button
                type="button"
                aria-label={t('go_to_last_page', 'Go to last page')}
                onClick={() => onPageChange(pages)}
              >
                <MaterialIcon type="last_page" />
              </button>
            </li>
          </ul>
        ) : null}
      </fieldset>
      {pageSize !== undefined && onPageSizeChange ? (
        <FilterDropdown
          id={`${id}-page-size`}
          disabled={disabled}
          toggleText={t('admin_per_page_x', '__count__ per page', {
            count: pageSize,
          })}
          align="end"
          drop="up"
          options={pageSizes.map(size => ({
            value: String(size),
            label: t('admin_per_page_x', '__count__ per page', {
              count: size,
            }),
          }))}
          value={String(pageSize)}
          onChange={value => onPageSizeChange(parseInt(value, 10))}
        />
      ) : (
        <span />
      )}
    </footer>
  )
}

// ---- row actions: core's project list icon buttons ----

export function RowActions({ children }: { children: ReactNode }) {
  return <div className="admin-panel-actions">{children}</div>
}

export function ActionIcon({
  icon,
  label,
  onClick,
  href,
  target,
  danger = false,
  loading = false,
  disabled = false,
  id,
}: {
  icon: string
  label: string
  onClick?: () => void
  href?: string
  target?: '_blank'
  danger?: boolean
  loading?: boolean
  disabled?: boolean
  id: string
}) {
  return (
    <OLTooltip
      id={id}
      description={label}
      overlayProps={{ placement: 'top', trigger: ['hover', 'focus'] }}
    >
      <span>
        <OLIconButton
          variant="link"
          icon={icon}
          accessibilityLabel={label}
          className={classnames('action-btn', {
            'admin-panel-action-danger': danger,
          })}
          isLoading={loading}
          loadingLabel={label}
          disabled={disabled || loading}
          onClick={onClick}
          {...(href && !disabled ? { href, target, rel: target && 'noopener noreferrer' } : {})}
        />
      </span>
    </OLTooltip>
  )
}

export type MoreAction = {
  key: string
  label: string
  icon?: string
  onClick?: () => void
  href?: string
  danger?: boolean
  disabled?: boolean
  // a second line, such as why the action is disabled
  description?: string
  // a divider above this item
  separated?: boolean
}

// the rarely used actions of a row, behind one icon
export function MoreActions({
  id,
  actions,
}: {
  id: string
  actions: MoreAction[]
}) {
  const { t } = useTranslation()
  if (actions.length === 0) return null
  return (
    <OLDropdown align="end">
      <OLDropdownToggle
        id={id}
        variant="link"
        className="action-btn no-default-caret"
        aria-label={t('more_actions', 'More actions')}
      >
        <MaterialIcon type="more_vert" />
      </OLDropdownToggle>
      <OLDropdownMenu
        className="admin-panel-menu"
        aria-labelledby={id}
        flip
        renderOnMount
        popperConfig={{ strategy: 'fixed' }}
      >
        {actions.map(action => (
          <Fragment key={action.key}>
            {action.separated ? <OLDropdownDivider /> : null}
            <li role="none">
              <OLDropdownItem
                as={action.href ? 'a' : 'button'}
                href={action.href}
                variant={action.danger ? 'danger' : undefined}
                disabled={action.disabled}
                description={action.description}
                leadingIcon={action.icon}
                onClick={action.onClick}
              >
                {action.label}
              </OLDropdownItem>
            </li>
          </Fragment>
        ))}
      </OLDropdownMenu>
    </OLDropdown>
  )
}

// ---- badges ----

export type BadgeVariant = 'neutral' | 'info' | 'positive' | 'warning' | 'danger'

export function AdminBadge({
  variant = 'neutral',
  title,
  children,
}: {
  variant?: BadgeVariant
  title?: string
  children: ReactNode
}) {
  return (
    <span
      className={classnames('admin-panel-badge', {
        [`admin-panel-badge-${variant}`]: variant !== 'neutral',
      })}
      title={title}
    >
      {children}
    </span>
  )
}

export function Badges({ children }: { children: ReactNode }) {
  return <div className="admin-panel-badges">{children}</div>
}

// ---- a titled block inside a page or a tab ----

export function AdminSection({
  title,
  description,
  actions,
  children,
  id,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  id?: string
}) {
  return (
    <section className="admin-panel-section" aria-labelledby={id}>
      <div className="admin-panel-section-header">
        <h2 id={id}>{title}</h2>
        {actions ? <div className="d-flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {description ? (
        <p className="admin-panel-section-description">{description}</p>
      ) : null}
      {children}
    </section>
  )
}

// a list's search box: the typed text at once, the search after a short pause
export function useDebouncedSearch(
  initial: string,
  apply: (value: string) => void,
  delay = 300
) {
  const [value, setValue] = useState(initial)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  function onChange(next: string) {
    setValue(next)
    if (timer.current) clearTimeout(timer.current)
    if (next === '') {
      apply('')
      return
    }
    timer.current = setTimeout(() => apply(next.trim()), delay)
  }
  return { value, onChange, setValue }
}
