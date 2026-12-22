import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const MB = 1024 * 1024
const SETTINGS = path.join(
  import.meta.dirname,
  '../../../config/settings.defaults.cjs'
)

function loadConversionsGroup(hostMemory, env = {}) {
  const script = `
    require('node:os').totalmem = () => ${hostMemory}
    const { clsi } = require(${JSON.stringify(SETTINGS)})
    console.log(JSON.stringify(clsi.docker.compileGroupConfig.conversions))`
  return JSON.parse(
    execFileSync(process.execPath, ['-e', script], {
      env: {
        ...process.env,
        SANDBOXED_COMPILES: 'true',
        COMPILE_GROUP_DOCKER_CONFIGS: '',
        ...env,
      },
    }).toString()
  )
}

describe('limits of conversion containers', function () {
  it('caps memory, CPU and processes', function () {
    expect(loadConversionsGroup(16 * 1024 * MB)).to.deep.equal({
      'HostConfig.AutoRemove': true,
      'HostConfig.NanoCpus': 1_000_000_000,
      'HostConfig.Memory': 1024 * MB,
      'HostConfig.MemorySwap': 1024 * MB,
      'HostConfig.PidsLimit': 256,
    })
  })

  it('takes at most half the memory of a small host', function () {
    expect(loadConversionsGroup(1024 * MB)['HostConfig.Memory']).to.equal(
      512 * MB
    )
    expect(loadConversionsGroup(256 * MB)['HostConfig.Memory']).to.equal(
      256 * MB
    )
  })

  it('can be replaced by the operator', function () {
    const conversions = {
      'HostConfig.AutoRemove': true,
      'HostConfig.Memory': 2048 * MB,
    }
    expect(
      loadConversionsGroup(16 * 1024 * MB, {
        COMPILE_GROUP_DOCKER_CONFIGS: JSON.stringify({ conversions }),
      })
    ).to.deep.equal(conversions)
  })
})
