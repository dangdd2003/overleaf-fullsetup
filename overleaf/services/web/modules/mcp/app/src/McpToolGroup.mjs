import { getAdminFeatureOverride } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import McpErrors from './McpErrors.mjs'

/**
 * Refuses a route when a site admin turned its tool group off for the caller
 * (see TOOL_GROUP_KEYS). Runs after requireMcpAuth, so the switch for the whole
 * MCP server comes first. An unset switch lets every MCP user through.
 *
 * @param {string} group a key of TOOL_GROUP_KEYS
 */
export function requireToolGroup(group) {
  async function requireMcpToolGroup(req, res, next) {
    let override
    try {
      override = await getAdminFeatureOverride(req.mcpUserId, group)
    } catch (err) {
      return next(err)
    }
    if (override === false) {
      return McpErrors.send(
        res,
        McpErrors.CODES.FORBIDDEN,
        'A site admin turned this tool off for this account.',
        { hint: 'Do not retry; tell the user.' }
      )
    }
    return next()
  }
  requireMcpToolGroup.group = group
  return requireMcpToolGroup
}
