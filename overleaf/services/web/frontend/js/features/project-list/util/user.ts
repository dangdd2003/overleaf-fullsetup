import i18next from 'i18next'
import { UserRef } from '../../../../../types/project/dashboard/api'
import { Subscription } from '../../../../../types/project/dashboard/subscription'
import getMeta from '@/utils/meta'

export function getUserName(user: UserRef) {
  if (user?.id === getMeta('ol-user_id')) {
    return 'You'
  }

  if (user) {
    const { firstName, lastName, email } = user

    if (firstName || lastName) {
      return [firstName, lastName].filter(n => n != null).join(' ')
    }

    if (email) {
      return email
    }
  }

  return i18next.t('none_option', 'None')
}

export function getUserSubscriptionState(subscription: Subscription) {
  if ('subscription' in subscription) {
    if (subscription.subscription.recurlyStatus?.state) {
      return subscription.subscription.recurlyStatus.state
    }
    if (subscription.subscription.paymentProvider) {
      return subscription.subscription.paymentProvider.state
    }
  }

  return null
}
