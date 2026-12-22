import { render, screen } from "@testing-library/react";
import { expect } from "chai";
import fetchMock from "fetch-mock";
import NewProjectButtonModal from "@/features/project-list/components/new-project-button/new-project-button-modal";
import BulkImportModalEntry from "../../frontend/js/components/bulk-import-modal-entry";
import { SplitTestProvider } from "@/shared/context/split-test-context";
import { UserSettingsProvider } from "@/shared/context/user-settings-context";

const ACCESS = "/project/new/bulk-import/access";

describe("bulk import modal", function () {
  beforeEach(function () {
    window.metaAttributesCache.set("ol-ExposedSettings", {
      maxUploadSize: 1024,
      bulkImportEnabled: true,
    } as any);
    fetchMock.removeRoutes().clearHistory();
  });

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory();
  });

  const renderEntry = () =>
    render(
      <SplitTestProvider>
        <UserSettingsProvider>
          <BulkImportModalEntry onHide={() => {}} openProject={() => {}} />
        </UserSettingsProvider>
      </SplitTestProvider>,
    );

  it("takes several ZIPs when the user has access", async function () {
    fetchMock.get(ACCESS, { allowed: true });
    renderEntry();
    await screen.findByText(/Add several \.zip files at once/);
  });

  it("keeps the single upload otherwise", async function () {
    fetchMock.get(ACCESS, { allowed: false });
    renderEntry();
    await screen.findByRole("button", { name: "Select a .zip file" });
    expect(screen.queryByText(/Add several \.zip files at once/)).to.be.null;
  });

  it("falls back to the single upload when the check fails", async function () {
    fetchMock.get(ACCESS, 500);
    renderEntry();
    await screen.findByRole("button", { name: "Select a .zip file" });
  });

  it("leaves the upstream window as it is when the feature is off", async function () {
    window.metaAttributesCache.set("ol-ExposedSettings", {
      maxUploadSize: 1024,
    } as any);
    render(
      <SplitTestProvider>
        <UserSettingsProvider>
          <NewProjectButtonModal modal="upload_project" onHide={() => {}} />
        </UserSettingsProvider>
      </SplitTestProvider>,
    );
    await screen.findByRole("button", { name: "Select a .zip file" });
    expect(fetchMock.callHistory.calls()).to.have.length(0);
  });
});
