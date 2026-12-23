import Helpers from './lib/helpers.mjs'
import { getCollectionInternal, getCollectionNames } from './lib/mongodb.mjs'

const tags = ['server-ce', 'server-pro', 'saas']

const COLLECTION = 'templateGalleryItems'

// duplicateOf is the first field of admin_summary_counts, and no query looks up
// items by media.pdfSha alone.
const indexes = [
  { key: { duplicateOf: 1 }, name: 'duplicateOf_1' },
  { key: { 'media.pdfSha': 1 }, name: 'media_pdfSha_1' },
]

const migrate = async () => {
  // The template gallery creates its collection when it first starts
  if (!(await getCollectionNames()).includes(COLLECTION)) return
  await Helpers.dropIndexesFromCollection(
    await getCollectionInternal(COLLECTION),
    indexes
  )
}

const rollback = async () => {
  await Helpers.addIndexesToCollection(
    await getCollectionInternal(COLLECTION),
    indexes
  )
}

export default {
  tags,
  migrate,
  rollback,
}
