import { beforeEach, describe, expect, it, vi } from "vitest";

let override;
const settings = { enableBulkImport: true };
vi.mock("@overleaf/settings", () => ({ default: settings }));
vi.mock(
  "../../../../admin-user-management/app/src/AdminUserFeatures.mjs",
  () => ({ getAdminOverride: async () => ({ bulkImport: override }) }),
);
const { hasAccess } = await import("../../../app/src/BulkImportAccess.mjs");

describe("BulkImportAccess", () => {
  beforeEach(() => {
    settings.enableBulkImport = true;
    override = undefined;
  });

  it("is on without an admin override", async () => {
    expect(await hasAccess("user-1")).toBe(true);
  });

  it("lets the admin override win both ways", async () => {
    override = true;
    expect(await hasAccess("user-1")).toBe(true);
    override = false;
    expect(await hasAccess("user-1")).toBe(false);
  });

  it("is off without a user or with the feature off site-wide", async () => {
    override = true;
    expect(await hasAccess(null)).toBe(false);
    settings.enableBulkImport = false;
    expect(await hasAccess("user-1")).toBe(false);
  });
});
