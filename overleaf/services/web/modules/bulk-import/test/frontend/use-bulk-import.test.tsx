import { act, renderHook, waitFor } from "@testing-library/react";
import { expect } from "chai";
import fetchMock from "fetch-mock";
import sinon from "sinon";
import { useBulkImport } from "../../frontend/js/hooks/use-bulk-import";

type Respond = (name: string) => [number, object];

// Uppy uploads with XMLHttpRequest, which fetch-mock does not cover
function fakeUploads(respond: Respond) {
  // not in sinon's types
  const xhr = (sinon as any).useFakeXMLHttpRequest();
  const uploads: string[] = [];
  xhr.onCreate = (request: any) => {
    request.onSend = () => {
      setTimeout(() => {
        const form = request.requestBody as unknown as FormData;
        const name = form.get("name") as string;
        uploads.push(name);
        const [status, body] = respond(name);
        request.respond(
          status,
          { "Content-Type": "application/json" },
          JSON.stringify(body),
        );
      }, 0);
    };
  };
  return { xhr, uploads };
}

const imported = (name: string, extra = {}): [number, object] => [
  200,
  {
    success: true,
    project_id: `id-${name}`,
    name: name.replace(".zip", ""),
    mainDocument: "main.tex",
    compiler: "xelatex",
    ...extra,
  },
];
const zip = (name: string) => ({
  name,
  type: "application/zip",
  data: new File([name], name, { type: "application/zip" }),
});

describe("useBulkImport", function () {
  let fake: ReturnType<typeof fakeUploads>;

  beforeEach(function () {
    window.metaAttributesCache.set("ol-csrfToken", "csrf");
    window.metaAttributesCache.set("ol-ExposedSettings", {
      maxUploadSize: 1024,
      projectUploadTimeout: 5000,
    } as any);
    fetchMock.removeRoutes().clearHistory();
  });

  afterEach(function () {
    fake.xhr.restore();
    fetchMock.removeRoutes().clearHistory();
  });

  function start(respond: Respond, names: string[]) {
    fake = fakeUploads(respond);
    const openProject = sinon.spy();
    const hook = renderHook(() => useBulkImport(openProject));
    act(() => hook.result.current.uppy.addFiles(names.map(zip) as any));
    const statuses = () => hook.result.current.rows.map((row) => row.status);
    return { ...hook, openProject, statuses };
  }

  it("imports several ZIPs and test-compiles each", async function () {
    fetchMock.post("/project/id-a.zip/compile", {
      body: { status: "success" },
    });
    fetchMock.post("/project/id-b.zip/compile", {
      body: { status: "success", stats: { "latexmk-errors": 1 } },
    });
    fetchMock.post("/project/id-c.zip/compile", {
      body: { status: "failure" },
    });
    const { result, statuses, openProject } = start(
      (name) =>
        name === "d.zip"
          ? imported(name, { mainDocument: null })
          : name === "e.zip"
            ? [422, { success: false, error: "Bad ZIP" }]
            : imported(name),
      ["a.zip", "b.zip", "c.zip", "d.zip", "e.zip"],
    );
    await waitFor(() =>
      expect(statuses()).to.deep.equal([
        "compiled",
        "compiled-with-errors",
        "compile-failed",
        "no-main-document",
        "import-failed",
      ]),
    );
    expect(result.current.rows[0]).to.include({
      name: "a",
      compiler: "xelatex",
      mainDocument: "main.tex",
    });
    expect(result.current.rows[4].error).to.equal("Bad ZIP");
    expect(openProject.called).to.be.false;
  });

  it("opens a ZIP added on its own", async function () {
    const { openProject } = start(imported, ["a.zip"]);
    await waitFor(
      () => expect(openProject.calledOnceWith("id-a.zip")).to.be.true,
    );
    expect(fetchMock.callHistory.calls()).to.have.length(0);
  });
});
