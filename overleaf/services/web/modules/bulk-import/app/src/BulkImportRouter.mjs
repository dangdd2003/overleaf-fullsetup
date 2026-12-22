import AuthenticationController from "../../../../app/src/Features/Authentication/AuthenticationController.mjs";
import RateLimiterMiddleware from "../../../../app/src/Features/Security/RateLimiterMiddleware.mjs";
import ProjectUploadController from "../../../../app/src/Features/Uploads/ProjectUploadController.mjs";
import { RateLimiter } from "../../../../app/src/infrastructure/RateLimiter.mjs";
import { multerErrorHandler } from "../../../../app/src/infrastructure/Multer.mjs";
import BulkImportController from "./BulkImportController.mjs";

// One full batch a minute: matches MAX_FILES in bulk-import-modal.tsx
const rateLimiter = new RateLimiter("bulk-import", {
  points: 50,
  duration: 60,
});

const BulkImportRouter = {
  apply(webRouter) {
    webRouter.use(BulkImportRouter.exposeSetting);
    webRouter.get(
      "/project/new/bulk-import/access",
      AuthenticationController.requireLogin(),
      BulkImportController.getAccess,
    );
    webRouter.post(
      "/project/new/bulk-import",
      AuthenticationController.requireLogin(),
      RateLimiterMiddleware.rateLimit(rateLimiter),
      BulkImportController.requireAccess,
      ProjectUploadController.multerMiddleware,
      BulkImportController.importProject,
      multerErrorHandler,
    );
  },

  // Tells the New Project menu to open the bulk import modal
  exposeSetting(req, res, next) {
    if (res.locals.ExposedSettings) {
      res.locals.ExposedSettings = {
        ...res.locals.ExposedSettings,
        bulkImportEnabled: true,
      };
    }
    next();
  },
};

export default BulkImportRouter;
