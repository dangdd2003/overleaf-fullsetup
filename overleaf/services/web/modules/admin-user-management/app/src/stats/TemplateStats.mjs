import Settings from '@overleaf/settings'
import { getCollectionInternal } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { knownCounts, runPipeline } from './StatsQueries.mjs'

const STATES = ['uploaded', 'pending', 'published', 'rejected', 'unpublished']

async function uploads() {
  const collection = await getCollectionInternal('templateGalleryUploads')
  const [facets] = await runPipeline(collection, [
    {
      $project: {
        state: 1,
        opens: '$stats.opens',
        // an update of a listed template that waits for review
        draft: { $eq: [{ $type: '$draft' }, 'object'] },
      },
    },
    {
      $facet: {
        states: [{ $sortByCount: '$state' }],
        uses: [{ $group: { _id: null, opens: { $sum: '$opens' } } }],
        updates: [{ $match: { draft: true } }, { $count: 'n' }],
      },
    },
  ])
  return {
    states: knownCounts(facets.states, STATES),
    uses: facets.uses[0]?.opens ?? 0,
    updates: facets.updates[0]?.n ?? 0,
  }
}

async function catalogue() {
  const { getSummaryCounts } = await import(
    '../../../../template-gallery/app/src/services/CatalogueService.mjs'
  )
  const { counts } = await getSummaryCounts()
  const collection = await getCollectionInternal('templateGalleryItems')
  const [row] = await runPipeline(collection, [
    { $group: { _id: null, opens: { $sum: '$stats.opens' } } },
  ])
  return { ...counts, uses: row?.opens ?? 0 }
}

export default {
  key: 'templates',
  parts: () => (Settings.enableTemplateGallery ? { uploads, catalogue } : {}),
}
