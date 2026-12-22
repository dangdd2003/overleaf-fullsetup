import { useEffect, useState } from 'react'
import { OLDropdownItem } from '@/shared/components/ol/ol-dropdown-menu'
import type { GitAccountStatus, GitProviderUi } from '../types/git-sync-types'
import { gitSyncRequest } from '../utils/git-sync-request'

type Props = { provider: GitProviderUi; onClick: (e: React.MouseEvent) => void }

export default function NewProjectGitMenu({ provider, onClick }: Props) {
  if (!provider.enabled()) return null
  return <NewProjectGitMenuInner provider={provider} onClick={onClick} />
}

function NewProjectGitMenuInner({ provider, onClick }: Props) {
  // Stays visible and disabled until the status is known.
  const [status, setStatus] = useState<GitAccountStatus | null>(null)

  useEffect(() => {
    gitSyncRequest<GitAccountStatus>(`/auth/${provider.id}/status`)
      .then(setStatus)
      .catch(() => setStatus({ linked: false, turnedOff: true }))
  }, [provider.id])

  const locked = status === null || Boolean(status.turnedOff)
  return (
    <OLDropdownItem
      as="button"
      disabled={locked}
      aria-disabled={locked || undefined}
      tabIndex={locked ? -1 : undefined}
      onClick={locked ? undefined : onClick}
    >
      {provider.label}
    </OLDropdownItem>
  )
}
