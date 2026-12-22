import Settings from "@overleaf/settings";
import { getAdminOverride } from "../../../admin-user-management/app/src/AdminUserFeatures.mjs";

/** On for every account; an admin can switch it off for one. */
export async function hasAccess(userId) {
  if (!userId || !Settings.enablePandocConversions) return false;
  const override = (await getAdminOverride(userId)).pandocConversions;
  return typeof override === "boolean" ? override : true;
}
