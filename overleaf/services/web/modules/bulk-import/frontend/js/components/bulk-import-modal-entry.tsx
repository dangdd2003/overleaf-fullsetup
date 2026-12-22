import { lazy, Suspense, useEffect, useState } from "react";
import { getJSON } from "@/infrastructure/fetch-json";
import { FullSizeLoadingSpinner } from "@/shared/components/loading-spinner";
import { debugConsole } from "@/utils/debugging";

// Uppy is large: load it when the modal opens, as the single upload does
const BulkImportModal = lazy(() => import("./bulk-import-modal"));
const UploadProjectModal = lazy(
  () =>
    import("@/features/project-list/components/new-project-button/upload-project-modal"),
);

export default function BulkImportModalEntry(props: {
  onHide: () => void;
  openProject: (id: string) => void;
}) {
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getJSON<{ allowed: boolean }>("/project/new/bulk-import/access", {
      signal: controller.signal,
    })
      .then((response) => setAllowed(response.allowed))
      .catch((error) => {
        debugConsole.error(error);
        // The single upload always works
        if (!controller.signal.aborted) setAllowed(false);
      });
    return () => controller.abort();
  }, []);

  const spinner = <FullSizeLoadingSpinner delay={500} />;
  if (allowed === null) return spinner;
  return (
    <Suspense fallback={spinner}>
      {allowed ? (
        <BulkImportModal {...props} />
      ) : (
        <UploadProjectModal {...props} />
      )}
    </Suspense>
  );
}
