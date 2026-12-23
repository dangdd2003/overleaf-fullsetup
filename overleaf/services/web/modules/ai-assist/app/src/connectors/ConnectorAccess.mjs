import { getAdminFeatureOverrides } from '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'

/**
 * Why an account may not use connectors, as `{ error, code }`, or null when it
 * may: a site admin can turn them off with the `connectorTools` switch, or with
 * all of AI.
 */
export async function connectorRefusal(userId) {
  const switches = await getAdminFeatureOverrides(userId)
  if (switches.ai !== false && switches.connectorTools !== false) return null
  return {
    error: 'A site admin turned connectors off for this account.',
    code: 'connectors_turned_off',
  }
}
