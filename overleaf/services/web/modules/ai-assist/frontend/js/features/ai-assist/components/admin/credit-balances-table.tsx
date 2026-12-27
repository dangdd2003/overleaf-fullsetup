import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FetchError, getJSON, postJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  ActionIcon,
  AdminSection,
  AdminTable,
  useCompactTable,
  EmptyRow,
  ListSearch,
  ListToolbar,
  MoreActions,
  RowActions,
  useDebouncedSearch,
} from '@/shared/components/admin-panel'
import { formatCreditBalance, shownCredits } from '@/shared/utils/format-credit-balance'
import ConfirmActionModal from './confirm-action-modal'
import CreditHistoryModal from './credit-history-modal'
import CreditTablePagination from './credit-table-pagination'
import { useCreditTableSelection } from './credit-table-selection'
import DeductCreditsModal from './deduct-credits-modal'
import GrantCreditsModal from './grant-credits-modal'
import MonthlyAllowanceModal from './monthly-allowance-modal'
import {
  formatCycleDate,
  type CreditsListResponse,
  type FlashMessage,
  type UserCreditRow,
} from './types'

type Props = {
  onFlash(type: FlashMessage['type'], content: string): void
  refreshKey: number
}
type Action = 'grant' | 'deduct' | 'reset'
type Adjustment = { amount: number; bucket: 'topup' | 'cycle'; note: string }
const getId = (user: UserCreditRow) => user.userId
const label = (user: UserCreditRow) => user.email || user.userId

export default function CreditBalancesTable({ onFlash, refreshKey }: Props) {
  const { t, i18n } = useTranslation()
  const unlimitedText = t('unlimited', 'Unlimited')
  const orUnlimited = (value: number | null) =>
    value == null ? unlimitedText : formatCreditBalance(value, i18n.language)
  const compact = useCompactTable()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(20)
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  const search = useDebouncedSearch('', next => {
    setPage(1)
    setQuery(next)
  })
  const [result, setResult] = useState<
    (CreditsListResponse & { url: string }) | null
  >(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [history, setHistory] = useState<UserCreditRow | null>(null)
  const [allowanceUser, setAllowanceUser] = useState<UserCreditRow | null>(null)
  const [allowanceError, setAllowanceError] = useState<string | null>(null)
  const [action, setAction] = useState<{
    type: Action
    users: UserCreditRow[]
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (query) qs.set('q', query)
  const url = `/admin/ai/api/credits?${qs}`
  const data = result?.url === url ? result : null
  const users = data?.users ?? []
  const selection = useCreditTableSelection(users, getId)
  const disabled =
    !data || loading || busy || Boolean(loadError) || query !== search.value.trim()

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    getJSON<CreditsListResponse>(url, {
      signal: controller.signal,
    })
      .then(next => {
        if (controller.signal.aborted) return
        setResult({ ...next, url })
        setPage(next.page)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(
            err instanceof Error
              ? err.message
              : t(
                  'ai_assist_admin_load_user_credits_error',
                  'Failed to load user credits.'
                )
          )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [url, revision, refreshKey, t])

  function openAction(type: Action, targets: UserCreditRow[]) {
    if (!disabled && targets.length) setAction({ type, users: targets })
  }

  async function applyAction(
    payload: { action: 'reset' } | (Adjustment & { action: 'grant' | 'deduct' })
  ) {
    if (!action || submitting.current) return
    submitting.current = true
    setBusy(true)
    const done: string[] = []
    const failed: string[] = []
    let firstError = ''
    try {
      // Each adjustment uses the same audited route as an individual action. Don't
      // fan out unbounded requests, or replay confirmed grants on partial failure.
      for (const user of action.users) {
        try {
          await postJSON(
            `/admin/ai/api/credits/${encodeURIComponent(user.userId)}/adjust`,
            {
              body: payload,
            }
          )
          done.push(user.userId)
        } catch (err) {
          failed.push(label(user))
          if (!firstError) {
            firstError =
              err instanceof FetchError && typeof err.data?.error === 'string'
                ? err.data.error
                : err instanceof Error
                  ? err.message
                  : ''
          }
        }
      }
      selection.remove(done)
      if (failed.length) {
        const names =
          failed.slice(0, 3).join(', ') +
          (failed.length > 3
            ? t('ai_assist_admin_and_n_more', ' and __count__ more', {
                count: failed.length - 3,
              })
            : '')
        onFlash(
          'error',
          t(
            'ai_assist_admin_adjustments_partial',
            '__done__ of __total__ credit adjustments confirmed. Not confirmed for __names____error__. Check credit history before retrying.',
            {
              done: done.length,
              total: action.users.length,
              names,
              error: firstError ? `: ${firstError}` : '',
            }
          )
        )
      } else {
        const target =
          action.users.length === 1
            ? label(action.users[0])
            : t(
                'ai_assist_admin_selected_users_target',
                'each of the __count__ selected users',
                { count: action.users.length }
              )
        const message =
          payload.action === 'reset'
            ? t(
                'ai_assist_admin_monthly_usage_reset_success',
                'Monthly usage reset to 0 for __target__.',
                { target }
              )
            : payload.action === 'grant'
              ? payload.bucket === 'topup'
                ? t(
                    'ai_assist_admin_granted_topup_success',
                    'Granted __amount__ top-up credits to __target__.',
                    { amount: payload.amount, target }
                  )
                : t(
                    'ai_assist_admin_granted_cycle_success',
                    'Granted __amount__ cycle bonus credits to __target__.',
                    { amount: payload.amount, target }
                  )
              : t(
                  'ai_assist_admin_deducted_success',
                  'Deducted __amount__ credits from __target__.',
                  { amount: payload.amount, target }
                )
        onFlash('success', message)
      }
    } finally {
      submitting.current = false
      setBusy(false)
      setAction(null)
      refresh()
    }
  }

  async function applyAllowance(amount: number | null) {
    if (!allowanceUser || submitting.current) return
    submitting.current = true
    setBusy(true)
    setAllowanceError(null)
    try {
      await postJSON(
        `/admin/ai/api/credits/${encodeURIComponent(allowanceUser.userId)}/adjust`,
        { body: { action: 'allowance', amount } }
      )
      onFlash(
        'success',
        amount === null
          ? t(
              'ai_assist_admin_monthly_credits_default_success',
              'Monthly credits for __target__ now follow the site default.',
              { target: label(allowanceUser) }
            )
          : t(
              'ai_assist_admin_monthly_credits_success',
              'Monthly credits for __target__ set to __amount__.',
              { target: label(allowanceUser), amount }
            )
      )
      setAllowanceUser(null)
    } catch (err) {
      setAllowanceError(
        err instanceof FetchError && typeof err.data?.error === 'string'
          ? err.data.error
          : err instanceof Error
            ? err.message
            : t('ai_assist_please_try_again', 'Please try again.')
      )
    } finally {
      submitting.current = false
      setBusy(false)
      refresh()
    }
  }

  const hideAction = () => {
    if (!submitting.current) setAction(null)
  }
  const hideAllowance = () => {
    if (!submitting.current) {
      setAllowanceUser(null)
      setAllowanceError(null)
    }
  }
  const selectedCount = selection.selected.size
  return (
    <AdminSection
      title={t('ai_assist_admin_user_credit_balances', 'User Credit Balances')}
    >
      <ListToolbar
        search={
          <ListSearch
            value={search.value}
            placeholder={t(
              'ai_assist_admin_search_users_placeholder',
              'Search by email or user ID…'
            )}
            onChange={value => {
              search.onChange(value)
              if (value.trim() !== query) selection.clear()
            }}
          />
        }
        actions={
          <>
            {selectedCount > 0 && (
              <>
                <span className="admin-panel-muted small align-self-center">
                  {selectedCount}{' '}
                  {selectedCount === 1
                    ? t('ai_assist_admin_users_selected_one', 'user selected')
                    : t('ai_assist_admin_users_selected_other', 'users selected')}
                </span>
                <OLButton
                  variant="secondary"
                  size="sm"
                  onClick={selection.clear}
                  disabled={disabled}
                >
                  {t('ai_assist_admin_deselect_all', 'Deselect all')}
                </OLButton>
                <OLButton
                  variant="secondary"
                  size="sm"
                  leadingIcon="add_circle"
                  disabled={disabled}
                  onClick={() => openAction('grant', [...selection.selected.values()])}
                >
                  {t('ai_assist_admin_grant_credits', 'Grant credits')}
                </OLButton>
                <OLButton
                  variant="secondary"
                  size="sm"
                  leadingIcon="remove_circle"
                  disabled={disabled}
                  onClick={() => openAction('deduct', [...selection.selected.values()])}
                >
                  {t('ai_assist_admin_deduct_credits', 'Deduct credits')}
                </OLButton>
                <OLButton
                  variant="danger"
                  size="sm"
                  leadingIcon="restart_alt"
                  disabled={disabled}
                  onClick={() => openAction('reset', [...selection.selected.values()])}
                >
                  {t('ai_assist_admin_reset_monthly_usage', 'Reset monthly usage')}
                </OLButton>
              </>
            )}
            <OLButton
              variant="secondary"
              size="sm"
              leadingIcon="refresh"
              isLoading={loading}
              disabled={busy || loading}
              onClick={refresh}
            >
              {t('ai_assist_admin_refresh', 'Refresh')}
            </OLButton>
          </>
        }
      />
      {loadError && (
        <Notification type="error" className="mb-3" content={loadError} />
      )}
      <AdminTable
        loading={loading}
        label={t('ai_assist_admin_user_credit_balances_caption', 'User credit balances')}
      >
        <thead>
          <tr>
            <th scope="col" className="admin-panel-cell-checkbox">
              <OLFormCheckbox
                inputRef={selection.headerRef}
                autoComplete="off"
                aria-label={t(
                  'ai_assist_admin_select_all_users_aria',
                  'Select all users on this page'
                )}
                checked={selection.allVisible}
                onChange={selection.togglePage}
                disabled={disabled || !users.length}
              />
            </th>
            <th scope="col">{t('ai_assist_admin_col_user', 'User')}</th>
            <th scope="col" className="d-none d-md-table-cell">
              {t('ai_assist_admin_monthly_credits', 'Monthly credits')}
            </th>
            <th scope="col" className="d-none d-md-table-cell">
              {t('ai_assist_admin_col_monthly_used_cap', 'Monthly (Used / Cap)')}
            </th>
            <th scope="col" className="d-none d-lg-table-cell">
              {t('ai_assist_admin_col_topup_wallet', 'Top-Up Wallet')}
            </th>
            <th scope="col" className="d-none d-md-table-cell">
              {t('ai_assist_admin_col_total_remaining', 'Total Remaining')}
            </th>
            <th scope="col" className="d-none d-xl-table-cell">
              {t('ai_assist_admin_col_next_reset', 'Next reset (local time)')}
            </th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('ai_assist_admin_col_actions', 'Actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {!users.length && (
            <EmptyRow colSpan={8}>
              {loading ? (
                <>
                  <OLSpinner />
                  <span className="visually-hidden">
                    {t('ai_assist_admin_loading_user_credits', 'Loading user credits…')}
                  </span>
                </>
              ) : loadError ? (
                t('ai_assist_admin_balances_unavailable', 'Balances unavailable.')
              ) : (
                t('ai_assist_admin_no_matching_users', 'No matching users found.')
              )}
            </EmptyRow>
          )}
          {users
            .map(user => ({ user, shown: shownCredits(user) }))
            .map(({ user, shown }) => (
            <tr
              key={user.userId}
              className={
                selection.selected.has(user.userId) ? 'table-active' : undefined
              }
            >
              <td className="admin-panel-cell-checkbox">
                <OLFormCheckbox
                  autoComplete="off"
                  aria-label={t(
                    'ai_assist_admin_select_user_aria',
                    'Select user __user__',
                    { user: label(user) }
                  )}
                  checked={selection.selected.has(user.userId)}
                  disabled={disabled}
                  onChange={() => selection.toggle(user)}
                />
              </td>
              <td className="admin-panel-cell-user admin-panel-mobile-identity admin-panel-cell-break">
                <div className="admin-panel-primary">{user.name || label(user)}</div>
                {user.name && (
                  <div className="admin-panel-secondary admin-panel-cell-break">{label(user)}</div>
                )}
                {compact && (
                  <div className="admin-panel-secondary">
                    {t('ai_assist_admin_monthly_credits', 'Monthly credits')}: {orUnlimited(user.allowance)}{' '}
                    {t('ai_assist_admin_col_total_remaining', 'Total Remaining')}: <strong>{user.remaining == null ? unlimitedText : formatCreditBalance(shown.remaining, i18n.language)}</strong>
                  </div>
                )}
                <div className="admin-panel-secondary d-md-none">{t('ai_assist_admin_col_monthly_used_cap', 'Monthly (Used / Cap)')}: {formatCreditBalance(shown.used, i18n.language)} / {user.allowance == null ? unlimitedText : formatCreditBalance(shown.limit, i18n.language)}</div>
                <div className="admin-panel-secondary d-lg-none">{t('ai_assist_admin_col_topup_wallet', 'Top-Up Wallet')}: {formatCreditBalance(shown.topUpRemaining, i18n.language)}</div>
                <div className="admin-panel-secondary d-xl-none">{t('ai_assist_admin_col_next_reset', 'Next reset (local time)')}: {formatCycleDate(user.cycleEnd, i18n.language)}</div>
              </td>
              <td className="d-none d-md-table-cell admin-panel-cell-nowrap">{orUnlimited(user.allowance)}</td>
              <td className="d-none d-md-table-cell admin-panel-cell-nowrap">
                {formatCreditBalance(shown.used, i18n.language)} / {user.allowance == null ? unlimitedText : formatCreditBalance(shown.limit, i18n.language)}
              </td>
              <td className="d-none d-lg-table-cell">{formatCreditBalance(shown.topUpRemaining, i18n.language)}</td>
              {!compact && <td><strong>{user.remaining == null ? unlimitedText : formatCreditBalance(shown.remaining, i18n.language)}</strong></td>}
              <td className="d-none d-xl-table-cell admin-panel-cell-nowrap">
                <time dateTime={user.cycleEnd}>
                  {formatCycleDate(user.cycleEnd, i18n.language)}
                </time>
              </td>
              <td className="admin-panel-cell-actions">
                <RowActions>
                  <ActionIcon
                    id={`ai-credit-history-${user.userId}`}
                    icon="history"
                    label={t('ai_assist_admin_view_history', 'View history')}
                    disabled={disabled}
                    onClick={() => setHistory(user)}
                  />
                  <ActionIcon
                    id={`ai-credit-grant-${user.userId}`}
                    icon="add_circle"
                    label={t('ai_assist_admin_grant', 'Grant')}
                    disabled={disabled}
                    onClick={() => openAction('grant', [user])}
                  />
                  <MoreActions
                    id={`ai-credit-actions-${user.userId}`}
                    actions={[
                      {
                        key: 'allowance',
                        label: t('ai_assist_admin_monthly_credits', 'Monthly credits'),
                        icon: 'tune',
                        disabled,
                        onClick: () => {
                          setAllowanceError(null)
                          setAllowanceUser(user)
                        },
                      },
                      {
                        key: 'deduct',
                        label: t('ai_assist_admin_deduct_credits', 'Deduct credits'),
                        icon: 'remove_circle',
                        disabled,
                        onClick: () => openAction('deduct', [user]),
                      },
                      {
                        key: 'reset',
                        label: t('ai_assist_admin_reset_monthly_usage', 'Reset monthly usage'),
                        icon: 'restart_alt',
                        danger: true,
                        separated: true,
                        disabled,
                        onClick: () => openAction('reset', [user]),
                      },
                    ]}
                  />
                </RowActions>
              </td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
      <CreditTablePagination
        id="ai-credit-balances"
        page={page}
        limit={limit}
        total={data?.total ?? 0}
        onPageChange={setPage}
        onLimitChange={value => {
          setLimit(value)
          setPage(1)
        }}
        disabled={disabled}
      />
      {action?.type === 'grant' && (
        <GrantCreditsModal
          users={action.users}
          busy={busy}
          onSubmit={values => applyAction({ action: 'grant', ...values })}
          onHide={hideAction}
        />
      )}
      {action?.type === 'deduct' && (
        <DeductCreditsModal
          users={action.users}
          busy={busy}
          onSubmit={values => applyAction({ action: 'deduct', ...values })}
          onHide={hideAction}
        />
      )}
      {allowanceUser && (
        <MonthlyAllowanceModal
          user={allowanceUser}
          busy={busy}
          error={allowanceError}
          onSubmit={values => applyAllowance(values.amount)}
          onHide={hideAllowance}
        />
      )}
      {action?.type === 'reset' && (
        <ConfirmActionModal
          show
          title={t('ai_assist_admin_reset_monthly_usage', 'Reset monthly usage')}
          body={
            <p className="mb-0">
              {action.users.length === 1
                ? t(
                    'ai_assist_admin_reset_usage_confirm_one',
                    'Refill the full monthly AI credit allowance for __target__? Top-up credits and the next monthly reset date stay unchanged.',
                    { target: label(action.users[0]) }
                  )
                : t(
                    'ai_assist_admin_reset_usage_confirm_many',
                    'Refill the full monthly AI credit allowance for all __count__ selected users? Top-up credits and the next monthly reset date stay unchanged.',
                    { count: action.users.length }
                  )}
            </p>
          }
          confirmLabel={t('ai_assist_admin_reset_usage_confirm', 'Reset usage')}
          busy={busy}
          onConfirm={() => applyAction({ action: 'reset' })}
          onHide={hideAction}
        />
      )}
      <CreditHistoryModal user={history} onHide={() => setHistory(null)} />
    </AdminSection>
  )
}
