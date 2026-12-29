import fs from "node:fs/promises";
import Path from "node:path";
import logger from "@overleaf/logger";
import { expressify } from "@overleaf/promise-utils";
import SessionManager from "../../../../app/src/Features/Authentication/SessionManager.mjs";
import ProjectEntityHandler from "../../../../app/src/Features/Project/ProjectEntityHandler.mjs";
import ProjectOptionsHandler from "../../../../app/src/Features/Project/ProjectOptionsHandler.mjs";
import ProjectRootDocManager from "../../../../app/src/Features/Project/ProjectRootDocManager.mjs";
import { InvalidZipFileError } from "../../../../app/src/Features/Uploads/ArchiveErrors.mjs";
import ProjectUploadManager from "../../../../app/src/Features/Uploads/ProjectUploadManager.mjs";
import {
  parseReq,
  z,
  zz,
} from "../../../../app/src/infrastructure/Validation.mjs";
import { hasAccess } from "./BulkImportAccess.mjs";
import { canUseTypst } from "../../../../app/src/Features/Compile/TypstAccess.mjs";
import { detectCompiler } from "./CompilerDetector.mjs";

const importProjectSchema = z.object({
  body: z.object({ name: z.string().nonempty() }),
  file: zz.uploadedFile(),
});

async function getAccess(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session);
  res.json({ allowed: await hasAccess(userId) });
}

async function requireAccess(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session);
  if (!(await hasAccess(userId))) {
    return res.status(403).json({
      code: "disabled_by_admin",
      message: "bulk import is not available for this account",
    });
  }
  next();
}

// Same import as the single upload, then picks the compiler. The browser runs
// the test compile through the regular compile endpoint.
async function importProject(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session);
  // A request without a file is refused by the validation below, not a TypeError
  const zipPath = req.file?.path;
  try {
    const { body } = parseReq(req, importProjectSchema);
    const project =
      await ProjectUploadManager.promises.createProjectFromZipArchive(
        userId,
        Path.basename(body.name, ".zip"),
        zipPath,
      );
    const { mainDocument, compiler } = await detectSettings(project, userId);
    res.json({
      success: true,
      project_id: project._id,
      name: project.name,
      mainDocument,
      compiler,
    });
  } catch (err) {
    if (!(err instanceof InvalidZipFileError)) throw err;
    res
      .status(422)
      .json({ success: false, error: req.i18n.translate(err.message) });
  } finally {
    if (zipPath) await fs.unlink(zipPath).catch(() => {});
  }
}

async function detectSettings(project, userId) {
  let mainDocument = null;
  let compiler = project.compiler;
  try {
    const rootDoc =
      await ProjectRootDocManager.promises.ensureRootDocumentIsValid(
        project._id,
      );
    if (rootDoc) {
      mainDocument = rootDoc.rootResourcePath.replace(/^\//, "");
      const docs = await ProjectEntityHandler.promises.getAllDocs(project._id);
      const detected = detectCompiler(
        docs,
        rootDoc.rootResourcePath,
        await canUseTypst(userId),
      );
      if (detected && detected !== compiler) {
        await ProjectOptionsHandler.promises.setCompiler(project._id, detected);
        compiler = detected;
      }
    }
  } catch (err) {
    // The project itself was imported: keep it with the default settings
    logger.warn(
      { err, projectId: project._id },
      "could not detect settings of imported project",
    );
  }
  return { mainDocument, compiler };
}

export default {
  getAccess: expressify(getAccess),
  requireAccess: expressify(requireAccess),
  importProject: expressify(importProject),
};
