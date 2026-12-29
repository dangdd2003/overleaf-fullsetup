import i18next from 'i18next'
import { User } from '@/features/history/services/types/shared'
import getMeta from '@/utils/meta'
import { formatUserName } from '@/features/history/utils/history-details'

export default function displayNameForUser(
  user:
    | (User & {
        name?: string
      })
    | null
) {
  if (user == null) {
    return i18next.t('anonymous', 'Anonymous')
  }
  if (user.id === getMeta('ol-user').id) {
    return i18next.t('you', 'You').toLowerCase()
  }
  if (user.name != null) {
    return user.name
  }
  return formatUserName(user)
}
