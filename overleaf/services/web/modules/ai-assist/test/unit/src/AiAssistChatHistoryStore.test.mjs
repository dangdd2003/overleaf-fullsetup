import { describe, it, beforeEach, afterEach } from 'vitest'
import { expect } from 'chai'
import fs from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import store, {
  sanitizeChatTitle,
  fallbackTitleFor,
  reorganizePromptToTitle,
} from '../../../app/src/AiAssistChatHistoryStore.mjs'
import { generateChatTitle } from '../../../app/src/AiAssistChatTitler.mjs'
import { ChatQuotaError } from '../../../app/src/AiAssistChatHistoryStore.mjs'

const PROJECT = '0123456789abcdef01234567'
const USER = 'abcdef0123456789abcdef01'

describe('AiAssistChatHistoryStore', function () {
  let dir
  let origDir

  beforeEach(async function () {
    dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'ai-chats-'))
    Settings.aiAssist = Settings.aiAssist || {}
    origDir = Settings.aiAssist.chatHistoryDir
    Settings.aiAssist.chatHistoryDir = dir
  })

  afterEach(async function () {
    Settings.aiAssist.chatHistoryDir = origDir
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('writes one JSON file per chat under <projectId>-<userId>', async function () {
    const transcript = [{ id: 'u0', role: 'user', text: 'Fix my table' }]
    const summary = await store.saveChat(PROJECT, USER, 'chat1', transcript)

    expect(summary).to.include({
      id: 'chat1',
      title: 'Fix My Table',
      messageCount: 1,
    })
    const raw = JSON.parse(
      await fs.readFile(
        Path.join(dir, `${PROJECT}-${USER}`, 'chat1.json'),
        'utf8'
      )
    )
    expect(raw.transcript).to.deep.equal(transcript)
  })

  it('lists newest first, loads and deletes chats', async function () {
    await store.saveChat(PROJECT, USER, 'old', [
      { id: 'u0', role: 'user', text: 'a' },
    ])
    await new Promise(resolve => setTimeout(resolve, 5))
    await store.saveChat(PROJECT, USER, 'new', [
      { id: 'u0', role: 'user', text: 'b' },
    ])

    expect((await store.listChats(PROJECT, USER)).map(c => c.id)).to.deep.equal(
      ['new', 'old']
    )
    expect((await store.getChat(PROJECT, USER, 'old')).title).to.equal('A')

    await store.deleteChat(PROJECT, USER, 'old')
    expect(await store.getChat(PROJECT, USER, 'old')).to.equal(null)
  })

  it('keeps createdAt across saves and rejects path-like chat ids', async function () {
    const first = await store.saveChat(PROJECT, USER, 'c', [])
    const second = await store.saveChat(PROJECT, USER, 'c', [])
    expect(second.createdAt).to.equal(first.createdAt)

    try {
      await store.getChat(PROJECT, USER, '../escape')
      expect.fail('should have thrown')
    } catch (err) {
      expect(err.message).to.equal('invalid chat id')
    }
  })

  it('keeps the transcript when a title and a save of the same chat race', async function () {
    await store.saveChat(PROJECT, USER, 'race', [
      { id: 'u0', role: 'user', text: 'first' },
    ])
    const longer = [
      { id: 'u0', role: 'user', text: 'first' },
      { id: 'a1', role: 'assistant', text: 'reply', toolCalls: [] },
    ]
    await Promise.all([
      store.saveChatTitle(PROJECT, USER, 'race', 'Generated title'),
      store.saveChat(PROJECT, USER, 'race', longer),
      store.saveChatTitle(PROJECT, USER, 'race', 'Generated title'),
    ])

    const chat = await store.getChat(PROJECT, USER, 'race')
    expect(chat.transcript).to.deep.equal(longer)
    expect(chat.title).to.equal('Generated title')
  })

  it('does not create an empty chat for a title of a chat never saved', async function () {
    const summary = await store.saveChatTitle(PROJECT, USER, 'ghost', 'Title')
    expect(summary).to.equal(null)
    expect(await store.listChats(PROJECT, USER)).to.deep.equal([])
  })

  it('does not bring a deleted chat back with a title arriving late', async function () {
    await store.saveChat(PROJECT, USER, 'gone', [
      { id: 'u0', role: 'user', text: 'a' },
    ])
    await Promise.all([
      store.deleteChat(PROJECT, USER, 'gone'),
      store.saveChatTitle(PROJECT, USER, 'gone', 'Late title'),
    ])
    expect(await store.getChat(PROJECT, USER, 'gone')).to.equal(null)
  })

  it('counts steps from the transcript, not stale stored stats', async function () {
    await store.saveChat(PROJECT, USER, 'stale', [
      { id: 'u0', role: 'user', text: 'a' },
    ])
    const file = Path.join(dir, `${PROJECT}-${USER}`, 'stale.json')
    const stored = JSON.parse(await fs.readFile(file, 'utf8'))
    stored.stats = { totalSteps: 99, durationMs: 0 }
    await fs.writeFile(file, JSON.stringify(stored))

    const summary = await store.saveChat(PROJECT, USER, 'stale', [
      { id: 'u0', role: 'user', text: 'a' },
      { id: 'a1', role: 'assistant', text: 'b', toolCalls: [] },
    ])
    expect(summary.totalSteps).to.equal(2)
  })

  it('counts steps from the transcript as it grows', async function () {
    await store.saveChat(PROJECT, USER, 'steps', [
      { id: 'u0', role: 'user', text: 'a' },
    ])
    const summary = await store.saveChat(PROJECT, USER, 'steps', [
      { id: 'u0', role: 'user', text: 'a' },
      { id: 'a1', role: 'assistant', text: 'b', toolCalls: [] },
      { id: 'u2', role: 'user', text: 'c' },
    ])
    expect(summary.totalSteps).to.equal(3)
    const [listed] = await store.listChats(PROJECT, USER)
    expect(listed.totalSteps).to.equal(3)
  })

  it('sanitizes AI-generated chat titles', function () {
    expect(sanitizeChatTitle('  "Title: Fix LaTeX Bibliography."  ')).to.equal(
      'Fix LaTeX Bibliography'
    )
    expect(
      sanitizeChatTitle(
        '**Chat Topic: Quantum Key Distribution**\nSome other line'
      )
    ).to.equal('Quantum Key Distribution')
    expect(sanitizeChatTitle('`Add Author Affiliations:`')).to.equal(
      'Add Author Affiliations'
    )
  })

  it('titles a very long line quickly', async function () {
    const quotes = `a${'"'.repeat(200_000)}b`
    const started = Date.now()
    expect(sanitizeChatTitle(quotes)).to.equal('a')
    sanitizeChatTitle(`Title:${quotes}`)
    sanitizeChatTitle(`a${'!'.repeat(200_000)}b`)
    reorganizePromptToTitle(quotes)
    reorganizePromptToTitle(`Edit a.tex to ${quotes}`)
    reorganizePromptToTitle(`Draft ${'a'.repeat(200_000)}`)
    reorganizePromptToTitle(`Draft ${'in the '.repeat(30_000)}`)
    expect(Date.now() - started).to.be.below(2000)

    await store.saveChat(PROJECT, USER, 'chat_long', [
      { role: 'user', text: 'hello' },
    ])
    const saved = await store.saveChatTitle(
      PROJECT,
      USER,
      'chat_long',
      'word '.repeat(200_000)
    )
    expect(saved.title).to.equal('word '.repeat(11).trim())
    expect(sanitizeChatTitle(`\n  ${' '.repeat(5000)}Short title`)).to.equal(
      'Short title'
    )
  }, 60_000)

  it('reorganizes user prompt into a concise title like Claude AI', function () {
    expect(
      reorganizePromptToTitle(
        'Edit main.tex to tighten passive phrasing and fix grammar with minimal localized changes'
      )
    ).to.equal('Tighten Passive Phrasing in main.tex')

    expect(
      reorganizePromptToTitle(
        'Scan this project for unsupported statements, claims, or assertions that lack citations'
      )
    ).to.equal('Scan for Unsupported Statements')

    expect(
      reorganizePromptToTitle(
        'Inspect the compile log and resolve the 15 compile-blocking errors'
      )
    ).to.equal('Resolve Compile Errors')

    expect(
      reorganizePromptToTitle(
        'Draft a concise 200-word abstract in the abstract environment of main.tex based on structure'
      )
    ).to.equal('Draft Abstract in main.tex')
  })

  it('does not end a title in the middle of a phrase', function () {
    expect(
      reorganizePromptToTitle('Read main.tex and list its sections')
    ).to.equal('Read main.tex And List Its Sections')
    expect(
      reorganizePromptToTitle(
        'Check that every figure in the results chapter is mentioned in the text'
      )
    ).to.equal('Check That Every Figure In The Results Chapter')
  })

  it('preserves existing AI-generated title across subsequent saves', async function () {
    const chat = await store.saveChat(PROJECT, USER, 'chat_ai', [
      { role: 'user', text: 'first long prompt that could be anything' },
    ])
    expect(chat.id).to.equal('chat_ai')

    // AI generated or custom rename
    await store.saveChatTitle(PROJECT, USER, 'chat_ai', 'Smart Generated Title')

    // Later turn saves chat again
    const updated = await store.saveChat(PROJECT, USER, 'chat_ai', [
      { role: 'user', text: 'first long prompt that could be anything' },
      { role: 'assistant', text: 'reply' },
      { role: 'user', text: 'second message' },
    ])

    expect(updated.title).to.equal('Smart Generated Title')
    expect(updated.titleGenerated).to.be.true
  })

  it('names blank or short prompts without a model call', function () {
    expect(generateChatTitle(null)).to.equal('New chat')
    expect(generateChatTitle('inspect build warnings')).to.equal('Resolve Build Warnings')
  })

  it('drops a message stored twice in a row, as a chat reopened mid-run saved it', async function () {
    const file = Path.join(dir, `${PROJECT}-${USER}`, 'twice.json')
    await fs.mkdir(Path.dirname(file), { recursive: true })
    const question = { id: 'u0', role: 'user', text: 'Scan this project' }
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 2,
        id: 'twice',
        title: 'Scan',
        transcript: [
          question,
          { ...question },
          { id: 'a2', role: 'assistant', text: 'Done', toolCalls: [] },
        ],
      })
    )

    const loaded = await store.getChat(PROJECT, USER, 'twice')
    expect(loaded.transcript.map(entry => entry.id)).to.deep.equal(['u0', 'a2'])

    await store.saveChat(PROJECT, USER, 'twice', [
      question,
      { ...question },
      { id: 'a2', role: 'assistant', text: 'Done again', toolCalls: [] },
    ])
    const saved = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(saved.transcript.map(entry => entry.id)).to.deep.equal(['u0', 'a2'])
  })

  it('restores missing top turns when saving a truncated transcript', async function () {
    const fullTranscript = [
      { id: 'u0', role: 'user', text: 'Step 1: start research' },
      { id: 'a0', role: 'assistant', text: 'Researched step 1', toolCalls: [] },
      { id: 'u1', role: 'user', text: 'Step 2: draft outline' },
      { id: 'a1', role: 'assistant', text: 'Drafted outline', toolCalls: [] },
      { id: 'u2', role: 'user', text: 'Step 3: write section' },
      { id: 'a2', role: 'assistant', text: 'Wrote section', toolCalls: [] },
    ]

    // Save full transcript first
    await store.saveChat(PROJECT, USER, 'long-chat', fullTranscript)

    // Simulate client sending a transcript missing the top 2 turns (u0, a0)
    const truncatedClientTranscript = [
      { id: 'u1', role: 'user', text: 'Step 2: draft outline' },
      { id: 'a1', role: 'assistant', text: 'Drafted outline', toolCalls: [] },
      { id: 'u2', role: 'user', text: 'Step 3: write section' },
      { id: 'a2', role: 'assistant', text: 'Wrote section', toolCalls: [] },
      { id: 'u3', role: 'user', text: 'Step 4: compile' },
      { id: 'a3', role: 'assistant', text: 'Compiled successfully', toolCalls: [] },
    ]

    const updated = await store.saveChat(
      PROJECT,
      USER,
      'long-chat',
      truncatedClientTranscript
    )

    // Should contain all 8 turns: u0, a0, u1, a1, u2, a2, u3, a3
    expect(updated.messageCount).to.equal(8)
    const reloaded = await store.getChat(PROJECT, USER, 'long-chat')
    expect(reloaded.transcript.length).to.equal(8)
    expect(reloaded.transcript[0].text).to.equal('Step 1: start research')
    expect(reloaded.transcript[1].text).to.equal('Researched step 1')
    expect(reloaded.transcript[7].text).to.equal('Compiled successfully')
    expect(reloaded.version).to.equal(2)
  })

  it('restores shrunk tool call results from stored transcript', async function () {
    const originalTranscript = [
      { id: 'u0', role: 'user', text: 'Read the big file' },
      {
        id: 'a0',
        role: 'assistant',
        text: 'File content below',
        toolCalls: [
          {
            id: 'call_read_1',
            name: 'read_file',
            args: { path: 'main.tex' },
            result: { path: 'main.tex', content: 'FULL UN-TRUNCATED CONTENT' },
            isError: false,
          },
        ],
        blocks: [
          {
            type: 'tool_call',
            call: {
              id: 'call_read_1',
              name: 'read_file',
              args: { path: 'main.tex' },
              result: { path: 'main.tex', content: 'FULL UN-TRUNCATED CONTENT' },
            },
          },
        ],
      },
    ]

    await store.saveChat(PROJECT, USER, 'tool-chat', originalTranscript)

    // Client sends back shrunk version
    const shrunkClientTranscript = [
      { id: 'u0', role: 'user', text: 'Read the big file' },
      {
        id: 'a0',
        role: 'assistant',
        text: 'File content below',
        toolCalls: [
          {
            id: 'call_read_1',
            name: 'read_file',
            args: { path: 'main.tex' },
            result: { truncated: true, _shrunk: true },
          },
        ],
        blocks: [
          {
            type: 'tool_call',
            call: {
              id: 'call_read_1',
              name: 'read_file',
              args: { path: 'main.tex' },
              result: { truncated: true, _shrunk: true },
            },
          },
        ],
      },
      { id: 'u1', role: 'user', text: 'Looks good, now edit line 5' },
    ]

    await store.saveChat(PROJECT, USER, 'tool-chat', shrunkClientTranscript)

    const reloaded = await store.getChat(PROJECT, USER, 'tool-chat')
    expect(reloaded.transcript[1].toolCalls[0].result).to.deep.equal({
      path: 'main.tex',
      content: 'FULL UN-TRUNCATED CONTENT',
    })
    expect(reloaded.transcript[1].blocks[0].call.result).to.deep.equal({
      path: 'main.tex',
      content: 'FULL UN-TRUNCATED CONTENT',
    })
  })

  describe('truncateChat', function () {
    it('truncates chat transcript inclusive of target user message', async function () {
      const transcript = [
        { id: 'u0', role: 'user', text: 'question 1' },
        { id: 'a0', role: 'assistant', text: 'answer 1' },
        { id: 'u1', role: 'user', text: 'question 2' },
        { id: 'a1', role: 'assistant', text: 'answer 2' },
      ]
      await store.saveChat(PROJECT, USER, 'trunc-chat', transcript)

      const truncated = await store.truncateChat(
        PROJECT,
        USER,
        'trunc-chat',
        'u1',
        { inclusive: true }
      )
      expect(truncated).to.not.be.null
      expect(truncated.transcript.map(e => e.id)).to.deep.equal(['u0', 'a0', 'u1'])

      const reloaded = await store.getChat(PROJECT, USER, 'trunc-chat')
      expect(reloaded.transcript.map(e => e.id)).to.deep.equal(['u0', 'a0', 'u1'])
    })

    it('truncates chat transcript exclusive of target user message when inclusive is false', async function () {
      const transcript = [
        { id: 'u0', role: 'user', text: 'question 1' },
        { id: 'a0', role: 'assistant', text: 'answer 1' },
        { id: 'u1', role: 'user', text: 'question 2' },
        { id: 'a1', role: 'assistant', text: 'answer 2' },
      ]
      await store.saveChat(PROJECT, USER, 'trunc-excl', transcript)

      const truncated = await store.truncateChat(
        PROJECT,
        USER,
        'trunc-excl',
        'u1',
        { inclusive: false }
      )
      expect(truncated).to.not.be.null
      expect(truncated.transcript.map(e => e.id)).to.deep.equal(['u0', 'a0'])
    })

    it('returns null when chat or message does not exist', async function () {
      const res1 = await store.truncateChat(PROJECT, USER, 'non-existent', 'u1')
      expect(res1).to.be.null

      await store.saveChat(PROJECT, USER, 'trunc-miss', [
        { id: 'u0', role: 'user', text: 'hello' },
      ])
      const res2 = await store.truncateChat(PROJECT, USER, 'trunc-miss', 'u999')
      expect(res2).to.be.null
    })
  })
})

describe('AiAssistChatHistoryStore storage', function () {
  let dir
  let origDir
  let origQuota
  const OTHER_PROJECT = 'fedcba9876543210fedcba98'
  const OTHER_USER = '111111111111111111111111'
  const turn = (id, text) => [{ id, role: 'user', text }]

  beforeEach(async function () {
    dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'ai-chats-quota-'))
    Settings.aiAssist = Settings.aiAssist || {}
    origDir = Settings.aiAssist.chatHistoryDir
    origQuota = Settings.aiAssist.maxChatBytesPerUser
    Settings.aiAssist.chatHistoryDir = dir
  })

  afterEach(async function () {
    Settings.aiAssist.chatHistoryDir = origDir
    Settings.aiAssist.maxChatBytesPerUser = origQuota
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('refuses a save that takes the user past the byte quota, and lets shrinking saves through', async function () {
    const big = turn('u0', 'x'.repeat(4000))
    await store.saveChat(PROJECT, USER, 'a', big)
    Settings.aiAssist.maxChatBytesPerUser = 6000
    let refused
    try {
      await store.saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'y'.repeat(4000)))
    } catch (err) {
      refused = err
    }
    expect(refused).to.be.instanceOf(ChatQuotaError)
    expect(refused.code).to.equal('QUOTA_EXCEEDED')
    expect(
      await fs.access(Path.join(dir, `${OTHER_PROJECT}-${USER}`, 'b.json')).then(
        () => true,
        () => false
      )
    ).to.equal(false)
    // Another user is counted separately
    await store.saveChat(OTHER_PROJECT, OTHER_USER, 'b', turn('u0', 'y'.repeat(4000)))
    // Shrinking the existing chat is always allowed
    await store.saveChat(PROJECT, USER, 'a', turn('u0', 'z'))
    await store.saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'y'.repeat(100)))
  })

  it('counts bytes across projects, and frees them on delete', async function () {
    Settings.aiAssist.maxChatBytesPerUser = 5000
    await store.saveChat(PROJECT, USER, 'a', turn('u0', 'x'.repeat(2500)))
    expect(
      await store
        .saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'y'.repeat(2500)))
        .then(
          () => null,
          err => err
        )
    ).to.be.instanceOf(ChatQuotaError)
    await store.deleteChat(PROJECT, USER, 'a')
    await store.saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'y'.repeat(2500)))
    expect(await store.listChats(OTHER_PROJECT, USER)).to.have.length(1)
  })

  it('deletes every chat of one user and leaves the others', async function () {
    await store.saveChat(PROJECT, USER, 'a', turn('u0', 'a'))
    await store.saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'b'))
    await store.saveChat(PROJECT, OTHER_USER, 'c', turn('u0', 'c'))
    await store.deleteUserChats(USER)
    await store.deleteUserChats(USER)
    expect(await store.listChats(PROJECT, USER)).to.deep.equal([])
    expect(await store.listChats(OTHER_PROJECT, USER)).to.deep.equal([])
    expect(await store.listChats(PROJECT, OTHER_USER)).to.have.length(1)
  })

  it('deletes every chat of one project, of every user', async function () {
    await store.saveChat(PROJECT, USER, 'a', turn('u0', 'a'))
    await store.saveChat(PROJECT, OTHER_USER, 'c', turn('u0', 'c'))
    await store.saveChat(OTHER_PROJECT, USER, 'b', turn('u0', 'b'))
    await store.deleteProjectChats(PROJECT)
    await store.deleteProjectChats(PROJECT)
    expect(await store.listChats(PROJECT, USER)).to.deep.equal([])
    expect(await store.listChats(PROJECT, OTHER_USER)).to.deep.equal([])
    expect(await store.listChats(OTHER_PROJECT, USER)).to.have.length(1)
  })

  it('never follows a symlink out of the data directory', async function () {
    const outside = await fs.mkdtemp(Path.join(os.tmpdir(), 'ai-outside-'))
    try {
      await fs.writeFile(Path.join(outside, 'keep.txt'), 'keep')
      await fs.symlink(outside, Path.join(dir, `${PROJECT}-${USER}`))
      await store.deleteUserChats(USER)
      await store.deleteProjectChats(PROJECT)
      expect(await fs.readFile(Path.join(outside, 'keep.txt'), 'utf8')).to.equal('keep')
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects ids that are not ObjectId hex', async function () {
    const failure = async promise => {
      try {
        await promise
      } catch (err) {
        return err.message
      }
      return null
    }
    expect(await failure(store.deleteUserChats('../x'))).to.equal('invalid user id')
    expect(await failure(store.deleteProjectChats('nope'))).to.equal(
      'invalid project id'
    )
  })

  it('marks a failed run on the saved chat with codes only', async function () {
    await store.saveChat(PROJECT, USER, 'failed', [
      { id: 'u0', role: 'user', text: 'hello' },
    ])
    await store.markChatFailed(PROJECT, USER, 'failed', {
      type: 'error',
      code: 'providerAuth',
      status: 401,
      message: 'key sk-secret refused',
    })
    const chat = await store.getChat(PROJECT, USER, 'failed')
    expect(chat.transcript[0].failure).to.deep.equal({
      code: 'providerAuth',
      status: 401,
    })

    // A save cannot put provider text there, and a later one clears it
    await store.saveChat(PROJECT, USER, 'failed', [
      { id: 'u0', role: 'user', text: 'hello', failure: { code: 'bad code!' } },
    ])
    const saved = await store.getChat(PROJECT, USER, 'failed')
    expect(saved.transcript[0]).to.not.have.property('failure')

    await store.markChatFailed(PROJECT, USER, 'never-saved', { code: 'x' })
    expect(await store.getChat(PROJECT, USER, 'never-saved')).to.equal(null)
  })
})
