const services = require('./services')

// Downloads can fail for a moment, so try a command up to three times
const retry = command =>
  `for i in 1 2 3; do ${command} && break; [ $i -lt 3 ] || exit 1; sleep 15; done`

console.log('#!/bin/bash')
console.log('set -ex')

switch (process.argv.pop()) {
  case 'install':
    console.log(retry('yarn workspaces focus --all --production'))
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
    break
  default:
    console.error('unknown command')
    console.log('exit 101')
    process.exit(101)
}
