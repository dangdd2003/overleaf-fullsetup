const services = require('./services')

// Downloads can fail for a moment, so try a command up to three times
const retry = command =>
  `for i in 1 2 3; do ${command} && break; [ $i -lt 3 ] || exit 1; sleep 15; done`

// Yarn keeps the archives of packages that it no longer installs (webpack,
// Storybook, ...), over 1 GB. Remove those that .pnp.cjs does not name
const removeUnusedArchives = String.raw`(cd .yarn/cache && ls | grep -vxFf <(grep -oE '\.yarn/cache/[^/"\\]+\.zip' ../../.pnp.cjs | cut -d/ -f3) | xargs -r rm)`

console.log('#!/bin/bash')
console.log('set -ex')

switch (process.argv.pop()) {
  case 'install':
    // .yarnrc.yml asks for the binaries of macOS and both architectures, for
    // development. The image needs its own only
    console.log('yarn config unset supportedArchitectures')
    console.log(retry('yarn workspaces focus --all --production'))
    console.log(removeUnusedArchives)
    break
  case 'install-dev':
    console.log('yarn config unset supportedArchitectures')
    console.log('export CYPRESS_INSTALL_BINARY=0')
    console.log(retry('yarn install'))
    break
  case 'pyodide':
    console.log('pushd services/web')
    console.log(retry('yarn pyodide:fetch'))
    console.log('popd')
    break
  case 'compile-web':
    console.log('pushd services/web')
    console.log('yarn run precompile-pug &')
    console.log('pug_precompile=$!')
    console.log('yarn run webpack:production')
    console.log('wait "$pug_precompile"')
    console.log('popd')
    break
  case 'compile':
    for (const service of services) {
      console.log('pushd', `services/${service.name}`)
      switch (service.name) {
        case 'web':
          // precompile pug in background
          console.log('yarn run precompile-pug &')
          console.log('pug_precompile=$!')

          // Avoid downloading of cypress
          console.log('export CYPRESS_INSTALL_BINARY=0')

          // install webpack and frontend dependencies
          console.log(retry('yarn install'))
          // Pyodide is a dev dependency and is only available during compilation.
          console.log(retry('yarn pyodide:fetch'))
          // run webpack
          console.log('yarn run webpack:production')
          // uninstall webpack and frontend dependencies
          console.log('yarn workspaces focus --all --production')

          // Wait for pug precompile to finish
          console.log('wait "$pug_precompile"')
          break
        default:
          console.log(`echo ${service.name} does not require a compilation`)
      }
      console.log('popd')
    }
    console.log(removeUnusedArchives)
    break
  default:
    console.error('unknown command')
    console.log('exit 101')
    process.exit(101)
}
