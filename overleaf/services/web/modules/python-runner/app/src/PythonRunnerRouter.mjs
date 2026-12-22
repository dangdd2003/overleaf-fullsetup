import { expressify } from '@overleaf/promise-utils'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import PythonRunnerController from './PythonRunnerController.mjs'

const PythonRunnerRouter = {
  apply(webRouter) {
    webRouter.get(
      '/python-runner/access',
      AuthenticationController.requireLogin(),
      expressify(PythonRunnerController.getAccess)
    )
    webRouter.get(
      '/python-runner/worker.js',
      AuthenticationController.requireLogin(),
      expressify(PythonRunnerController.getWorker)
    )
    webRouter.get(
      '/python-runner/jedi-worker.js',
      AuthenticationController.requireLogin(),
      expressify(PythonRunnerController.getJediWorker)
    )
  },
}

export default PythonRunnerRouter
