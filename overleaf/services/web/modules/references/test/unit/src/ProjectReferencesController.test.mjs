import { describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ entry: null, created: [] }))

const rejection = promise =>
  promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )

vi.mock(
  '../../../../../app/src/Features/Project/ProjectGetter.mjs',
  () => ({ default: { promises: { getProject: async () => ({}) } } })
)
vi.mock(
  '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
  () => ({
    default: {
      promises: {
        getAllEntities: async () => ({ docs: [], files: [] }),
        getAllFiles: async () => ({}),
      },
    },
  })
)
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: { promises: {} } })
)
vi.mock(
  '../../../../../app/src/Features/Editor/EditorController.mjs',
  () => ({
    default: {
      promises: {
        upsertDocWithPath: async (_projectId, _path, lines) => {
          fake.created.push(lines.join('\n'))
          return { doc: { _id: 'new' } }
        },
        setMainBibliographyDoc: async () => {},
      },
    },
  })
)
vi.mock(
  '../../../../../app/src/Features/Authentication/SessionManager.mjs',
  () => ({ default: { getLoggedInUserId: () => 'u1' } })
)
vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({
  PROVIDERS: ['zotero', 'mendeley'],
  getAccess: async () => ({
    liveReferenceSearch: true,
    providers: { zotero: true, mendeley: true },
  }),
}))
vi.mock('../../../app/src/PickedReference.mjs', () => ({
  getReference: async () => fake.entry,
}))
vi.mock('../../../app/src/LibraryManager.mjs', () => ({
  LibraryError: class extends Error {},
  cleanKey: key => String(key ?? '').replace(/[\s"#%'(),={}]/g, ''),
}))

const { default: Errors } = await import(
  '../../../../../app/src/Features/Errors/Errors.js'
)
const {
  addReferenceToProject,
  ReferenceAddError,
  default: ProjectReferencesController,
} = await import(
  '../../../app/src/ProjectReferencesController.mjs'
)

const ARTICLE = `@article{smith2020,
  author = {Smith, Jane},
  title = {A Study},
  year = {2020}
}`

function fakeDeps({ docs = {}, files = {}, texts = {}, project = {} } = {}) {
  const calls = { append: [], create: [], main: [] }
  const deps = {
    getProject: async () => project,
    getAllDocs: async () => docs,
    getAllFiles: async () => files,
    getLiveDocument: async (_projectId, docId) => ({
      lines: (texts[docId] ?? '').split('\n'),
      version: 7,
    }),
    appendToDocument: async (_p, docId, _u, lines) => {
      calls.append.push({ docId, text: lines.join('\n') })
    },
    createDocument: async (_p, path, lines) => {
      calls.create.push({ path, text: lines.join('\n') })
      return { doc: { _id: 'new' } }
    },
    setMainBibliography: async (_p, docId) => {
      calls.main.push(docId)
    },
  }
  return { deps, calls }
}

const input = bibtex => ({ projectId: 'p1', userId: 'u1', bibtex })

describe('addReferenceToProject', () => {
  it('adds a new entry to the main bibliography by appending to the document', async () => {
    const { deps, calls } = fakeDeps({
      docs: { '/a.bib': { _id: 'a' }, '/main.bib': { _id: 'b1' } },
      texts: { b1: '@book{other,\n  title = {X}\n}\n' },
      project: { mainBibliographyDoc_id: 'b1' },
    })
    const result = await addReferenceToProject(
      { ...input(ARTICLE) },
      deps
    )
    expect(result).toEqual({ path: '/main.bib', key: 'smith2020', added: true })
    expect(calls.append).toHaveLength(1)
    expect(calls.append[0].docId).toBe('b1')
    // Only the new entry is sent, so edits made meanwhile are kept
    expect(calls.append[0].text).not.toContain('@book{other')
    expect(calls.append[0].text).toMatch(/^@article\{smith2020,/)
  })

  it('does not add an identical entry twice', async () => {
    const { deps, calls } = fakeDeps({
      docs: { '/refs.bib': { _id: 'b1' } },
      texts: { b1: ARTICLE + '\n' },
    })
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result).toEqual({ path: '/refs.bib', key: 'smith2020', added: false })
    expect(calls.append).toHaveLength(0)
  })

  it.each([
    ['formatted differently', 'title = {{A} {\\"S}tudy.}'],
    ['without a title', 'note = {x}'],
  ])('copies nothing when the entry is there, %s', async (_name, field) => {
    const { deps, calls } = fakeDeps({
      docs: { '/refs.bib': { _id: 'b1' } },
      texts: { b1: `@article{smith2020,\n  ${field}\n}\n` },
    })
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result).toEqual({
      path: '/refs.bib',
      key: 'smith2020',
      added: false,
    })
    expect(calls.append).toHaveLength(0)
  })

  it.each([
    ['title', 'title = {Other}'],
    ['year', 'title = {A Study}, year = 2019'],
  ])('gives a free key when a work with another %s has it', async (_n, fields) => {
    const texts = { b1: `@article{smith2020,\n  ${fields}\n}\n` }
    const { deps, calls } = fakeDeps({
      docs: { '/references.bib': { _id: 'b1' } },
      texts,
    })
    const added = { path: '/references.bib', key: 'smith2020a', added: true }
    expect(await addReferenceToProject(input(ARTICLE), deps)).toEqual(added)
    expect(calls.append[0].text).toMatch(/^@article\{smith2020a,/)
    // Cited again: it is found with the key it got
    texts.b1 += calls.append[0].text
    expect(await addReferenceToProject(input(ARTICLE), deps)).toEqual({
      ...added,
      added: false,
    })
    expect(calls.append).toHaveLength(1)
  })

  it('refuses to write into a linked (binary) .bib file', async () => {
    const { deps } = fakeDeps({
      files: { '/linked.bib': { _id: 'f1', linkedFileData: {} } },
    })
    expect(
      await rejection(
        addReferenceToProject({ ...input(ARTICLE), path: '/linked.bib' }, deps)
      )
    ).toMatchObject({ status: 409, error: 'linked_file' })
  })

  it('creates references.bib in the root folder when there is no .bib', async () => {
    const { deps, calls } = fakeDeps({ docs: { '/main.tex': { _id: 'm' } } })
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result).toEqual({
      path: '/references.bib',
      key: 'smith2020',
      added: true,
    })
    expect(calls.create[0].path).toBe('/references.bib')
    expect(calls.create[0].text).toContain('@article{smith2020')
    expect(calls.main).toEqual(['new'])
  })

  it.each([
    ['the only .bib', { '/chapters/a.bib': 'a' }, 'a'],
    ['the first by path', { '/references.bib': 'r', '/a.bib': 'a' }, 'a'],
    [
      'the deepest folder first',
      { '/a.bib': 'a', '/z/b.bib': 'b', '/y/x/c.bib': 'c' },
      'c',
    ],
  ])('without a chosen main file, uses %s', async (_name, ids, expected) => {
    const docs = Object.fromEntries(
      Object.entries(ids).map(([path, _id]) => [path, { _id }])
    )
    // A main file that was deleted since counts as none
    for (const project of [{}, { mainBibliographyDoc_id: 'gone' }]) {
      const { deps, calls } = fakeDeps({ docs, project })
      const result = await addReferenceToProject(input(ARTICLE), deps)
      expect(docs[result.path]._id).toBe(expected)
      expect(calls.append[0].docId).toBe(expected)
      expect(calls.create).toHaveLength(0)
      expect(calls.main).toHaveLength(0)
    }
  })

  it('picks the file that the setting lists first', async () => {
    const { docsInFolder } = await import(
      '../../../../../frontend/js/features/file-tree/util/docs-in-folder'
    )
    const folder = (name, bibs, folders = []) => ({
      name,
      docs: bibs.map(bib => ({ _id: `${name}/${bib}`, name: bib })),
      folders,
    })
    const [first, ...others] = docsInFolder(
      folder('', ['a.bib', 'references.bib'], [
        folder('b', ['z.bib', 'Y.bib', 'y.bib']),
        folder('A b', ['z.bib']),
        folder('a', ['z.bib'], []),
      ])
    )
    const docs = Object.fromEntries(
      [...others, first].map(({ doc, path }) => [`/${path}`, { _id: doc.id }])
    )
    const { deps } = fakeDeps({ docs })
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result.path).toBe(`/${first.path}`)
  })

  it('passes over a linked references.bib', async () => {
    const { deps, calls } = fakeDeps({
      files: { '/references.bib': { _id: 'f1' } },
    })
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result.path).toBe('/references-2.bib')
    expect(calls.create).toHaveLength(1)
    expect(calls.main).toEqual(['new'])
  })

  it('rejects input that is not exactly one entry', async () => {
    const { deps } = fakeDeps()
    expect(
      await rejection(
        addReferenceToProject(input(`${ARTICLE}\n${ARTICLE}`), deps)
      )
    ).toBeInstanceOf(ReferenceAddError)
    expect(
      await rejection(
        addReferenceToProject(input('not bibtex'), deps)
      )
    ).toMatchObject({ status: 400, error: 'invalid_bibtex' })
  })
  it('appends to a .bib that another request created first', async () => {
    const docs = {}
    const texts = {}
    const { deps, calls } = fakeDeps({ docs, texts })
    deps.createDocument = async () => {
      // A concurrent add created the file before this one
      docs['/references.bib'] = { _id: 'b9' }
      texts.b9 = '@book{other,\n  title = {X}\n}'
      throw new Errors.UploadConflictError()
    }
    const result = await addReferenceToProject(input(ARTICLE), deps)
    expect(result).toEqual({
      path: '/references.bib',
      key: 'smith2020',
      added: true,
    })
    expect(calls.append).toEqual([
      expect.objectContaining({ docId: 'b9' }),
    ])
  })
})

describe('addReference', () => {
  const add = body =>
    new Promise((resolve, reject) => {
      ProjectReferencesController.addReference(
        { params: { Project_id: 'p1' }, body, session: {} },
        { json: resolve },
        reject
      )
    })

  it("keeps the provider's own key, in fields BibTeX can read", async () => {
    fake.created = []
    fake.entry = {
      type: 'inproceedings',
      key: 'carion_end--end_2020',
      fields: [
        { name: 'title', value: 'End-to-End' },
        { name: 'date', value: '2020' },
      ],
    }
    const result = await add({
      source: 'zotero',
      id: 'user/1/ABCD1234',
      key: 'Carion2020',
    })
    expect(result).toMatchObject({ key: 'carion_end--end_2020', added: true })
    expect(fake.created).toEqual([
      '@inproceedings{carion_end--end_2020,\n  title = {End-to-End},\n  year = 2020\n}\n',
    ])
  })

  it('uses the key of the list for an entry without one', async () => {
    fake.entry = { type: 'misc', key: '', fields: [] }
    const result = await add({ source: 'mendeley', id: 'd1', key: 'Doe1999' })
    expect(result.key).toBe('Doe1999')
  })
})
