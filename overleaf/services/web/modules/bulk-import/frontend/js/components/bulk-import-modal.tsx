import { useCallback } from "react";
import { Dashboard } from "@uppy/react";
import { useTranslation } from "react-i18next";
import MaterialIcon from "@/shared/components/material-icon";
import OLButton from "@/shared/components/ol/ol-button";
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from "@/shared/components/ol/ol-modal";
import OLSpinner from "@/shared/components/ol/ol-spinner";
import OLTable from "@/shared/components/ol/ol-table";
import { useFeatureFlag } from "@/shared/context/split-test-context";
import { useActiveOverallTheme } from "@/shared/hooks/use-active-overall-theme";
import { useLocation } from "@/shared/hooks/use-location";
import { ImportRow, useBulkImport } from "../hooks/use-bulk-import";

import "@uppy/core/dist/style.css";
import "@uppy/dashboard/dist/style.css";
import "../../stylesheets/bulk-import.scss";

const COMPILER_LABELS: Record<string, string> = {
  pdflatex: "pdfLaTeX",
  latex: "LaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
  phitex: "PhiTeX",
  typst: "Typst",
};

function BulkImportModal({
  onHide,
  openProject,
}: {
  onHide: () => void;
  openProject: (id: string) => void;
}) {
  const { t } = useTranslation();
  const themed = useFeatureFlag("themed-modals");
  const uppyTheme = useActiveOverallTheme("themed-modals");
  const location = useLocation();
  const { uppy, rows } = useBulkImport(openProject);

  const isBusy = rows.some((row) =>
    ["importing", "queued", "compiling"].includes(row.status),
  );

  const handleHide = useCallback(() => {
    onHide();
    // Show the new projects in the list behind the window
    if (rows.some((row) => row.projectId)) location.reload();
  }, [location, onHide, rows]);

  return (
    <OLModal
      show
      animation
      onHide={handleHide}
      id="upload-project-modal"
      backdrop="static"
      size={rows.length > 0 ? "lg" : undefined}
      themed={themed}
    >
      <OLModalHeader>
        <OLModalTitle as="h3">{t("upload_zipped_project")}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <p>{t("bulk_import_description")}</p>
        <Dashboard
          uppy={uppy}
          proudlyDisplayPoweredByUppy={false}
          showLinkToFileUploadResult={false}
          hideUploadButton
          disableStatusBar
          showSelectedFiles={false}
          width="100%"
          height={rows.length > 0 ? 180 : 300}
          locale={{
            strings: {
              browseFiles: t("select_zip_files"),
              dropPasteFiles: `%{browseFiles} \n\n ${t("or_drag_zip_files")}`,
            },
          }}
          className="project-list-upload-project-modal-uppy-dashboard"
          theme={uppyTheme}
        />
        {rows.length > 0 && (
          <div className="bulk-import-results">
            <OLTable container={false} size="sm">
              <thead>
                <tr>
                  <th>{t("project_name")}</th>
                  <th>{t("main_document")}</th>
                  <th>{t("compiler")}</th>
                  <th>{t("status")}</th>
                  <th aria-label={t("open_project")} />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>{row.mainDocument}</td>
                    <td>{row.compiler && COMPILER_LABELS[row.compiler]}</td>
                    <td aria-live="polite">
                      <Status row={row} />
                    </td>
                    <td className="bulk-import-open">
                      {row.projectId && (
                        <a
                          href={`/project/${row.projectId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`${t("open_project")}: ${row.name}`}
                        >
                          {t("open_project")}
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </OLTable>
          </div>
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={handleHide}>
          {rows.length === 0 || isBusy ? t("cancel") : t("close")}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  );
}

function Status({ row }: { row: ImportRow }) {
  const { t } = useTranslation();
  switch (row.status) {
    case "queued":
      return <StatusText>{t("queued")}</StatusText>;
    case "importing":
      return <StatusText busy>{t("importing")}</StatusText>;
    case "compiling":
      return <StatusText busy>{t("compiling")}</StatusText>;
    case "compiled":
      return (
        <StatusText icon="check_circle" tone="positive">
          {t("test_compile_succeeded")}
        </StatusText>
      );
    case "compiled-with-errors":
      return (
        <StatusText icon="warning" tone="warning">
          {t("test_compile_had_errors")}
        </StatusText>
      );
    case "compile-failed":
      return (
        <StatusText icon="error" tone="danger">
          {t("test_compile_failed")}
        </StatusText>
      );
    case "timedout":
      return (
        <StatusText icon="error" tone="danger">
          {t("timedout")}
        </StatusText>
      );
    case "no-main-document":
      return (
        <StatusText icon="warning" tone="warning">
          {t("no_main_document_found")}
        </StatusText>
      );
    case "not-tested":
      return (
        <StatusText icon="warning" tone="warning">
          {t("test_compile_not_run")}
        </StatusText>
      );
    case "import-failed":
      return (
        <StatusText icon="error" tone="danger">
          {row.error || t("import_failed")}
        </StatusText>
      );
  }
}

function StatusText({
  busy,
  icon,
  tone = "secondary",
  children,
}: {
  busy?: boolean;
  icon?: string;
  tone?: "secondary" | "positive" | "warning" | "danger";
  children: React.ReactNode;
}) {
  return (
    <span className={`bulk-import-status bulk-import-status-${tone}`}>
      {busy && <OLSpinner size="sm" />}
      {icon && <MaterialIcon type={icon} />}
      <span>{children}</span>
    </span>
  );
}

export default BulkImportModal;
