import Settings from '@overleaf/settings'

if (Settings.enablePythonRunner === undefined) {
  Settings.enablePythonRunner = process.env.PYTHON_RUNNER_ENABLED === 'true'
}

if (Settings.enablePythonRunner) {
  // Upstream's editor only looks for a Python runner behind this split test
  Settings.splitTestOverrides = {
    'overleaf-code': 'enabled',
    ...Settings.splitTestOverrides,
  }
}

export default Settings
