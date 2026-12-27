import { getAdminFeatureOverrides } from '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'

/**
 * Why an account may not use connectors, as `{ error, code }`, or null when it
 * may. A site admin's `connectorTools` switch can turn them off for the account;
 * switching all of AI off wins over it.
 */
export async function connectorRefusal(userId) {
  const switches = await getAdminFeatureOverrides(userId)
  if (switches.ai === false || switches.connectorTools === false) {
    return {
      error: 'A site admin turned connectors off for this account.',
      code: 'connectors_turned_off',
    }
  }
  return null
}
