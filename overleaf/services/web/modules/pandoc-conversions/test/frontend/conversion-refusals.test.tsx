import { act, render, renderHook, screen } from "@testing-library/react";
import { expect } from "chai";
import fetchMock from "fetch-mock";
import sinon from "sinon";
import { GlobalToasts } from "@/features/ide-react/components/global-toasts";
import useConvertProject from "@/features/ide-react/hooks/use-convert-project";
import ImportDocumentModal from "@/features/project-list/components/new-project-button/import-document-modal";
import { ProjectContext } from "@/shared/context/project-context";
import { SplitTestProvider } from "@/shared/context/split-test-context";
import { UserSettingsProvider } from "@/shared/context/user-settings-context";

const REFUSED_TEXT = "Document conversion is not available for this account.";

describe("refused document conversions", function () {
  beforeEach(function () {
    window.metaAttributesCache.set("ol-csrfToken", "csrf");
    window.metaAttributesCache.set("ol-ExposedSettings", {
      maxUploadSize: 50 * 1024 * 1024,
      projectUploadTimeout: 5000,
    } as any);
    fetchMock.removeRoutes().clearHistory();
  });

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory();
  });

  async function exportWith(status: number, body: object) {
    fetchMock.get("begin:http", { status, body });
    render(<GlobalToasts />);
    const { result } = renderHook(
      () =>
        useConvertProject(
          "docx",
          { awaitBufferedOps: async () => {} } as any,
          () => ({ rootResourcePath: "main.tex" }) as any,
        ),
      {
        wrapper: ({ children }) => (
          <ProjectContext.Provider value={{ projectId: "p1" } as any}>
            {children}
          </ProjectContext.Provider>
        ),
      },
    );
    await act(async () => {
      await result.current();
    });
  }

  it("explains a refused export", async function () {
    await exportWith(403, { code: "conversion_unavailable" });
    await screen.findByText(REFUSED_TEXT);
    expect(screen.queryByText(/formatting we weren/)).to.be.null;
  });

  it("keeps the upstream message for other errors", async function () {
    await exportWith(422, { error: "pandoc: oops" });
    await screen.findByText("pandoc: oops");
  });

  it("explains a TeX Live version without the converter", async function () {
    await exportWith(422, { error: "no make4ht", code: "converter_missing" });
    await screen.findByText(/Choose another TeX Live version/);
    expect(screen.queryByText(/formatting we weren/)).to.be.null;
    expect(screen.queryByText("no make4ht")).to.be.null;
  });

  it("downloads the export without leaving the page", async function () {
    const clicked: HTMLAnchorElement[] = [];
    const onClick = (event: MouseEvent) => {
      event.preventDefault();
      clicked.push(event.target as HTMLAnchorElement);
    };
    document.addEventListener("click", onClick);
    try {
      await exportWith(200, { downloadUrl: "/project/p1/export.docx" });
    } finally {
      document.removeEventListener("click", onClick);
    }
    expect(clicked).to.have.length(1);
    expect(clicked[0].hasAttribute("download")).to.be.true;
    expect(new URL(clicked[0].href).pathname).to.equal(
      "/project/p1/export.docx",
    );
  });

  it("explains a refused import", async function () {
    // not in sinon's types
    const xhr = (sinon as any).useFakeXMLHttpRequest();
    xhr.onCreate = (request: any) => {
      request.onSend = () => {
        setTimeout(
          () => request.respond(403, {}, '{"code":"conversion_unavailable"}'),
          0,
        );
      };
    };
    try {
      const { baseElement } = render(
        <SplitTestProvider>
          <UserSettingsProvider>
            <ImportDocumentModal
              type="docx"
              onHide={() => {}}
              openProject={() => {}}
            />
          </UserSettingsProvider>
        </SplitTestProvider>,
      );
      const input = baseElement.querySelector(
        "input[type=file]",
      ) as HTMLInputElement;
      Object.defineProperty(input, "files", {
        value: [new File(["x"], "a.docx")],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await screen.findByText(REFUSED_TEXT);
    } finally {
      xhr.restore();
    }
  });
});
