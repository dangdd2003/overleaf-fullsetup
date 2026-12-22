import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ getItems: null, getDocument: null }))

vi.mock('../../../app/src/LibraryManager.mjs', () => ({
  getEntry: async (userId, id) => ({ userId, id }),
}))
vi.mock('../../../app/src/ZoteroClient.mjs', () => ({
  getAccount: async userId => ({ userId, accountId: '1' }),
  isLibraryId: id => /^\d+$/.test(id),
  isCollectionId: id => /^[A-Z0-9]{8}$/.test(id),
  getItems: (...args) => fake.getItems(...args),
}))
vi.mock('../../../app/src/MendeleyClient.mjs', () => ({
  getAccount: async userId => ({ userId, accountId: 'm' }),
  isLibraryId: id => id === 'd1',
  getDocument: (...args) => fake.getDocument(...args),
}))

const { getReference } = await import('../../../app/src/PickedReference.mjs')

const codeOf = promise => promise.catch(err => err.code)

describe('getReference', () => {
  beforeEach(() => {
    fake.getItems = vi.fn(async () => [
      { data: {}, biblatex: '@book{x,\n  title = {T},\n  isbn = {1}\n}' },
    ])
    fake.getDocument = vi.fn(async () => ({ type: 'book', title: 'T' }))
  })

  it('loads the one Zotero item with all of its fields', async () => {
    const id = 'group/42/ABCD1234'
    const entry = await getReference('u', { source: 'zotero', id })
    expect(entry.type).toBe('book')
    expect(fake.getItems).toHaveBeenCalledWith(
      expect.anything(),
      { libraryType: 'group', libraryId: '42' },
      ['ABCD1234']
    )
  })

  it('refuses ids that are not of the account or not ids', async () => {
    for (const id of ['user/2/ABCD1234', 'group/../ABCD1234', 'user/1/x', 'x']) {
      expect(await codeOf(getReference('u', { source: 'zotero', id }))).toBe(
        'not_found'
      )
    }
    expect(
      await codeOf(getReference('u', { source: 'mendeley', id: '../x' }))
    ).toBe('not_found')
    expect(fake.getItems).not.toHaveBeenCalled()
    expect(fake.getDocument).not.toHaveBeenCalled()
  })

  it('loads a Mendeley document', async () => {
    const entry = await getReference('u', { source: 'mendeley', id: 'd1' })
    expect(entry.type).toBe('book')
  })
})
