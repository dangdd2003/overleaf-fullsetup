import "./app/src/ModuleSettings.mjs";
import Settings from "@overleaf/settings";
import BulkImportRouter from "./app/src/BulkImportRouter.mjs";

// Upload several project ZIPs at once (e.g. Overleaf exports), with compiler
// detection and a test compile of each.
const BulkImportModule = {
  name: "bulk-import",
  router: {
    apply(webRouter) {
      if (!Settings.enableBulkImport) return;
      BulkImportRouter.apply(webRouter);
    },
  },
};

export default BulkImportModule;
