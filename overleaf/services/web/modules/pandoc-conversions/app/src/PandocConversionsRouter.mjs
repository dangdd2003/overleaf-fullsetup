import { expressify } from "@overleaf/promise-utils";
import SessionManager from "../../../../app/src/Features/Authentication/SessionManager.mjs";
import { hasAccess } from "./PandocAccess.mjs";

async function requireAccess(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session);
  // Signed-out requests are left to the login check of the upstream routes
  if (userId && !(await hasAccess(userId))) {
    return res.status(403).json({
      code: "conversion_unavailable",
      message: "document conversion is not available for this account",
    });
  }
  next();
}

const PandocConversionsRouter = {
  // Upstream registers the import routes before any module's regular routes,
  // so the check goes in here: the session is loaded, no route has run yet.
  applyNonCsrfRouter(webRouter) {
    for (const path of [
      "/project/new/import-document",
      "/project/new/import-docx",
      "/project/:Project_id/download/conversion",
    ]) {
      webRouter.use(path, expressify(requireAccess));
    }
  },
};

export default PandocConversionsRouter;
