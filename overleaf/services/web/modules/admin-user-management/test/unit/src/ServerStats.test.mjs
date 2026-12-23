import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ServerStats, {
  readMetric,
} from '../../../app/src/stats/ServerStats.mjs'

vi.mock('@overleaf/settings', () => ({
  default: {
    apis: {
      chat: { internal_url: 'http://chat' },
      clsi: { url: 'http://clsi' },
      docstore: { url: 'http://docstore' },
      documentupdater: { url: 'http://document-updater' },
      filestore: { url: 'http://filestore' },
      v1_history: { url: 'http://history-v1/api' },
      notifications: { url: 'http://notifications' },
      project_history: { url: 'http://project-history' },
      realTime: { url: 'http://real-time' },
      web: { url: 'http://web-api' },
    },
  },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: {},
  db: {},
}))
vi.mock(
  '../../../../../app/src/Features/User/UserSessionsRedis.mjs',
  () => ({ default: { client: vi.fn() } })
)
vi.mock(
  '../../../../../app/src/Features/Compile/CompileStats.mjs',
  () => ({ getRunningCompiles: () => 2 })
)

const METRICS = `# HELP process_resident_memory_bytes Memory.
process_resident_memory_bytes{host="a"} 1000
process_start_time_seconds{host="a"} 1700000000
refused{host="a",kind="x"} 2
refused{host="a",kind="y"} 3
refused_total{host="a"} 50
`

describe('ServerStats', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('adds up a metric over its labels', () => {
    expect(readMetric(METRICS, 'refused')).toBe(5)
    expect(readMetric(METRICS, 'missing')).toBe(null)
  })

  it('counts the people in the editor and returns nothing about them', async () => {
    fetch.mockResolvedValue(
      new Response(
        JSON.stringify([
          { user_id: 'u1', project_id: 'p1', email: 'ada@example.com' },
          { user_id: 'u1', project_id: 'p2', email: 'ada@example.com' },
          { user_id: 'anonymous-user', project_id: 'p2' },
          { user_id: 'u2' }, // not in a project yet
        ])
      )
    )
    expect(await ServerStats.parts().people()).toEqual({
      connections: 3,
      users: 1,
      anonymous: 1,
      projects: 2,
    })
  })

  it('reads the refused compiles, 0 before the first', async () => {
    fetch.mockResolvedValue(new Response(METRICS))
    expect(await ServerStats.parts().compiles()).toEqual({
      running: 2,
      refused: 0,
    })
  })

  it('lists the other services when one does not answer', async () => {
    fetch.mockImplementation(async url => {
      if (url.startsWith('http://clsi')) throw new Error('refused')
      if (url.startsWith('http://chat')) return new Response('', { status: 500 })
      return new Response(METRICS)
    })
    const services = await ServerStats.parts().services()
    const find = name => services.find(service => service.name === name)
    expect(find('clsi')).toEqual({ name: 'clsi', up: false })
    expect(find('chat')).toEqual({ name: 'chat', up: false })
    expect(find('docstore')).toEqual({
      name: 'docstore',
      up: true,
      startedAt: new Date(1700000000 * 1000),
      memory: 1000,
    })
    expect(find('web').up).toBe(true)
  })
})
