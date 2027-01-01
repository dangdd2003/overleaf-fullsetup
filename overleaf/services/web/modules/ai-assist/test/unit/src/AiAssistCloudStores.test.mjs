import { beforeEach, describe, it, vi } from 'vitest'
import { expect } from 'chai'
import Settings from '@overleaf/settings'
import chatStore, {
  MAX_CHATS_PER_USER,
} from '../../../app/src/AiAssistChatHistoryStore.mjs'
import checkpointStore, {
  MAX_CHECKPOINTS_PER_CHAT,
  MAX_CHECKPOINT_BYTES_PER_USER,
} from '../../../app/src/AiAssistCheckpointStore.mjs'
import languageCheckStore, {
  MAX_ENTRIES,
} from '../../../app/src/AiAssistLanguageCheckStore.mjs'
import preferencesStore from '../../../app/src/AiAssistPreferencesStore.mjs'

// The stores with Settings.aiConversationFiles, over an S3 and a MongoDB in memory

const cloud = vi.hoisted(() => {
  const isMatch = (value, condition) => {
    if (condition === null || typeof condition !== 'object') {
      return value === condition
    }
    return Object.entries(condition).every(([operator, operand]) => {
      if (operator === '$in') return operand.includes(value)
      if (operator === '$ne') return value !== operand
      if (operator === '$lt') return value < operand
      throw new Error(`unknown operator: ${operator}`)
    })
  }
  const matches = (doc, filter) =>
    Object.entries(filter).every(([key, condition]) =>
      key === '$or'
        ? condition.some(part => matches(doc, part))
        : isMatch(doc[key], condition)
    )

  class Collection {
    docs = new Map()

    all(filter) {
      return [...this.docs.values()]
        .filter(doc => matches(doc, filter))
        .map(doc => structuredClone(doc))
    }

    async findOne(filter) {
      return this.all(filter)[0] ?? null
    }

    find(filter) {
      let docs = this.all(filter)
      const cursor = {
        sort(order) {
          docs.sort((a, b) => {
            for (const [key, direction] of Object.entries(order)) {
              if (a[key] !== b[key]) return a[key] < b[key] ? -direction : direction
            }
            return 0
          })
          return cursor
        },
        skip(n) {
          docs = docs.slice(n)
          return cursor
        },
        limit(n) {
          docs = docs.slice(0, n)
          return cursor
        },
        project: () => cursor,
        toArray: async () => docs,
        async *[Symbol.asyncIterator]() {
          yield* docs
        },
      }
      return cursor
    }

    aggregate([{ $match }, { $group }]) {
      const { _id: by, ...sums } = $group
      const valueOf = (doc, operand) =>
        typeof operand === 'string' ? doc[operand.slice(1)] : operand
      const groups = new Map()
      for (const doc of this.all($match)) {
        const _id =
          by &&
          Object.fromEntries(
            Object.entries(by).map(([key, field]) => [key, valueOf(doc, field)])
          )
        const group = groups.get(JSON.stringify(_id)) ?? { _id }
        for (const [key, { $sum }] of Object.entries(sums)) {
          group[key] = (group[key] ?? 0) + valueOf(doc, $sum)
        }
        groups.set(JSON.stringify(_id), group)
      }
      return { toArray: async () => [...groups.values()] }
    }

    async insertOne(doc) {
      if (this.docs.has(doc._id)) {
        throw Object.assign(new Error('duplicate key'), { code: 11000 })
      }
      this.docs.set(doc._id, structuredClone(doc))
    }

    async replaceOne(filter, doc, { upsert = false } = {}) {
      const [found] = this.all(filter)
      if (found || upsert) {
        this.docs.set(filter._id, structuredClone({ ...doc, _id: filter._id }))
      }
      return { matchedCount: found ? 1 : 0 }
    }

    async updateOne({ _id }, { $setOnInsert, $set = {} }) {
      const doc = this.docs.get(_id) ?? { _id, ...$setOnInsert }
      for (const [path, value] of Object.entries($set)) {
        const [field, key] = path.split('.')
        doc[field] = { ...doc[field], [key]: value }
      }
      this.docs.set(_id, doc)
    }

    async bulkWrite(operations) {
      for (const { replaceOne } of operations) {
        const { filter, replacement, upsert } = replaceOne
        await this.replaceOne(filter, replacement, { upsert })
      }
    }

    async deleteMany(filter) {
      for (const { _id } of this.all(filter)) this.docs.delete(_id)
    }

    async deleteOne(filter) {
      await this.deleteMany(filter)
    }

    async countDocuments(filter) {
      return this.all(filter).length
    }
  }

  const collections = new Map()
  const collection = name => {
    if (!collections.has(name)) collections.set(name, new Collection())
    return collections.get(name)
  }

  const objects = new Map()
  const calls = []
  const files = {
    async read(name) {
      calls.push(['read', name])
      return objects.get(name) ?? null
    },
    async write(name, content) {
      calls.push(['write', name])
      objects.set(name, Buffer.from(content))
    },
    async copy(from, to) {
      calls.push(['copy', from])
      objects.set(to, objects.get(from))
    },
    async remove(name) {
      calls.push(['remove', name])
      objects.delete(name)
    },
    async removeAll(prefix) {
      calls.push(['removeAll', prefix])
      for (const name of [...objects.keys()]) {
        if (name.startsWith(prefix)) objects.delete(name)
      }
    },
  }
  return { collections, collection, objects, files, calls }
})

vi.mock('@overleaf/settings', async importOriginal => {
  const settings = await importOriginal()
  settings.default.aiConversationFiles = { bucket: 'data', s3: {} }
  return settings
})
vi.mock('../../../../../app/src/infrastructure/DataFiles.mjs', () => ({
  openDataFiles: () => cloud.files,
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  getCollectionInternal: async name => cloud.collection(name),
}))

const PROJECT = '0123456789abcdef01234567'
const OTHER_PROJECT = 'fedcba9876543210fedcba98'
const USER = 'abcdef0123456789abcdef01'
const OTHER_USER = '111111111111111111111111'
const DOC = 'a'.repeat(24)
const OTHER_DOC = 'b'.repeat(24)

const transcriptOf = (count, text = 'text') =>
  Array.from({ length: count }, (_, i) =>
    i % 2
      ? { id: `m${i}`, role: 'assistant', text: `${text} ${i}`, toolCalls: [] }
      : { id: `m${i}`, role: 'user', text: `${text} ${i}` }
  )

const callNames = () => cloud.calls.map(([name]) => name)
const docsOf = name => [...cloud.collection(name).docs.values()]

async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('should have been rejected')
}

describe('AI Assist stores in S3 and MongoDB', function () {
  beforeEach(function () {
    for (const { docs } of cloud.collections.values()) docs.clear()
    cloud.objects.clear()
    cloud.calls.length = 0
    delete Settings.aiAssist.maxChatBytesPerUser
  })

  describe('chats', function () {
    it('saves with one upload and drops the object it replaces', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(2))
      expect(callNames()).to.deep.equal(['write'])
      cloud.calls.length = 0
      const saved = await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(4))
      expect(callNames()).to.deep.equal(['write', 'remove'])
      expect(saved.messageCount).to.equal(4)
      expect(cloud.objects.size).to.equal(1)
      const chat = await chatStore.getChat(PROJECT, USER, 'c')
      expect(chat.transcript).to.deep.equal(transcriptOf(4))
      expect(chat.projectId).to.equal(PROJECT)
      expect(chat).to.not.have.any.keys('_id', 'object', 'bytes')
    })

    it('needs no S3 request for an unchanged transcript, a title or a list', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(2))
      cloud.calls.length = 0
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(2))
      const summary = await chatStore.saveChatTitle(PROJECT, USER, 'c', 'New name')
      expect(summary).to.include({ title: 'New name', messageCount: 2 })
      const [listed] = await chatStore.listChats(PROJECT, USER)
      expect(listed).to.include({ id: 'c', title: 'New name', messageCount: 2 })
      expect(cloud.calls).to.deep.equal([])
    })

    it('reads what another process saved, not what it saved itself', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(2))
      const [name, content] = [...cloud.objects][0]
      cloud.objects.set(name.replace(/[^/]+$/, 'other.json.gz'), content)
      docsOf('aiAssistChats')[0].object = 'other'
      cloud.calls.length = 0
      await chatStore.getChat(PROJECT, USER, 'c')
      expect(callNames()).to.deep.equal(['read'])
    })

    it('keeps the stored chat when it cannot be read', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(2))
      docsOf('aiAssistChats')[0].object = 'missing'
      await rejectionOf(chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(1)))
      expect(docsOf('aiAssistChats')[0].messageCount).to.equal(2)
    })

    it('names no transcript that was not stored', async function () {
      const write = vi
        .spyOn(cloud.files, 'write')
        .mockRejectedValueOnce(new Error('S3 down'))
      await rejectionOf(chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(1)))
      write.mockRestore()
      expect(docsOf('aiAssistChats')).to.deep.equal([])
    })

    it('pages through chats, newest first', async function () {
      for (const id of ['a', 'b', 'c']) {
        await chatStore.saveChat(PROJECT, USER, id, transcriptOf(1))
      }
      for (const doc of docsOf('aiAssistChats')) doc.updatedAt = 5
      const first = await chatStore.listChatPage(PROJECT, USER, { limit: 2 })
      expect(first.chats.map(({ id }) => id)).to.deep.equal(['c', 'b'])
      const last = await chatStore.listChatPage(PROJECT, USER, {
        limit: 2,
        cursor: first.nextCursor,
      })
      expect(last.chats.map(({ id }) => id)).to.deep.equal(['a'])
      expect(last.nextCursor).to.equal(null)
    })

    it('truncates', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(4))
      await chatStore.truncateChat(PROJECT, USER, 'c', 'm2')
      const chat = await chatStore.getChat(PROJECT, USER, 'c')
      expect(chat.transcript).to.deep.equal(transcriptOf(3))
    })

    it('counts every chat of the user against the byte quota once', async function () {
      await chatStore.saveChat(PROJECT, USER, 'a', transcriptOf(1, 'x'.repeat(500)))
      await chatStore.saveChat(OTHER_PROJECT, USER, 'b', transcriptOf(1))
      const used = docsOf('aiAssistChats').reduce((sum, { bytes }) => sum + bytes, 0)
      Settings.aiAssist.maxChatBytesPerUser = used + 200
      await chatStore.saveChat(PROJECT, USER, 'a', transcriptOf(2, 'x'.repeat(500)).slice(0, 1).concat({ id: 'n', role: 'user', text: 'y' }))
      const err = await rejectionOf(
        chatStore.saveChat(OTHER_PROJECT, USER, 'b', transcriptOf(1, 'z'.repeat(500)))
      )
      expect(err.code).to.equal('QUOTA_EXCEEDED')
      await chatStore.saveChat(PROJECT, OTHER_USER, 'a', transcriptOf(1))
    })

    it('removes the oldest chat past the cap', async function () {
      const chats = cloud.collection('aiAssistChats')
      for (let i = 0; i < MAX_CHATS_PER_USER; i++) {
        const _id = `${PROJECT}-${USER}/old${i}`
        await chats.insertOne({ _id, projectId: PROJECT, userId: USER, id: `old${i}`, updatedAt: i, bytes: 1 })
      }
      await chatStore.saveChat(OTHER_PROJECT, USER, 'new', transcriptOf(1))
      expect(chats.docs.size).to.equal(MAX_CHATS_PER_USER)
      expect(chats.docs.has(`${PROJECT}-${USER}/old0`)).to.equal(false)
      expect(chats.docs.has(`${OTHER_PROJECT}-${USER}/new`)).to.equal(true)
    })

    it('deletes all of a user or a project, also files no chat names', async function () {
      await chatStore.saveChat(PROJECT, USER, 'c', transcriptOf(1))
      await chatStore.saveChat(PROJECT, OTHER_USER, 'c', transcriptOf(1))
      await chatStore.saveChat(OTHER_PROJECT, OTHER_USER, 'c', transcriptOf(1))
      cloud.objects.set(`chats/${PROJECT}-${USER}/broken/x.json.gz`, Buffer.from(''))
      await chatStore.deleteUserChats(USER)
      expect([...cloud.objects.keys()].filter(name => name.includes(USER))).to.deep.equal([])
      expect(cloud.objects.size).to.equal(2)
      await chatStore.deleteProjectChats(PROJECT)
      expect(docsOf('aiAssistChats').map(({ _id }) => _id)).to.deep.equal([
        `${OTHER_PROJECT}-${OTHER_USER}/c`,
      ])
      expect(docsOf('aiAssistFolders')).to.have.length(1)
      expect(cloud.objects.size).to.equal(1)
    })
  })

  describe('checkpoints', function () {
    const save = (id, files, chatId = 'c') =>
      checkpointStore.saveCheckpoint(PROJECT, USER, chatId, id, { files })
    const entry = (docId, originalContent) => ({ docId, originalContent, isNew: false })

    it('uploads the text of a file once a turn', async function () {
      await save('m1', { 'main.tex': entry(DOC, 'first') })
      await save('m1', { 'main.tex': entry(DOC, 'second') })
      await checkpointStore.recordWrites(PROJECT, USER, 'c', 'm1', {
        writes: [{ docId: DOC, before: 'first', after: 'second' }],
      })
      expect(callNames()).to.deep.equal(['write'])
      const { files, written } = await checkpointStore.getCheckpoint(PROJECT, USER, 'c', 'm1')
      expect(files['main.tex']).to.deep.equal(entry(DOC, 'first'))
      expect(written[DOC].userEdited).to.equal(false)
    })

    it('merges the turns of a rewind, with new ids', async function () {
      await save('m1', { 'main.tex': entry(DOC, 'first') })
      await save('m2', { 'main.tex': entry(DOC, 'second'), 'b.tex': entry(OTHER_DOC, 'b') })
      await checkpointStore.saveNewIds(PROJECT, USER, { [OTHER_DOC]: 'c'.repeat(24) })
      cloud.calls.length = 0
      const { files } = await checkpointStore.getRewindCheckpoint(PROJECT, USER, 'c', 'm1', {
        userMessageIds: ['m1', 'm2'],
      })
      expect(callNames()).to.deep.equal(['read', 'read'])
      expect(files).to.deep.equal({
        'main.tex': entry(DOC, 'first'),
        'b.tex': entry('c'.repeat(24), 'b'),
      })
    })

    it('does not take a missing text for an empty file', async function () {
      await save('m1', { 'main.tex': entry(DOC, 'first') })
      cloud.objects.clear()
      await rejectionOf(checkpointStore.getCheckpoint(PROJECT, USER, 'c', 'm1'))
    })

    it('copies checkpoints that outlive the first chat, within the quota', async function () {
      await save('m1', { 'main.tex': entry(DOC, 'first') })
      const copy = to =>
        checkpointStore.copyCheckpoints(PROJECT, USER, 'c', to, ['none', 'm1'])
      expect(await copy('fork')).to.deep.equal(['m1'])
      docsOf('aiAssistCheckpoints')[0].bytes = MAX_CHECKPOINT_BYTES_PER_USER
      expect(await copy('fork2')).to.deep.equal([])
      await checkpointStore.deleteChatCheckpoints(PROJECT, USER, 'c')
      const { chatId, files } = await checkpointStore.getCheckpoint(PROJECT, USER, 'fork', 'm1')
      expect(chatId).to.equal('fork')
      expect(files['main.tex'].originalContent).to.equal('first')
    })

    it('keeps the newest checkpoints of a chat, and deletes those of a user', async function () {
      for (let i = 0; i <= MAX_CHECKPOINTS_PER_CHAT; i++) {
        await save(`m${i}`, { 'main.tex': entry(DOC, `${i}`) })
        cloud.collection('aiAssistCheckpoints').docs.get(`${PROJECT}-${USER}/c/m${i}`).createdAt = i
      }
      expect(docsOf('aiAssistCheckpoints')).to.have.length(MAX_CHECKPOINTS_PER_CHAT)
      expect(await checkpointStore.getCheckpoint(PROJECT, USER, 'c', 'm0')).to.equal(null)
      await checkpointStore.deleteUserCheckpoints(USER)
      expect(cloud.objects.size).to.equal(0)
      expect(docsOf('aiAssistFolders')).to.deep.equal([])
    })
  })

  it('keeps language checks in MongoDB, the newest within the limit', async function () {
    const entry = { edits: [], text: 'A.b $c' }
    await languageCheckStore.store(PROJECT, [{ key: 'k.$1', entry }])
    expect({ ...(await languageCheckStore.lookup(PROJECT, ['k.$1', 'no'])) }).to.deep.equal({
      'k.$1': entry,
    })
    const checks = cloud.collection('aiAssistLanguageChecks')
    for (let i = 0; i < MAX_ENTRIES; i++) {
      checks.docs.set(`x${i}`, { _id: `x${i}`, projectId: PROJECT, chars: 1, at: i })
    }
    await languageCheckStore.store(PROJECT, [{ key: 'new', entry }])
    expect(checks.docs.size).to.equal(MAX_ENTRIES)
    expect(checks.docs.has('x0')).to.equal(false)
    expect(checks.docs.has('x2')).to.equal(true)
    await languageCheckStore.remove(PROJECT)
    expect(checks.docs.size).to.equal(0)
    expect(cloud.calls).to.deep.equal([])
  })

  it('keeps preferences in MongoDB', async function () {
    expect(await preferencesStore.get(USER)).to.equal(null)
    const saved = await preferencesStore.save(USER, { writingTools: {} })
    expect(await preferencesStore.get(USER)).to.deep.equal(saved)
    await preferencesStore.remove(USER)
    expect(await preferencesStore.get(USER)).to.equal(null)
    expect(cloud.calls).to.deep.equal([])
  })
})
