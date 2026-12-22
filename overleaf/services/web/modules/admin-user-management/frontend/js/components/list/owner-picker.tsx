import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { getJSON } from '@/infrastructure/fetch-json'

export interface SearchedUser {
  _id: string
  email: string
  first_name?: string
  last_name?: string
  isAdmin?: boolean
}

export interface OwnerPickerProps {
  excludeUserIds: string[]
  selected: SearchedUser | null
  onSelect: (user: SearchedUser | null) => void
}

export default function OwnerPicker({
  excludeUserIds,
  selected,
  onSelect,
}: OwnerPickerProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchedUser[]>([])
  const [isSearching, setIsSearching] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed || selected) {
      setResults([])
      setIsSearching(false)
      return
    }

    setIsSearching(true)
    const timeoutId = setTimeout(async () => {
      try {
        const res = await getJSON<{ users: SearchedUser[] }>(
          `/admin/users/api/search-users?query=${encodeURIComponent(trimmed)}`
        )
        setResults(
          (res.users || []).filter(u => !excludeUserIds.includes(u._id))
        )
      } catch {
        setResults([])
      } finally {
        setIsSearching(false)
      }
    }, 250)

    return () => clearTimeout(timeoutId)
    // excludeUserIds is recomputed on each render; only the query matters here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, selected])

  if (selected) {
    return (
      <div className="d-flex align-items-center justify-content-between border rounded p-2">
        <span className="fw-bold text-truncate">{selected.email}</span>
        <OLButton variant="secondary" size="sm" onClick={() => onSelect(null)}>
          {t('clear', 'Clear')}
        </OLButton>
      </div>
    )
  }

  return (
    <div>
      <OLFormControl
        type="search"
        placeholder={t(
          'admin_search_users_placeholder',
          'Search users by name or email...'
        )}
        value={query}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          setQuery(e.target.value)
        }
      />
      {isSearching ? (
        <div className="text-center py-2">
          <OLSpinner size="sm" />
        </div>
      ) : null}
      {!isSearching && query.trim() && results.length === 0 ? (
        <small className="text-muted d-block mt-1">
          {t('admin_owner_no_results', 'No matching users found.')}
        </small>
      ) : null}
      {results.length > 0 ? (
        <ul className="list-group mt-2" style={{ maxHeight: '160px', overflowY: 'auto' }}>
          {results.map(user => (
            <li key={user._id} className="list-group-item list-group-item-action p-0">
              <button
                type="button"
                className="btn btn-link text-start w-100 text-decoration-none text-body px-3 py-2 d-flex justify-content-between align-items-center"
                onClick={() => onSelect(user)}
              >
                <span className="text-truncate">{user.email}</span>
                {user.isAdmin ? (
                  <OLBadge bg="primary">{t('admin_menu_label', 'Admin')}</OLBadge>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
