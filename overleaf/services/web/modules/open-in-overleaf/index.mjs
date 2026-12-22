import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import OpenInOverleafRouter from './app/src/OpenInOverleafRouter.mjs'

// "Open in" import API: external sites load LaTeX snippets, files or zipped
// projects into a new project with POST|GET /docs, documented at /devs.
const OpenInOverleafModule = {
  name: 'open-in-overleaf',
  router: {
    apply(webRouter) {
      if (!Settings.enableOpenInOverleaf) return
      OpenInOverleafRouter.apply(webRouter)
    },
  },
}

export default OpenInOverleafModule
