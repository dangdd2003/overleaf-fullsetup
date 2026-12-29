import CrossReferencesRouter from './app/src/CrossReferencesRouter.mjs'

// Previews what \ref and \cite point to, and renames names across files
const CrossReferencesModule = {
  name: 'cross-references',
  router: CrossReferencesRouter,
}

export default CrossReferencesModule
