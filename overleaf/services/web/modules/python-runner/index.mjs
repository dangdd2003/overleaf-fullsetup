import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import PythonRunnerRouter from './app/src/PythonRunnerRouter.mjs'

// Runs a project's .py files in the user's browser with Pyodide
const PythonRunnerModule = {
  name: 'python-runner',
  router: {
    apply(webRouter) {
      if (!Settings.enablePythonRunner) return
      PythonRunnerRouter.apply(webRouter)
    },
  },
}

export default PythonRunnerModule
