import type { ComponentType } from 'react'
import type { TFunction } from 'i18next'
import type { SyncSwitchKey } from '@/features/integrations-panel/sync-access'

// What the shared sync screens need from each provider
export type CloudSyncProviderUi = {
  id: 'dropbox' | 'nextcloud' | 'google-drive'
  label: string
  enabled: () => boolean
  // The site admin's per-user switch for this provider
  switchKey: SyncSwitchKey
  Logo: ComponentType<{ size?: number }>
  // Linking asks for the server address first and opens its login page (Nextcloud)
  asksServerUrl?: boolean
  messages: (t: TFunction) => {
    tryAgainAt: (time: string) => string
  }
}

export type AccountStatus = {
  linked: boolean
  username?: string | null
  linkedAt?: string | null
  reconnectRequired: boolean
  turnedOff?: boolean
}

export function toAccountStatus(raw: Record<string, any>): AccountStatus {
  return {
    linked: Boolean(raw.linked),
    username: raw.username,
    linkedAt: raw.linkedAt,
    reconnectRequired: Boolean(raw.reconnectRequired),
    turnedOff: Boolean(raw.turnedOff),
  }
}
