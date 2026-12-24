import { expect } from "chai";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import fetchMock from "fetch-mock";
import AiAdminPage from "../../../../frontend/js/features/ai-assist/components/admin/ai-admin-page";

const MOCK_CONFIG = {
  provider: {
    type: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o",
    fastModel: "gpt-4o-mini",
    modelName: "",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    inputUsdPerMillion: 2.5,
    outputUsdPerMillion: 10,
    fastInputUsdPerMillion: 0.15,
    fastOutputUsdPerMillion: 0.6,
    hasApiKey: true,
  },
  fastProvider: null,
};

const MOCK_CONFIG_WITH_CREDITS = {
  ...MOCK_CONFIG,
  creditsConfig: { monthlyAllowance: 500, topUpExpiryDays: null },
};

const creditsUrl = /\/admin\/ai\/api\/credits(?:\?.*)?$/;
const creditRequestsUrl = /\/admin\/ai\/api\/credit-requests(?:\?.*)?$/;

function resetMeta() {
  window.metaAttributesCache?.clear();
  document.head.innerHTML =
    '<meta name="ol-csrfToken" content="csrf-token-123">';
  window.history.replaceState(null, "", "/admin/ai");
}

describe("Manage AI admin page", function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory();
    resetMeta();
  });

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory();
  });

  it("renders native page header, ol-tabs, and configured primary provider", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);

    const { container } = render(<AiAdminPage />);

    expect(await screen.findByRole("heading", { name: "Manage AI" })).to.exist;
    expect(container.querySelector(".ol-tabs")).to.exist;
    expect(screen.getByRole("tab", { name: "Providers & Models" })).to.exist;

    expect(await screen.findByText("Configured")).to.exist;
    expect(screen.getByText("Using primary")).to.exist;
    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    expect(modelInput.value).to.equal("gpt-4o");
  });

  it("says that a saved provider key has to be entered again, until it is changed", async function () {
    fetchMock.get("/admin/ai/api/config", {
      ...MOCK_CONFIG,
      provider: { ...MOCK_CONFIG.provider, apiKeyUnreadable: true },
    });
    render(<AiAdminPage />);

    expect(await screen.findAllByText(/A saved key can no longer be decrypted/)).to.not.be.empty;
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-new" } });
    expect(screen.queryAllByText(/A saved key can no longer be decrypted/)).to.be.empty;
  });

  it("says that a saved web search key has to be entered again, and shows why a save failed", async function () {
    const webSearch = {
      sourceMode: "custom",
      providers: { tavily: { enabled: true, apiKeys: ["••••••••"] } },
    };
    fetchMock.get("/admin/ai/api/web-tools", {
      webSearch,
      webToolsEnabled: true,
      secretsUnreadable: true,
    });
    fetchMock.put("/admin/ai/api/web-tools", {
      status: 400,
      body: { error: "Reason from the server" },
    });
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);

    expect(await screen.findByText(/A saved key can no longer be decrypted/)).to.exist;
    fireEvent.click(screen.getByRole("button", { name: "Disable web tools" }));
    expect(await screen.findByText("Reason from the server")).to.exist;
  });

  it("saves provider settings via PUT /admin/ai/api/config", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.put("/admin/ai/api/config", MOCK_CONFIG);

    render(<AiAdminPage />);

    await screen.findByText("Configured");
    fireEvent.click(
      screen.getByRole("button", { name: /save provider settings/i }),
    );

    expect(await screen.findByText("AI provider settings saved.")).to.exist;
    const putCall = fetchMock.callHistory.lastCall("/admin/ai/api/config", {
      method: "PUT",
    });
    expect(putCall).to.exist;
    const savedBody = JSON.parse(putCall?.options.body as string);
    expect(savedBody.provider.apiKey).to.equal("••••••••");
  });

  it("renders zero browser-native select, datalist, number/url inputs, or title tooltips on Providers & Models", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);

    const { container } = render(<AiAdminPage />);

    await screen.findByText("Configured");
    const form = container.querySelector("form");
    expect(form).to.exist;
    expect(form?.noValidate).to.equal(true);
    expect(container.querySelectorAll("select")).to.have.length(0);
    expect(container.querySelectorAll("datalist")).to.have.length(0);
    expect(container.querySelectorAll('input[type="number"]')).to.have.length(0);
    expect(container.querySelectorAll('input[type="url"]')).to.have.length(0);
    expect(container.querySelectorAll('[title]:not([title=""])')).to.have.length(
      0,
    );
  });

  it("auto-fetches models on dropdown open without a separate Fetch button, selects model verbatim, and supports refresh", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post("/ai-assist/providers/models", {
      models: [
        {
          id: "Qwen3.8 Max(auto)",
          label: "Qwen3.8 Max(auto)",
          contextWindow: 131072,
          maxOutputTokens: 16384,
        },
        {
          id: "gpt-4o-mini",
          label: "GPT-4o mini",
        },
      ],
    });

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    expect(screen.queryByRole("button", { name: /fetch models/i })).to.equal(
      null,
    );

    fireEvent.click(screen.getByRole("button", { name: /choose model id/i }));

    expect(
      await screen.findByRole("listbox", { name: "Model ID list" }),
    ).to.exist;
    expect(
      fetchMock.callHistory.calls("/ai-assist/providers/models"),
    ).to.have.length(1);

    fireEvent.click(
      screen.getByRole("button", { name: /refresh model id list/i }),
    );
    await waitFor(() =>
      expect(
        fetchMock.callHistory.calls("/ai-assist/providers/models"),
      ).to.have.length(2),
    );

    const option = await screen.findByRole("option", {
      name: /Qwen3\.8 Max\(auto\)/i,
    });
    fireEvent.click(option);

    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    expect(modelInput.value).to.equal("Qwen3.8 Max(auto)");
    const cwInput = screen.getByLabelText("Context window") as HTMLInputElement;
    expect(cwInput.value).to.equal("131072");
    const maxOutInput = screen.getByLabelText(
      "Max output tokens",
    ) as HTMLInputElement;
    expect(maxOutInput.value).to.equal("16384");
  });

  it("auto-fills contextWindow and maxOutputTokens for an already-selected model when models are fetched or refreshed", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post("/ai-assist/providers/models", {
      models: [
        {
          id: "gpt-4o",
          label: "GPT-4o",
          contextWindow: 128000,
          maxOutputTokens: 16384,
        },
        {
          id: "gpt-4o-mini",
          label: "GPT-4o mini",
          contextWindow: 64000,
          maxOutputTokens: 8192,
        },
      ],
    });

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    const cwInput = screen.getByLabelText("Context window") as HTMLInputElement;
    const maxOutInput = screen.getByLabelText(
      "Max output tokens",
    ) as HTMLInputElement;
    fireEvent.change(cwInput, { target: { value: "" } });
    fireEvent.change(maxOutInput, { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: /choose model id/i }));
    await screen.findByRole("listbox", { name: "Model ID list" });

    await waitFor(() => {
      expect(cwInput.value).to.equal("128000");
      expect(maxOutInput.value).to.equal("16384");
    });
  });

  it("silently auto-fetches limits on Model ID blur and suppresses silent fetch errors", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post(
      "/ai-assist/providers/models",
      {
        status: 502,
        body: { error: { code: "modelsUnsupported", message: "No /models" } },
      },
      { repeat: 1 },
    );

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    fireEvent.change(modelInput, { target: { value: "custom-model" } });
    fireEvent.blur(modelInput);

    await waitFor(() => {
      expect(
        fetchMock.callHistory.calls("/ai-assist/providers/models"),
      ).to.have.length(1);
    });
    expect(screen.queryByText("No /models")).to.equal(null);

    // Changing connection (baseUrl) resets the silent auto-fetch guard and populates limits on blur
    fetchMock.post(
      "/ai-assist/providers/models",
      {
        models: [
          {
            id: "claude-sonnet-4-5",
            label: "Claude Sonnet 4.5",
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        ],
      },
      { overwriteRoutes: false },
    );

    const baseUrlInput = screen.getByLabelText("Base URL") as HTMLInputElement;
    fireEvent.change(baseUrlInput, {
      target: { value: "https://gateway.example.com/v1" },
    });
    fireEvent.change(
      screen.getByLabelText(/^API key/i),
      { target: { value: "sk-new-key" } },
    );
    fireEvent.change(modelInput, { target: { value: "claude-sonnet-4-5" } });
    fireEvent.blur(modelInput);

    const cwInput = screen.getByLabelText("Context window") as HTMLInputElement;
    const maxOutInput = screen.getByLabelText(
      "Max output tokens",
    ) as HTMLInputElement;
    await waitFor(() => {
      expect(cwInput.value).to.equal("200000");
      expect(maxOutInput.value).to.equal("64000");
    });
  });

  it("populates contextWindow and maxOutputTokens when typing an exact loaded model ID", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post("/ai-assist/providers/models", {
      models: [
        {
          id: "gpt-4o",
          label: "GPT-4o",
          contextWindow: 128000,
          maxOutputTokens: 4096,
        },
        {
          id: "o3-mini",
          label: "o3-mini",
          contextWindow: 200000,
          maxOutputTokens: 100000,
        },
      ],
    });

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    fireEvent.click(screen.getByRole("button", { name: /choose model id/i }));
    await screen.findByRole("listbox", { name: "Model ID list" });

    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    fireEvent.change(modelInput, { target: { value: "o3-mini" } });

    const cwInput = screen.getByLabelText("Context window") as HTMLInputElement;
    const maxOutInput = screen.getByLabelText(
      "Max output tokens",
    ) as HTMLInputElement;
    expect(cwInput.value).to.equal("200000");
    expect(maxOutInput.value).to.equal("100000");
  });

  it("does not overwrite Primary contextWindow or maxOutputTokens when opening inline fast model picker", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post("/ai-assist/providers/models", {
      models: [
        {
          id: "gpt-4o",
          label: "GPT-4o",
          contextWindow: 999999,
          maxOutputTokens: 32768,
        },
      ],
    });

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    fireEvent.click(
      screen.getByRole("button", { name: /choose fast model id override/i }),
    );
    await screen.findByRole("listbox", {
      name: "Fast model ID override (optional) list",
    });

    const cwInput = screen.getByLabelText("Context window") as HTMLInputElement;
    const maxOutInput = screen.getByLabelText(
      "Max output tokens",
    ) as HTMLInputElement;
    expect(cwInput.value).to.equal("128000");
    expect(maxOutInput.value).to.equal("4096");
  });

  it('does not raise a configured deployment cap to a larger catalog value on refresh', async function () {
    fetchMock.get('/admin/ai/api/config', MOCK_CONFIG);
    fetchMock.post('/ai-assist/providers/models', { models: [
      { id: 'gpt-4o', label: 'Main', contextWindow: 1000000, maxOutputTokens: 64000 },
    ] });
    render(<AiAdminPage />);
    await screen.findByText('Configured');
    fireEvent.click(screen.getByRole('button', { name: /choose model id/i }));
    await screen.findByRole('option', { name: /Main/i });
    expect((screen.getByLabelText('Context window') as HTMLInputElement).value).to.equal('128000');
    expect((screen.getByLabelText('Max output tokens') as HTMLInputElement).value).to.equal('4096');
  });

  it('ignores a late catalog from the old endpoint even when model IDs match', async function () {
    fetchMock.get('/admin/ai/api/config', MOCK_CONFIG);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve });
    let started = false;
    fetchMock.post('/ai-assist/providers/models', async () => {
      started = true;
      await gate;
      return { models: [{ id: 'gpt-4o', label: 'Old deployment', contextWindow: 1000000 }] };
    });
    render(<AiAdminPage />);
    await screen.findByText('Configured');
    fireEvent.click(screen.getByRole('button', { name: /choose model id/i }));
    await waitFor(() => expect(started).to.equal(true));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://new.example/v1' } });
    await act(async () => { release(); await fetchMock.callHistory.flush(true) });
    expect((screen.getByLabelText('Context window') as HTMLInputElement).value).to.equal('');
    expect(screen.queryByRole('option', { name: /Old deployment/ })).to.equal(null);
  });

  it('saves the inline Fast model’s own discovered caps and clears them for an unknown ID', async function () {
    fetchMock.get('/admin/ai/api/config', MOCK_CONFIG);
    fetchMock.put('/admin/ai/api/config', MOCK_CONFIG);
    fetchMock.post('/ai-assist/providers/models', { models: [
      { id: 'fast-128k', label: 'Fast 128k', contextWindow: 128000, maxOutputTokens: 8192 },
    ] });
    render(<AiAdminPage />);
    await screen.findByText('Configured');
    fireEvent.click(screen.getByRole('button', { name: /choose fast model id override/i }));
    fireEvent.click(await screen.findByRole('option', { name: /Fast 128k/i }));
    const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
    expect(input('Fast context window').value).to.equal('128000');
    expect(input('Fast max output tokens').value).to.equal('8192');
    fireEvent.change(input('Fast context window'), { target: { value: '96000' } });
    fireEvent.click(screen.getByRole('button', { name: /save provider settings/i }));
    await waitFor(() => expect(fetchMock.callHistory.calls('/admin/ai/api/config', { method: 'PUT' })).to.have.length(1));
    const saved = JSON.parse(fetchMock.callHistory.lastCall('/admin/ai/api/config', { method: 'PUT' })!.options.body as string);
    expect(saved.provider).to.include({ fastModel: 'fast-128k', fastContextWindow: '96000', fastMaxOutputTokens: '8192', maxOutputTokens: '4096' });
    fireEvent.change(input('Fast model ID override (optional)'), { target: { value: 'unknown-fast' } });
    expect(input('Fast context window').value).to.equal('');
    expect(input('Fast max output tokens').value).to.equal('');
    fireEvent.change(input('Model ID'), { target: { value: 'unknown-main' } });
    expect(input('Context window').value).to.equal('');
    expect(input('Max output tokens').value).to.equal('');
  });

  it("blocks invalid save with inline React validation feedback", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    fireEvent.change(modelInput, { target: { value: "" } });
    fireEvent.click(
      screen.getByRole("button", { name: /save provider settings/i }),
    );

    expect(await screen.findByText("Model ID is required.")).to.exist;
    expect(
      fetchMock.callHistory.calls("/admin/ai/api/config", { method: "PUT" }),
    ).to.have.length(0);
  });

  it("runs two independent connection tests for primary and fast models in both inline and dedicated modes", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.post("/ai-assist/providers/test/primary", {
      ok: true,
      slot: "primary",
      model: "gpt-4o",
      latencyMs: 112,
      ttftMs: 95,
    });
    fetchMock.post(
      "/ai-assist/providers/test/fast",
      {
        status: 502,
        body: {
          error: {
            code: "providerEmptyResponse",
            message: "Fast model returned no text.",
          },
        },
      },
      { repeat: 1 },
    );

    render(<AiAdminPage />);
    await screen.findByText("Configured");

    fireEvent.click(
      screen.getByRole("button", { name: /test primary model/i }),
    );
    expect(
      await screen.findByText(
        /Primary model "gpt-4o" responded in 112 ms \(TTFT 95 ms\)\./i,
      ),
    ).to.exist;

    fireEvent.click(screen.getByRole("button", { name: /test fast model/i }));
    expect(
      await screen.findByText("The model answered without any text."),
    ).to.exist;
    // Primary result remains visible independently
    expect(
      screen.getByText(
        /Primary model "gpt-4o" responded in 112 ms \(TTFT 95 ms\)\./i,
      ),
    ).to.exist;

    const fastCall = fetchMock.callHistory.lastCall(
      "/ai-assist/providers/test/fast",
    );
    const fastBody = JSON.parse(fastCall?.options.body as string);
    expect(fastBody.slot).to.equal("fast");
    expect(fastBody.secretSlot).to.equal("primary");
    expect(fastBody.providerSettings.model).to.equal("gpt-4o-mini");

    // Switch to dedicated fast provider and test independently
    fireEvent.click(
      screen.getByLabelText(
        /use a separate provider or endpoint for fast editor tools/i,
      ),
    );
    const fastModelInput = screen.getByLabelText(
      "Fast model ID",
    ) as HTMLInputElement;
    fireEvent.change(fastModelInput, { target: { value: "qwen2.5:7b" } });

    fetchMock.post(
      "/ai-assist/providers/test/fast",
      {
        ok: true,
        slot: "fast",
        model: "qwen2.5:7b",
        latencyMs: 84,
        ttftMs: 70,
      },
      { overwriteRoutes: false },
    );

    fireEvent.click(screen.getByRole("button", { name: /test fast model/i }));
    expect(
      await screen.findByText(
        /Fast model "qwen2\.5:7b" responded in 84 ms \(TTFT 70 ms\)\./i,
      ),
    ).to.exist;

    const dedicatedCall = fetchMock.callHistory.lastCall(
      "/ai-assist/providers/test/fast",
    );
    const dedicatedBody = JSON.parse(dedicatedCall?.options.body as string);
    expect(dedicatedBody.secretSlot).to.equal("fast");
    expect(dedicatedBody.providerSettings.model).to.equal("qwen2.5:7b");
  });

  it("confirms before clearing provider settings", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.put("/admin/ai/api/config", {
      provider: null,
      fastProvider: null,
    });

    render(<AiAdminPage />);

    await screen.findByText("Configured");
    fireEvent.click(screen.getByRole("button", { name: /^clear providers$/i }));

    expect(
      fetchMock.callHistory.calls("/admin/ai/api/config", { method: "PUT" }),
    ).to.have.length(0);

    expect(await screen.findByRole("heading", { name: "Clear AI providers" }))
      .to.exist;

    const confirmButtons = screen.getAllByRole("button", {
      name: /^clear providers$/i,
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    expect(await screen.findByText("AI provider configuration cleared.")).to
      .exist;

    const putCall = fetchMock.callHistory.lastCall("/admin/ai/api/config", {
      method: "PUT",
    });
    const body = JSON.parse(putCall?.options.body as string);
    expect(body).to.deep.equal({ provider: null, fastProvider: null });
  });

  it("saves model rates per 1M tokens with the provider settings", async function () {
    const config = {
      ...MOCK_CONFIG,
      provider: {
        ...MOCK_CONFIG.provider,
        inputUsdPerMillion: 2.5,
        outputUsdPerMillion: 10,
      },
    };
    fetchMock.get("/admin/ai/api/config", config);
    fetchMock.put("/admin/ai/api/config", config);

    render(<AiAdminPage />);

    await screen.findByText("Configured");
    const [inputRate] = screen.getAllByLabelText("Input USD / 1M tokens") as HTMLInputElement[];
    const [outputRate] = screen.getAllByLabelText("Output USD / 1M tokens") as HTMLInputElement[];
    expect(inputRate.value).to.equal("2.5");
    expect(outputRate.value).to.equal("10");
    fireEvent.click(
      screen.getByRole("button", { name: /save provider settings/i }),
    );

    expect(await screen.findByText("AI provider settings saved.")).to.exist;
    const putCall = fetchMock.callHistory.lastCall("/admin/ai/api/config", {
      method: "PUT",
    });
    const savedBody = JSON.parse(putCall?.options.body as string);
    expect(savedBody.provider.inputUsdPerMillion).to.equal("2.5");
    expect(savedBody.provider.outputUsdPerMillion).to.equal("10");
  });

  it("shows the Credits tab with the credit settings, requests and balances", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG_WITH_CREDITS);
    fetchMock.get(creditsUrl, { page: 1, limit: 20, total: 0, users: [] });
    fetchMock.get(creditRequestsUrl, {
      requests: [],
      pendingCount: 0,
      page: 1,
      limit: 20,
      total: 0,
    });
    window.history.replaceState(null, "", "/admin/ai?tab=credits");
    render(<AiAdminPage />);

    expect(await screen.findByRole("tab", { name: "Credits" })).to.exist;
    expect(
      (screen.getByLabelText("Monthly credits for every user") as HTMLInputElement).value,
    ).to.equal("500");
    expect(
      (screen.getByLabelText("Wallet credits expiry (days)") as HTMLInputElement).value,
    ).to.equal("");
    expect(await screen.findByText("No requests match these filters.")).to.exist;
  });

  it("saves the monthly credits and wallet expiry with PUT /admin/ai/api/config", async function () {
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG_WITH_CREDITS);
    fetchMock.put("/admin/ai/api/config", {
      ...MOCK_CONFIG_WITH_CREDITS,
      creditsConfig: { monthlyAllowance: 800, topUpExpiryDays: 90 },
    });
    fetchMock.get(creditsUrl, { page: 1, limit: 20, total: 0, users: [] });
    fetchMock.get(creditRequestsUrl, {
      requests: [],
      pendingCount: 0,
      page: 1,
      limit: 20,
      total: 0,
    });
    window.history.replaceState(null, "", "/admin/ai?tab=credits");
    render(<AiAdminPage />);

    await screen.findByLabelText("Monthly credits for every user");
    fireEvent.change(screen.getByLabelText("Monthly credits for every user"), {
      target: { value: "800" },
    });
    fireEvent.change(screen.getByLabelText("Wallet credits expiry (days)"), {
      target: { value: "90" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save credit settings" }));

    expect(await screen.findByText("Credit settings saved.")).to.exist;
    const putCall = fetchMock.callHistory.lastCall("/admin/ai/api/config", {
      method: "PUT",
    });
    expect(JSON.parse(putCall?.options.body as string)).to.deep.equal({
      creditsConfig: { monthlyAllowance: 800, topUpExpiryDays: 90 },
    });
  });
});

describe("Manage AI web tools", function () {
  const defaults = {
    webSearch: null,
    webToolsEnabled: false,
    serverSearchEnabled: false,
  };
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory();
    resetMeta();
    fetchMock.get("/admin/ai/api/config", MOCK_CONFIG);
    fetchMock.get("/admin/ai/api/web-tools", defaults);
  });
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory();
  });

  it("supports keyboard navigation and shows the deployment switch", async function () {
    render(<AiAdminPage />);
    const providers = await screen.findByRole("tab", {
      name: "Providers & Models",
    });
    fireEvent.keyDown(providers, { key: "End" });
    expect(
      await screen.findByText(/disabled by the AI_ASSIST_WEB_TOOLS_ENABLED/),
    ).to.exist;
    expect(
      screen
        .getByRole("tab", { name: "Web Tools" })
        .getAttribute("aria-selected"),
    ).to.equal("true");
    expect(screen.getAllByText("Deployment defaults")).to.exist;
  });

  it("cancels provider editing without saving", async function () {
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Configure providers" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Configure providers" })).to
      .exist;
    expect(
      fetchMock.callHistory.calls("/admin/ai/api/web-tools", { method: "PUT" }),
    ).to.have.length(0);
  });

  it("shows an error and retains the editor after a failed save", async function () {
    fetchMock.removeRoutes();
    fetchMock.get("/admin/ai/api/web-tools", {
      ...defaults,
      webSearch: {
        sourceMode: "custom",
        providers: { tavily: { enabled: true, apiKeys: ["saved-key"] } },
      },
    });
    fetchMock.put("/admin/ai/api/web-tools", {
      status: 500,
      body: { message: "Save failed" },
    });
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Configure providers" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        fetchMock.callHistory.calls("/admin/ai/api/web-tools", {
          method: "PUT",
        }),
      ).to.have.length(1),
    );
    expect((await screen.findAllByRole("alert")).length).to.be.greaterThan(1);
    expect(screen.getByRole("button", { name: "Cancel" })).to.exist;
  });

  it("preserves saved providers when disabling and re-enables them", async function () {
    const providers = { tavily: { enabled: true, apiKeys: ["saved-key"] } };
    const custom = { sourceMode: "custom", providers };
    const disabled = { sourceMode: "disabled", providers };
    fetchMock.removeRoutes();
    fetchMock.get("/admin/ai/api/web-tools", {
      ...defaults,
      webSearch: custom,
    });
    fetchMock.put(
      "/admin/ai/api/web-tools",
      { ...defaults, webSearch: disabled },
      { repeat: 1 },
    );
    fetchMock.put(
      "/admin/ai/api/web-tools",
      { ...defaults, webSearch: custom },
      { overwriteRoutes: false },
    );
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Disable web tools" }),
    );
    const enable = await screen.findByRole("button", {
      name: "Enable saved providers",
    });
    let call = fetchMock.callHistory.lastCall("/admin/ai/api/web-tools", {
      method: "PUT",
    });
    expect(JSON.parse(call?.options.body as string)).to.deep.equal({
      webSearch: disabled,
    });
    fireEvent.click(enable);
    await screen.findAllByText("Custom providers");
    call = fetchMock.callHistory.lastCall("/admin/ai/api/web-tools", {
      method: "PUT",
    });
    expect(JSON.parse(call?.options.body as string)).to.deep.equal({
      webSearch: custom,
    });
  });

  it("requires confirmation before deleting saved providers and credentials", async function () {
    const providers = { tavily: { enabled: true, apiKeys: ["saved-key"] } };
    fetchMock.removeRoutes();
    fetchMock.get("/admin/ai/api/web-tools", {
      ...defaults,
      webSearch: { sourceMode: "custom", providers },
    });
    fetchMock.put("/admin/ai/api/web-tools", defaults);
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Use deployment defaults" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Restore deployment defaults?",
      }),
    ).to.exist;
    expect(
      fetchMock.callHistory.calls("/admin/ai/api/web-tools", { method: "PUT" }),
    ).to.have.length(0);
    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    await screen.findAllByText("Deployment defaults");
    const call = fetchMock.callHistory.lastCall("/admin/ai/api/web-tools", {
      method: "PUT",
    });
    expect(JSON.parse(call?.options.body as string)).to.deep.equal({
      webSearch: null,
    });
  });

  it("disables web tools and restores deployment defaults via admin API", async function () {
    fetchMock.put(
      "/admin/ai/api/web-tools",
      { ...defaults, webSearch: { sourceMode: "disabled", providers: {} } },
      { repeat: 1 },
    );
    fetchMock.put("/admin/ai/api/web-tools", defaults, {
      overwriteRoutes: false,
    });
    window.history.replaceState(null, "", "/admin/ai?tab=web-tools");
    render(<AiAdminPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable web tools" }),
    );
    await screen.findByText("Disabled");
    let call = fetchMock.callHistory.lastCall("/admin/ai/api/web-tools", {
      method: "PUT",
    });
    expect(JSON.parse(call?.options.body as string)).to.deep.equal({
      webSearch: { sourceMode: "disabled", providers: {} },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Use deployment defaults" }),
    );
    await screen.findAllByText("Deployment defaults");
    call = fetchMock.callHistory.lastCall("/admin/ai/api/web-tools", {
      method: "PUT",
    });
    expect(JSON.parse(call?.options.body as string)).to.deep.equal({
      webSearch: null,
    });
  });
});
