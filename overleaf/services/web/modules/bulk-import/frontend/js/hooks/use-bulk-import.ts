import { getUppyLocale } from "@/shared/utils/uppy-locale";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Uppy from "@uppy/core";
import XHRUpload from "@uppy/xhr-upload";
import { postJSON } from "@/infrastructure/fetch-json";
import getMeta from "@/utils/meta";

// Keep in line with the rate limit in BulkImportRouter.mjs
const MAX_FILES = 50;

export type ImportStatus =
  | "queued"
  | "importing"
  | "import-failed"
  | "compiling"
  | "compiled"
  | "compiled-with-errors"
  | "compile-failed"
  | "timedout"
  | "no-main-document"
  | "not-tested";

export type ImportRow = {
  id: string;
  name: string;
  status: ImportStatus;
  error?: string;
  projectId?: string;
  mainDocument?: string | null;
  compiler?: string;
};

type ImportResponse = {
  project_id: string;
  name: string;
  mainDocument: string | null;
  compiler: string;
};

type CompileResponse = {
  status?: string;
  stats?: Record<string, number>;
};

function getCompileStatus({ status, stats }: CompileResponse): ImportStatus {
  switch (status) {
    case "success":
      return stats?.["latexmk-errors"] ? "compiled-with-errors" : "compiled";
    case "failure":
    case "stopped-on-first-error":
    case "resource-limit":
      return "compile-failed";
    case "timedout":
      return "timedout";
    default:
      // e.g. the compiler is busy or unavailable: says nothing about the project
      return "not-tested";
  }
}

/**
 * Uploads each added ZIP as its own project, one at a time, and test-compiles
 * the results, also one at a time. A ZIP added on its own opens straight away
 * like the single upload: the editor compiles it on load.
 */
export function useBulkImport(openProject: (id: string) => void) {
  const { maxUploadSize, projectUploadTimeout } = getMeta("ol-ExposedSettings");
  const [rows, setRows] = useState<ImportRow[]>([]);
  const compiles = useRef<Promise<void>>(Promise.resolve());
  const abortController = useRef<AbortController | null>(null);

  const updateRow = useCallback((id: string, changes: Partial<ImportRow>) => {
    setRows((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...changes } : row)),
    );
  }, []);

  const testCompile = useCallback(
    async (id: string, projectId: string) => {
      const signal = abortController.current?.signal;
      if (signal?.aborted) return;
      updateRow(id, { status: "compiling" });
      let status: ImportStatus;
      try {
        status = getCompileStatus(
          await postJSON<CompileResponse>(`/project/${projectId}/compile`, {
            body: { check: "silent", draft: false },
            signal,
            swallowAbortError: false,
          }),
        );
      } catch {
        status = "not-tested";
      }
      updateRow(id, { status });
    },
    [updateRow],
  );

  const { t } = useTranslation();
  const [uppy] = useState(() =>
    new Uppy({
      autoProceed: true,
      locale: getUppyLocale(t),
      restrictions: {
        maxNumberOfFiles: MAX_FILES,
        maxFileSize: maxUploadSize,
        allowedFileTypes: [".zip"],
      },
    }).use(XHRUpload, {
      endpoint: "/project/new/bulk-import",
      headers: { "X-CSRF-TOKEN": getMeta("ol-csrfToken") },
      limit: 1,
      fieldName: "qqfile",
      timeout: projectUploadTimeout,
    }),
  );

  const onSuccess = useCallback(
    (id: string, response: ImportResponse) => {
      const { project_id: projectId, name, mainDocument, compiler } = response;
      if (uppy.getFiles().length === 1) {
        openProject(projectId);
        return;
      }
      updateRow(id, {
        name,
        projectId,
        mainDocument,
        compiler,
        status: mainDocument ? "queued" : "no-main-document",
      });
      if (mainDocument) {
        compiles.current = compiles.current.then(() =>
          testCompile(id, projectId),
        );
      }
    },
    [openProject, testCompile, updateRow, uppy],
  );
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    abortController.current = new AbortController();
    const onFileAdded = (file: { id: string; name: string }) => {
      setRows((rows) => [
        ...rows,
        { id: file.id, name: file.name, status: "importing" },
      ]);
    };
    const onUploadSuccess = (file: any, response: any) => {
      onSuccessRef.current(file.id, response.body);
    };
    const onUploadError = (file: any, _error: unknown, response: any) => {
      updateRow(file.id, {
        status: "import-failed",
        error: response?.body?.error,
      });
    };
    uppy.on("file-added", onFileAdded);
    uppy.on("upload-success", onUploadSuccess);
    uppy.on("upload-error", onUploadError);
    return () => {
      uppy.off("file-added", onFileAdded);
      uppy.off("upload-success", onUploadSuccess);
      uppy.off("upload-error", onUploadError);
      // Closing the window stops what has not been imported or compiled yet
      uppy.cancelAll();
      abortController.current?.abort();
    };
  }, [uppy, updateRow]);

  return { uppy, rows };
}
