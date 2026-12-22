import fs from "node:fs/promises";
import os from "node:os";
import Path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APP = "../../../../../app/src";
const mocks = vi.hoisted(() => ({
  hasAccess: vi.fn(),
  createProject: vi.fn(),
  ensureRootDoc: vi.fn(),
  getAllDocs: vi.fn(),
  setCompiler: vi.fn(),
}));
vi.mock("../../../app/src/BulkImportAccess.mjs", () => ({
  hasAccess: mocks.hasAccess,
}));
vi.mock(
  "../../../../../app/src/Features/Authentication/SessionManager.mjs",
  () => ({
    default: { getLoggedInUserId: () => "user-1" },
  }),
);
vi.mock(
  "../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs",
  () => ({
    default: { promises: { createProjectFromZipArchive: mocks.createProject } },
  }),
);
vi.mock(
  "../../../../../app/src/Features/Project/ProjectRootDocManager.mjs",
  () => ({
    default: { promises: { ensureRootDocumentIsValid: mocks.ensureRootDoc } },
  }),
);
vi.mock(
  "../../../../../app/src/Features/Project/ProjectEntityHandler.mjs",
  () => ({
    default: { promises: { getAllDocs: mocks.getAllDocs } },
  }),
);
vi.mock(
  "../../../../../app/src/Features/Project/ProjectOptionsHandler.mjs",
  () => ({
    default: { promises: { setCompiler: mocks.setCompiler } },
  }),
);
const { InvalidZipFileError } = await import(
  `${APP}/Features/Uploads/ArchiveErrors.mjs`
);
const { default: Controller } =
  await import("../../../app/src/BulkImportController.mjs");

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ status: this.statusCode, body });
      },
    };
    handler(req, res, (err) => (err ? reject(err) : resolve("next")));
  });
}

describe("BulkImportController", () => {
  let req;
  beforeEach(async () => {
    vi.resetAllMocks();
    const dir = await fs.mkdtemp(Path.join(os.tmpdir(), "bulk-"));
    const path = Path.join(dir, "upload");
    await fs.writeFile(path, "zip");
    req = {
      session: {},
      body: { name: "Thesis.zip" },
      file: {
        fieldname: "qqfile",
        originalname: "Thesis.zip",
        encoding: "7bit",
        mimetype: "application/zip",
        destination: dir,
        filename: "upload",
        path,
        size: 3,
      },
      i18n: { translate: (key) => `t:${key}` },
    };
    mocks.createProject.mockResolvedValue({
      _id: "p1",
      name: "Thesis",
      compiler: "pdflatex",
    });
    mocks.ensureRootDoc.mockResolvedValue({ rootResourcePath: "/main.tex" });
    mocks.getAllDocs.mockResolvedValue({
      "/main.tex": { lines: ["\\usepackage{fontspec}"] },
    });
  });

  it("refuses users without access", async () => {
    mocks.hasAccess.mockResolvedValue(false);
    expect(await call(Controller.requireAccess, req)).toMatchObject({
      status: 403,
      body: { code: "disabled_by_admin" },
    });
    mocks.hasAccess.mockResolvedValue(true);
    expect(await call(Controller.requireAccess, req)).toBe("next");
  });

  it("reports access", async () => {
    mocks.hasAccess.mockResolvedValue(true);
    expect((await call(Controller.getAccess, req)).body).toEqual({
      allowed: true,
    });
  });

  it("imports, detects the settings and removes the upload", async () => {
    const { body } = await call(Controller.importProject, req);
    expect(mocks.createProject).toHaveBeenCalledWith(
      "user-1",
      "Thesis",
      req.file.path,
    );
    expect(mocks.setCompiler).toHaveBeenCalledWith("p1", "xelatex");
    expect(body).toEqual({
      success: true,
      project_id: "p1",
      name: "Thesis",
      mainDocument: "main.tex",
      compiler: "xelatex",
    });
    await vi.waitFor(async () =>
      expect(await fs.readdir(req.file.destination)).toEqual([]),
    );
  });

  it("keeps the default compiler when there is no main document", async () => {
    mocks.ensureRootDoc.mockResolvedValue(null);
    const { body } = await call(Controller.importProject, req);
    expect(body).toMatchObject({ mainDocument: null, compiler: "pdflatex" });
    expect(mocks.setCompiler).not.toHaveBeenCalled();
  });

  it("keeps the imported project when detection fails", async () => {
    mocks.getAllDocs.mockRejectedValue(new Error("docstore down"));
    const { body } = await call(Controller.importProject, req);
    expect(body).toMatchObject({ success: true, compiler: "pdflatex" });
  });

  it("refuses a request without a file as invalid, and removes an upload without a name", async () => {
    const upload = req.file;
    req.file = undefined;
    const missing = await call(Controller.importProject, req).catch((err) => err);
    expect(missing).not.toBeInstanceOf(TypeError);
    expect(mocks.createProject).not.toHaveBeenCalled();
    req.file = upload;
    req.body = {};
    await call(Controller.importProject, req).catch(() => {});
    expect(mocks.createProject).not.toHaveBeenCalled();
    await vi.waitFor(async () =>
      expect(await fs.readdir(upload.destination)).toEqual([]),
    );
  });

  it("answers an invalid ZIP with a translated 422", async () => {
    mocks.createProject.mockRejectedValue(new InvalidZipFileError());
    const { status, body } = await call(Controller.importProject, req);
    expect(status).toBe(422);
    expect(body.error).toMatch(/^t:/);
  });
});
