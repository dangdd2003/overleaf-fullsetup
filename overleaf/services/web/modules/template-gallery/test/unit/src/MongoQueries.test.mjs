// What the gallery asks of Mongo: how often, how much, and when a kept result
// has to be dropped.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationManager from '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import { setCollectionOverrideForTests } from '../../../app/src/persistence/Collections.mjs'
import GalleryReadService, {
  clearListCache,
} from '../../../app/src/services/GalleryReadService.mjs'
import GalleryController from '../../../app/src/controllers/GalleryController.mjs'
import AdminController from '../../../app/src/controllers/AdminController.mjs'
import StorageController from '../../../app/src/controllers/StorageController.mjs'
import CatalogueService from '../../../app/src/services/CatalogueService.mjs'
import TemplateHydrationService from '../../../app/src/services/TemplateHydrationService.mjs'
import * as MirrorService from '../../../app/src/services/mirror/MirrorService.mjs'
import * as Fetch from '../../../app/src/services/mirror/Fetch.mjs'
import DedupCollector from '../../../app/src/storage/DedupCollector.mjs'
import JobStore from '../../../app/src/jobs/JobStore.mjs'
import Lock from '../../../app/src/jobs/Lock.mjs'
import Runner from '../../../app/src/jobs/Runner.mjs'
import Scheduler from '../../../app/src/jobs/Scheduler.mjs'
import SyncSettings from '../../../app/src/jobs/SyncSettings.mjs'

const TOKEN = 'abcdefghijkl'
const OTHER = 'bcdefghijklm'

function cursor(docs) {
  const self = {
    sort: () => self,
    skip: () => self,
    limit: () => self,
    toArray: async () => docs,
  }
  return self
}

function makeRes() {
  return {
    json: vi.fn(),
    render: vi.fn(),
    sendStatus: vi.fn(),
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
  }
}

describe('gallery Mongo queries', function () {
  beforeEach(function () {
    clearListCache()
    SyncSettings.resetForTests()
  })

  afterEach(function () {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setCollectionOverrideForTests(null)
    Scheduler.setDependenciesForTests(null)
  })

  describe('listings', function () {
    let items, uploads

    beforeEach(function () {
      items = {
        countDocuments: vi.fn(async () => 20),
        find: vi.fn(() => cursor([{ token: TOKEN }])),
        aggregate: vi.fn(() => cursor([])),
      }
      uploads = { countDocuments: vi.fn(async () => 0) }
      setCollectionOverrideForTests({
        templateGalleryItems: items,
        templateGalleryUploads: uploads,
      })
    })

    it('takes only the items a page can show from each collection', async function () {
      uploads.countDocuments.mockResolvedValue(1)
      await GalleryReadService.listPage({ scope: 'gallery', page: 2 })
      const [pipeline] = items.aggregate.mock.calls[0]
      const union = pipeline.find(stage => stage.$unionWith).$unionWith
      for (const stages of [pipeline, union.pipeline]) {
        expect(stages.slice(1, 3)).toEqual([
          { $sort: { recentOrder: -1, objectIDNum: -1, token: 1 } },
          { $limit: 18 },
        ])
      }
    })

    it('keeps the mirrored count per listing, and never the uploads', async function () {
      await GalleryReadService.listPage({ scope: 'gallery' })
      await GalleryReadService.listPage({ scope: 'gallery' })
      expect(items.countDocuments).toHaveBeenCalledTimes(1)
      expect(uploads.countDocuments).toHaveBeenCalledTimes(2)
      expect(items.find).toHaveBeenCalledTimes(2)
      await GalleryReadService.listPage({ scope: 'gallery', tagName: 'cv' })
      expect(items.countDocuments).toHaveBeenCalledTimes(2)
    })

    it('does not keep a zero count', async function () {
      items.countDocuments.mockResolvedValueOnce(0)
      expect(
        (await GalleryReadService.listPage({ scope: 'gallery' })).total
      ).toBe(0)
      expect(
        (await GalleryReadService.listPage({ scope: 'gallery' })).total
      ).toBe(20)
    })

    it('does not keep a count that was read during a change', async function () {
      let finish
      items.countDocuments.mockReturnValueOnce(
        new Promise(resolve => {
          finish = resolve
        })
      )
      const before = GalleryReadService.listPage({ scope: 'gallery' })
      await vi.waitFor(() =>
        expect(items.countDocuments).toHaveBeenCalledTimes(1)
      )
      clearListCache()
      finish(19)
      await before
      expect(
        (await GalleryReadService.listPage({ scope: 'gallery' })).total
      ).toBe(20)
    })

    it('keeps the featured cards, but not an empty list', async function () {
      const listings = { findOne: async () => ({ tokens: [TOKEN] }) }
      setCollectionOverrideForTests({
        templateGalleryItems: items,
        templateGalleryListings: listings,
      })
      items.find.mockReturnValueOnce(cursor([])).mockReturnValueOnce(cursor([]))
      expect(await GalleryReadService.listFeatured('gallery')).toEqual([])
      for (let i = 0; i < 3; i++) {
        expect(await GalleryReadService.listFeatured('gallery')).toEqual([
          { token: TOKEN },
        ])
      }
      expect(items.find).toHaveBeenCalledTimes(3)
    })

    it.each([
      [
        'a refetch of an item',
        () => {
          vi.spyOn(TemplateHydrationService, 'hydrateItem').mockRejectedValue(
            new Error('gone')
          )
          vi.spyOn(CatalogueService, 'findItemDoc').mockResolvedValue({
            _id: 'id-1',
            token: TOKEN,
          })
          vi.spyOn(CatalogueService, 'getItemById').mockResolvedValue(null)
          return AdminController.hydrateItem(
            { params: { id: TOKEN } },
            makeRes()
          )
        },
      ],
      [
        'a restored duplicate',
        () => {
          vi.spyOn(DedupCollector, 'restoreDuplicate').mockResolvedValue({
            restored: true,
          })
          return StorageController.restoreDuplicate(
            { params: { token: TOKEN } },
            makeRes()
          )
        },
      ],
    ])('counts again after %s', async function (name, change) {
      await GalleryReadService.listPage({ scope: 'gallery' })
      await change()
      await GalleryReadService.listPage({ scope: 'gallery' })
      expect(items.countDocuments).toHaveBeenCalledTimes(2)
    })
  })

  describe('one item', function () {
    it('reads a mirrored item once', async function () {
      const items = { findOne: vi.fn(async () => ({ token: TOKEN })) }
      setCollectionOverrideForTests({ templateGalleryItems: items })
      expect(await GalleryReadService.getMediaItem(TOKEN)).toEqual({
        token: TOKEN,
      })
      expect(items.findOne).toHaveBeenCalledTimes(1)
    })

    it('serves the canonical item of a duplicate, for one hop', async function () {
      const items = {
        findOne: vi
          .fn()
          .mockResolvedValueOnce({ token: TOKEN, duplicateOf: OTHER })
          .mockResolvedValueOnce({ token: OTHER }),
      }
      setCollectionOverrideForTests({ templateGalleryItems: items })
      expect((await GalleryReadService.getMediaItem(TOKEN)).token).toBe(OTHER)
      expect(items.findOne.mock.calls[1][0]).toEqual({
        token: OTHER,
        duplicateOf: null,
        state: 'published',
      })
    })

    it('looks up the admin only for an item that is not public', async function () {
      vi.spyOn(SessionManager, 'getLoggedInUserId').mockReturnValue('u1')
      const admin = vi
        .spyOn(AuthorizationManager.promises, 'isUserSiteAdmin')
        .mockResolvedValue(false)
      const find = vi.spyOn(GalleryReadService, 'getMediaItem')
      const req = { params: { token: TOKEN }, session: {}, headers: {} }

      find.mockResolvedValueOnce({ token: TOKEN })
      await GalleryController.serveThumbnail(req, makeRes())
      expect(admin).not.toHaveBeenCalled()

      // Not an admin: 404 without a lookup that includes private items
      find.mockClear().mockResolvedValue(null)
      const res = makeRes()
      await GalleryController.serveThumbnail(req, res)
      expect(admin).toHaveBeenCalledTimes(1)
      expect(find.mock.calls).toEqual([[TOKEN, { viewerId: null }]])
      expect(res.sendStatus).toHaveBeenCalledWith(404)

      admin.mockResolvedValue(true)
      find.mockClear()
      await GalleryController.serveThumbnail(req, makeRes())
      expect(find).toHaveBeenLastCalledWith(TOKEN, {
        viewerId: null,
        includeUnpublished: true,
      })
    })
  })

  it('keeps the auto-sync switch for page views until it is saved', async function () {
    let doc = { autoSync: false }
    const config = {
      findOne: vi.fn(async () => doc),
      updateOne: vi.fn(async () => {
        doc = { autoSync: true }
        throw new Error('connection lost after the write')
      }),
    }
    setCollectionOverrideForTests({ templateGalleryConfig: config })
    expect(await SyncSettings.isAutoSyncOn()).toBe(false)
    expect(await SyncSettings.isAutoSyncOn()).toBe(false)
    expect(config.findOne).toHaveBeenCalledTimes(1)
    await SyncSettings.get()
    expect(config.findOne).toHaveBeenCalledTimes(2)
    await SyncSettings.save({ autoSync: true }).catch(() => {})
    expect(await SyncSettings.isAutoSyncOn()).toBe(true)
  })

  it('counts everything from metadata, and a filtered list exactly', async function () {
    const items = {
      find: () => cursor([]),
      estimatedDocumentCount: vi.fn(async () => 7),
      countDocuments: vi.fn(async () => 3),
    }
    setCollectionOverrideForTests({
      templateGalleryItems: items,
      templateGalleryConfig: { findOne: async () => null },
    })
    expect((await CatalogueService.listAdmin({})).total).toBe(7)
    expect((await CatalogueService.listAdmin({ sync: 'failed' })).total).toBe(3)
    expect((await CatalogueService.listAdmin({ q: '123' })).total).toBe(3)
    expect(items.estimatedDocumentCount).toHaveBeenCalledTimes(1)
  })

  it('writes only the new and changed cards of a tag page', async function () {
    const card = (token, id) => `
      <div class="gallery-thumbnail">
        <a href="/latex/templates/some-slug/${token}">
          <div class="thumbnail"><img src="https://writelatex.s3.amazonaws.com/published_ver/${id}.jpeg?X-Amz-Signature=x"></div>
          <span class="caption-title">T</span>
        </a>
      </div>`
    vi.spyOn(Fetch, 'fetchOverleafPage').mockResolvedValue({
      status: 200,
      html: `<h1 class="gallery-title">LaTeX templates — CV</h1>
        <div class="gallery-filters"><a class="active" href="/latex/templates/tagged/cv">Active</a></div>
        <div class="top-picks-banner">${card(OTHER, 6)}</div>
        <div class="recent-docs">${card(TOKEN, 1)}${card(OTHER, 5)}${card('cdefghijklmn', 7)}</div>`,
    })
    const items = {
      find: vi
        .fn()
        .mockReturnValueOnce(
          cursor([
            { token: TOKEN, publishedId: 1 },
            { token: OTHER, publishedId: 5 },
          ])
        )
        .mockReturnValue(cursor([])),
      bulkWrite: vi.fn(async () => ({})),
    }
    setCollectionOverrideForTests({
      templateGalleryItems: items,
      templateGalleryTags: {
        findOne: async () => null,
        updateOne: async () => ({}),
      },
    })
    await MirrorService.ensureTag('templates', 'cv')
    expect(items.bulkWrite).toHaveBeenCalledTimes(1)
    const written = items.bulkWrite.mock.calls[0][0].map(({ updateOne }) => [
      updateOne.filter.token,
      updateOne.update.$set.publishedId,
    ])
    // A top pick can be listed again: the last card wins, like one write per card
    expect(written).toEqual([
      [OTHER, 6],
      [OTHER, 5],
      ['cdefghijklmn', 7],
    ])
  })

  it('writes nothing to the job queue while no job is due', async function () {
    const jobs = {
      findOne: vi.fn(async () => null),
      updateMany: vi.fn(),
      findOneAndUpdate: vi.fn(),
    }
    setCollectionOverrideForTests({ templateGalleryJobs: jobs })
    expect(await JobStore.claimNext('runner')).toBeNull()
    expect(jobs.findOne).toHaveBeenCalledTimes(1)
    expect(jobs.updateMany).not.toHaveBeenCalled()
    expect(jobs.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('looks for jobs on every tick, for due maintenance once a minute', async function () {
    vi.useFakeTimers()
    vi.spyOn(Lock, 'acquire').mockResolvedValue(true)
    vi.spyOn(Lock, 'renew').mockResolvedValue(true)
    vi.spyOn(Lock, 'release').mockResolvedValue(true)
    vi.spyOn(Scheduler, 'lead').mockReturnValue()
    const maintenance = vi
      .spyOn(Scheduler, 'enqueueMaintenanceIfDue')
      .mockResolvedValue([])
    const claim = vi.spyOn(JobStore, 'claimNext').mockResolvedValue(null)
    Runner.start({ runner: { pollIntervalMs: 15_000 } })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(claim).toHaveBeenCalledTimes(4)
    expect(maintenance).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(maintenance).toHaveBeenCalledTimes(2)
    await Runner.stop()
  })

  it('writes sync progress when it changes, at least every 10 s, and at the end', async function () {
    vi.useFakeTimers()
    const run = {
      id: 'r1',
      state: 'running',
      trigger: 'manual',
      refetchBefore: new Date(0),
      phases: [
        { name: 'details', state: 'running', done: 0, failed: 0, total: 1 },
      ],
    }
    const update = vi.fn(async () => {})
    let finishItem
    let batches = 0
    Scheduler.setDependenciesForTests({
      runs: { current: async () => run, update },
      settings: SyncSettings,
      limiter: { freeRoutes: () => 1 },
      mirror: {
        nextSyncBatch: async () => (batches++ === 0 ? [TOKEN] : []),
        countSyncable: async () => 0,
        syncItem: () =>
          new Promise(resolve => {
            finishItem = resolve
          }),
      },
    })
    const step = Scheduler.runStep({ cfg: {} })
    await vi.advanceTimersByTimeAsync(9_500)
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][1].fields.inFlight).toEqual([TOKEN])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(update).toHaveBeenCalledTimes(2)
    finishItem()
    await vi.advanceTimersByTimeAsync(0)
    await step
    // The end of the step is not held back: final progress, then the phase
    expect(update).toHaveBeenCalledTimes(4)
    expect(update.mock.calls[2][1]).toMatchObject({
      fields: { inFlight: [] },
      phaseFields: { done: 1 },
    })
    expect(update.mock.calls[3][1].phaseFields.state).toBe('done')
  })
})
