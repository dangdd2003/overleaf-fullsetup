import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderError } from '../../../app/src/ProviderError.mjs'

const rejection = promise =>
  promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )

const mocks = vi.hoisted(() => ({
  access: {},
  exportLibrary: null,
  getDocuments: null,
  importContent: null,
  stored: new Map(),
}))

vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({
  getAccess: async () => mocks.access,
}))
vi.mock('../../../app/src/ReferencesSearch.mjs', () => ({
  noteZoteroVersion: vi.fn(),
}))
vi.mock('../../../app/src/ReferencesSyncManager.mjs', () => ({
  loadStored: vi.fn(async () => mocks.stored),
}))
vi.mock('../../../app/src/LibraryManager.mjs', () => ({
  pickAvailableKey: (base, taken) => (taken.has(base) ? `${base}a` : base),
  baseCitationKey: () => 'Vaswani2017',
  fieldsToRecord: fields =>
    Object.fromEntries(fields.map(({ name, value }) => [name, value])),
}))
vi.mock('../../../app/src/MendeleyClient.mjs', () => ({
  getAccount: async () => ({ accountId: '7' }),
  getDocuments: (...args) => mocks.getDocuments(...args),
}))
vi.mock('../../../app/src/ZoteroClient.mjs', () => ({
  getAccount: async () => ({ accountId: '7' }),
  exportLibrary: (...args) => mocks.exportLibrary(...args),
}))
vi.mock(
  '../../../../../app/src/Features/LinkedFiles/LinkedFilesHandler.mjs',
  () => ({
    default: {
      promises: { importContent: (...args) => mocks.importContent(...args) },
    },
  })
)
vi.mock('../../../../../app/src/Features/Project/ProjectLocator.mjs', () => ({
  default: {
    promises: {
      findElement: async () => ({
        element: { fileRefs: [{ _id: 'current', name: 'refs.bib' }] },
      }),
    },
  },
}))

const { createAgent, uniqueKeysAcrossPages } = await import(
  '../../../app/src/ReferencesLinkedFileAgent.mjs'
)
const { loadStored } = await import(
  '../../../app/src/ReferencesSyncManager.mjs'
)
const agent = createAgent('zotero').promises
const saved = { provider: 'zotero', importer_id: 'u1', library_version: 5 }

describe('Zotero linked .bib files', () => {
  beforeEach(() => {
    mocks.access = { linkedBibFiles: true, providers: { zotero: true } }
    mocks.exportLibrary = vi.fn(async () => ({ pages: ['@a{k,\n}'], version: 6 }))
    mocks.importContent = vi.fn(async () => ({ _id: 'new' }))
  })

  it('stores the importer and version, and ignores those of the client', async () => {
    await agent.createLinkedFile(
      'p1',
      { provider: 'zotero', importer_id: 'someone', library_version: 99 },
      'refs.bib',
      'f1',
      'u1'
    )
    expect(mocks.exportLibrary.mock.calls[0][2].version).toBeUndefined()
    expect(mocks.importContent.mock.calls[0][2]).toMatchObject({
      importer_id: 'u1',
      library_version: 6,
      format: 'bibtex',
    })
  })

  it('keeps the file on refresh when nothing changed', async () => {
    mocks.exportLibrary = vi.fn(async () => ({ notModified: true }))
    expect(
      await agent.refreshLinkedFile('p1', saved, 'refs.bib', 'f1', 'u1')
    ).toBe('current')
    expect(mocks.exportLibrary.mock.calls[0][2].version).toBe(5)
    expect(mocks.importContent).not.toHaveBeenCalled()
  })

  it('lets only the importer refresh', async () => {
    expect(
      await rejection(
        agent.refreshLinkedFile('p1', saved, 'refs.bib', 'f1', 'u2')
      )
    ).toMatchObject({ name: 'NotOriginalImporterError' })
    expect(mocks.exportLibrary).not.toHaveBeenCalled()
  })

  it('reports lost access the way the controller expects', async () => {
    mocks.exportLibrary = async () => {
      throw new ProviderError('relink')
    }
    expect(
      await rejection(
        agent.refreshLinkedFile('p1', saved, 'refs.bib', 'f1', 'u1')
      )
    ).toMatchObject({ info: { statusCode: 403 } })
  })

  it('refuses when the feature is off', async () => {
    mocks.access = { linkedBibFiles: false, providers: {} }
    expect(
      await rejection(
        agent.createLinkedFile('p1', {}, 'refs.bib', 'f1', 'u1')
      )
    ).toMatchObject({ name: 'FeatureNotAvailableError' })
  })

  it("copies Zotero's export, keys included", async () => {
    mocks.exportLibrary = vi.fn(async () => ({
      pages: ['@misc{k,\n}\n@book{j,\n}'],
      version: 6,
    }))
    await agent.createLinkedFile('p1', {}, 'refs.bib', 'f1', 'u1')
    expect(mocks.importContent.mock.calls[0][1]).toBe(
      '@misc{k,\n}\n@book{j,\n}'
    )
  })

  it('makes a key unique only when an earlier export page used it', () => {
    expect(
      uniqueKeysAcrossPages(['@misc{k,\n}\n@misc{k,\n}', '@book{k,\n}'])
    ).toBe('@misc{k,\n}\n@misc{k,\n}\n@book{ka,\n}')
  })
})

describe('Mendeley linked .bib files', () => {
  const mendeley = createAgent('mendeley').promises

  const doc = (id, key) => ({
    id,
    type: 'journal',
    title: 'Attention is all you need',
    authors: [{ last_name: 'Vaswani' }],
    year: 2017,
    citation_key: key,
  })
  const importedKeys = async () => {
    await mendeley.createLinkedFile('p1', {}, 'refs.bib', 'f1', 'u1')
    return [
      ...mocks.importContent.mock.calls[0][1].matchAll(/@\w+\{([^,]+),/g),
    ].map(match => match[1])
  }

  beforeEach(() => {
    mocks.access = { linkedBibFiles: true, providers: { mendeley: true } }
    mocks.importContent = vi.fn(async () => ({ _id: 'new' }))
    mocks.stored = new Map()
  })

  it("keeps Mendeley's citation keys and makes missing ones as the Library does", async () => {
    mocks.getDocuments = vi.fn(async () => [
      doc('1', 'Vaswani2017'),
      doc('2', 'Vaswani2017'),
      doc('3'),
    ])
    expect(await importedKeys()).toEqual([
      'Vaswani2017',
      'Vaswani2017',
      'Vaswani2017_Attention',
    ])
  })

  it('gives a document without a key the one it has in the Library', async () => {
    mocks.stored = new Map([
      ['1', { key: 'Vaswani2017_Attention' }],
      ['9', { key: 'Vaswani2017' }],
    ])
    mocks.getDocuments = vi.fn(async () => [doc('1'), doc('2')])
    expect(await importedKeys()).toEqual([
      'Vaswani2017_Attention',
      'Vaswani2017_Attentiona',
    ])
    expect(loadStored).toHaveBeenCalledWith({
      userId: 'u1',
      provider: 'mendeley',
      libraryType: 'user',
      libraryId: '7',
    })
  })
})
