import Settings from "@overleaf/settings";
import { getAdminOverride } from "../../../admin-user-management/app/src/AdminUserFeatures.mjs";

/** On for every account, unless a site admin turned it off for this one. */
export async function hasAccess(userId) {
  if (!userId || !Settings.enableBulkImport) return false;
  return (await getAdminOverride(userId)).bulkImport !== false;
}
