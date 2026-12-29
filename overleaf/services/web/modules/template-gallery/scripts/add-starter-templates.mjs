// overleaf/services/web/modules/template-gallery/scripts/add-starter-templates.mjs
//
// Add the Typst starter templates to the gallery, owned by an admin user. Safe
// to run again: templates that are there already are skipped.
// Run from services/web inside the web container, after
// `source /etc/container_environment.sh` (it holds the history password):
//   node modules/template-gallery/scripts/add-starter-templates.mjs --email=admin@example.com

import minimist from 'minimist'
import { scriptRunner } from '../../../scripts/lib/ScriptRunner.mjs'
import '../app/src/ModuleSettings.mjs'
import { addStarterTemplates } from '../app/src/publish/StarterTemplates.mjs'

async function main() {
  const { email } = minimist(process.argv.slice(2), { string: ['email'] })
  if (!email) {
    throw new Error(
      'Usage: node modules/template-gallery/scripts/add-starter-templates.mjs --email=admin@example.com'
    )
  }
  for (const { name, status, error } of await addStarterTemplates({ email })) {
    console.log(`${name}: ${status}${error ? ` (${error.message})` : ''}`)
    if (error) process.exitCode = 1
  }
}

try {
  await scriptRunner(main)
  process.exit(process.exitCode ?? 0)
} catch (error) {
  console.error(error)
  process.exit(1)
}
