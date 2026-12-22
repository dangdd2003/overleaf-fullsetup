import Settings from "@overleaf/settings";

if (Settings.enableBulkImport === undefined) {
  Settings.enableBulkImport = process.env.BULK_IMPORT_ENABLED === "true";
}

export default Settings;
