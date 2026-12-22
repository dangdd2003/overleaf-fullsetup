import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: { enablePandocConversions: true },
  state: { override: undefined, userId: "user-1" },
}));
vi.mock("@overleaf/settings", () => ({ default: mocks.settings }));
vi.mock(
  "../../../../admin-user-management/app/src/AdminUserFeatures.mjs",
  () => ({
    getAdminOverride: async () => ({ pandocConversions: mocks.state.override }),
  }),
);
vi.mock(
  "../../../../../app/src/Features/Authentication/SessionManager.mjs",
  () => ({ default: { getLoggedInUserId: () => mocks.state.userId } }),
);
const { default: Module } = await import("../../../index.mjs");

async function request(method, path) {
  const app = express();
  Module.router.applyNonCsrfRouter(app);
  app.use((req, res) => res.json({ reached: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}${path}`;
    const res = await fetch(url, { method });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

const ROUTES = [
  ["POST", "/project/new/import-document?type=docx"],
  ["POST", "/Project/New/Import-Docx"],
  ["GET", "/project/123/download/conversion/docx?responseFormat=json"],
  ["GET", "/Project/123/download/conversion/c1/html/build/b1/output/a.zip"],
];

describe("pandoc-conversions", () => {
  beforeEach(() => {
    mocks.settings.enablePandocConversions = true;
    mocks.state.override = undefined;
    mocks.state.userId = "user-1";
  });

  describe("access", () => {
    it.each(ROUTES)("is on for every account: %s %s", async (method, path) => {
      expect((await request(method, path)).body).toEqual({ reached: true });
    });

    it.each(ROUTES)("can be switched off: %s %s", async (method, path) => {
      mocks.state.override = false;
      const { status, body } = await request(method, path);
      expect(status).toBe(403);
      expect(body.code).toBe("conversion_unavailable");
    });

    it("leaves other routes and signed-out requests alone", async () => {
      mocks.state.override = false;
      for (const path of ["/project/new/upload", "/project/1/download/zip"]) {
        expect((await request("GET", path)).status).toBe(200);
      }
      mocks.state.userId = null;
      expect((await request(...ROUTES[0])).status).toBe(200);
    });
  });

  it("registers nothing when conversions are off", () => {
    mocks.settings.enablePandocConversions = false;
    const router = { use: vi.fn() };
    Module.router.applyNonCsrfRouter(router);
    expect(router.use).not.toHaveBeenCalled();
  });
});
