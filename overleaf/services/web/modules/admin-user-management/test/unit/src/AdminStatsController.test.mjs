import { beforeEach, expect, it, vi } from 'vitest'
import AdminStatsController from '../../../app/src/AdminStatsController.mjs'
import * as AdminStats from '../../../app/src/stats/AdminStats.mjs'

vi.mock('../../../app/src/stats/AdminStats.mjs', () => ({
  getLiveSection: vi.fn(async () => ({})),
  getSection: vi.fn(async () => ({})),
  getTable: vi.fn(),
  noteOpening: vi.fn(),
  refreshSection: vi.fn(),
  sectionKeys: () => ['users'],
}))

const res = { json: vi.fn(), sendStatus: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
})

it('counts the request for the names of the sections as an opening', async () => {
  await AdminStatsController.getStats({ query: {} }, res, vi.fn())
  expect(AdminStats.noteOpening).toHaveBeenCalledTimes(1)
  expect(res.json).toHaveBeenCalledWith({ sections: ['users'] })
})

it('does not count the requests that are repeated while a page is open', async () => {
  const query = { section: 'users' }
  await AdminStatsController.getStats({ query }, res, vi.fn())
  await AdminStatsController.getLiveStats({ query: {} }, res, vi.fn())
  expect(res.json).toHaveBeenCalledTimes(2)
  expect(AdminStats.noteOpening).not.toHaveBeenCalled()
})
