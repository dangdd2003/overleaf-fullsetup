const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const settingsPath = path.resolve(__dirname, "../config/settings.js");
const ENV_KEYS = ["PANDOC_CONVERSIONS_ENABLED", "ENABLE_PANDOC_CONVERSIONS"];
const FLAGS = [
  "import-docx",
  "import-markdown",
  "export-docx",
  "export-markdown",
  "export-html",
];

function loadSettings(env = {}) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  delete require.cache[settingsPath];
  const settings = require(settingsPath);
  for (const key of ENV_KEYS) delete process.env[key];
  return settings;
}

test("Pandoc conversions are off by default", () => {
  for (const env of [{}, { PANDOC_CONVERSIONS_ENABLED: "false" }]) {
    const settings = loadSettings(env);
    assert.equal(settings.enablePandocConversions, false);
    assert.deepEqual(settings.splitTestOverrides, {
      "themed-modals": "enabled",
      "revert-file": "enabled",
      "revert-project": "enabled",
      "history-ranges-support": "enabled",
      "word-count-client": "enabled",
      "intermittent-connection-improvements": "enabled",
    });
  }
});

test("offline editing is on, with the longer limit for every user", () => {
  const settings = loadSettings();
  assert.equal(
    settings.splitTestOverrides["intermittent-connection-improvements"],
    "enabled",
  );
  assert.equal(settings.defaultFeatures.offlineMode, true);
  assert.equal(settings.docOpsMaxLength, 1000);
});

for (const key of ENV_KEYS) {
  test(`${key}=true turns on the backend and all five interface flags`, () => {
    const settings = loadSettings({
      PANDOC_CONVERSIONS_ENABLED: "false",
      ENABLE_PANDOC_CONVERSIONS: "false",
      [key]: "true",
    });
    assert.equal(settings.enablePandocConversions, true);
    for (const flag of FLAGS) {
      assert.equal(settings.splitTestOverrides[flag], "enabled", flag);
    }
    assert.equal(settings.splitTestOverrides["themed-modals"], "enabled");
  });
}
