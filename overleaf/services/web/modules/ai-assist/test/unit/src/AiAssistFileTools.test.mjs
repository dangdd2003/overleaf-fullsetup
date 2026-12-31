import fs from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import {
  addDoc,
  addFile,
  at,
  core,
  docUpdater,
  editor,
  mockCore,
  PROJECT,
  reset,
  textAt,
  tree,
  type,
  USER,
} from './fakeCore.mjs'

const account = vi.hoisted(() => ({ switches: {} }))

mockCore()
const subscription = '../../../../../app/src/Features/Subscription'
vi.doMock(`${subscription}/AdminFeatureOverride.mjs`, async importOriginal => ({
  ...(await importOriginal()),
  getAdminFeatureOverrides: async () => account.switches,
  getAdminFeatureOverride: async (_userId, key) => account.switches[key],
}))
vi.doMock('../../../app/src/AiAssistPreference.mjs', () => ({
  isAiEnabled: async () => true,
}))
vi.doMock('../../../app/src/AiAssistMeteredProvider.mjs', () => ({
  meteredProvider: client => client,
  MAX_OUTPUT_TOKENS: 4096,
}))

const { AiAssistTools } = await import('../../../app/src/AiAssistTools.mjs')
const { AiAssistRunManager } =
  await import('../../../app/src/AiAssistRunManager.mjs')
const { AiAssistCheckpointController } =
  await import('../../../app/src/AiAssistCheckpointController.mjs')
const { default: checkpointStore } =
  await import('../../../app/src/AiAssistCheckpointStore.mjs')
const { extractLedger, renderLedger } =
  await import('../../../app/src/AiAssistCompaction.mjs')
const { renderToolResult } =
  await import('../../../app/src/AiAssistToolRender.mjs')

const CHAT = 'chat_files'
const originalSettings = Settings.aiAssist
let tools, manager, controller, dir, asked, offered, runs

beforeEach(async () => {
  reset()
  Object.assign(account, { switches: {} })
  dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'ai-file-tools-'))
  Settings.aiAssist = {
    ...originalSettings,
    enabled: true,
    checkpointsDir: dir,
  }
  tools = new AiAssistTools()
  controller = new AiAssistCheckpointController({
    checkpointStore,
    labelBeforeChange: async () => {},
  })
  runs = 0
})

afterEach(async () => {
  Settings.aiAssist = originalSettings
  await fs.rm(dir, { recursive: true, force: true })
  for (const call of Object.values(editor)) call.mockClear()
})

/**
 * One message of the user: a run in which the model makes the calls, each in a
 * step of its own unless `inOneStep`. `decide` answers each approval, and may
 * change the project first. Gives the results in order.
 */
async function send(
  messageId,
  calls,
  { decide = () => ({ accepted: true }), inOneStep = false, ...run } = {}
) {
  const runId = `run-${++runs}`
  asked = []
  offered = []
  const results = []
  const steps = inOneStep ? [calls] : calls.map(call => [call])
  let id = 0
  manager = new AiAssistRunManager({
    tools,
    checkpointStore,
    labelBeforeChange: async () => {},
    assertProjectAccess: async () => {},
    chatHistoryStore: {},
    connectorSessionFactory: async () => null,
    store: {
      createRun: async () => {},
      updateStatus: async () => {},
      setPendingApproval: async () => {},
      clearPendingApproval: async () => {},
      getRun: async () => ({ status: 'running' }),
      setMode: async () => {},
      appendEvent: async (_runId, event) => {
        if (event.type === 'toolCallFinished') results.push(event.result)
        if (event.type !== 'awaitingApproval') return 1
        asked.push(event)
        const decision = await decide(event)
        setTimeout(() =>
          manager.approveEdit(runId, { id: event.id, ...decision })
        )
        return 1
      },
    },
    clientFactory: () => ({
      async *streamChat({ tools: specs }) {
        offered.push((specs ?? []).map(({ name }) => name))
        const step = steps.shift()
        if (!step) {
          yield { type: 'text', text: 'Done.' }
          return
        }
        for (const [name, args] of step) {
          yield { type: 'tool_call', id: `${name}-${++id}`, name, args }
        }
      },
    }),
  })
  await manager.startRun({
    runId,
    chatId: CHAT,
    projectId: PROJECT,
    userId: USER,
    transcript: [{ role: 'user', id: messageId, text: 'go' }],
    providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    ...run,
  })
  await manager.waitForRun(runId)
  return results
}

async function respond(action, body) {
  const res = {
    status() {
      return this
    },
    json(answer) {
      this.body = answer
      return this
    },
  }
  await action(
    {
      params: { Project_id: PROJECT, chatId: CHAT },
      session: { user: { _id: USER } },
      body,
    },
    res
  )
  return res.body
}
const rewindTo = (userMessageId, userMessageIds) =>
  respond(controller.rewind, {
    userMessageId,
    userMessageIds,
    restoreCode: true,
  })
const checkTo = (userMessageId, userMessageIds) =>
  respond(controller.check, { userMessageId, userMessageIds })

const scope = { projectId: PROJECT, userId: USER }
const preview = (name, args) => tools.checkFileChange(name, args, scope)
/** Runs a call that is already approved. */
async function run(name, args) {
  const { reviewAnchor } = await preview(name, args)
  return tools.execute(name, args, {
    ...scope,
    reviewAnchor,
    beforeChange: async () => {},
  })
}

const RENAME = { kind: 'label', from: 'fig:a', to: 'fig:b' }

describe('rename_symbol', () => {
  beforeEach(() => {
    addDoc('main.tex', 'See \\ref{fig:a}.\nAnd \\cref{fig:a}.')
    addDoc('sec.tex', '\\label{fig:a}')
    addDoc('other.tex', 'none')
  })

  it('shows every change, and then makes exactly those', async () => {
    const [result] = await send('m1', [['rename_symbol', RENAME]])
    expect(asked).toHaveLength(1)
    expect(asked[0].kind).toBe('file')
    expect(asked[0].file).toEqual({
      toolName: 'rename_symbol',
      symbol: 'label',
      from: 'fig:a',
      to: 'fig:b',
      total: 3,
      files: [
        {
          path: 'main.tex',
          count: 2,
          edits: [
            {
              line: 1,
              before: 'See \\ref{fig:a}.',
              after: 'See \\ref{fig:b}.',
            },
            {
              line: 2,
              before: 'And \\cref{fig:a}.',
              after: 'And \\cref{fig:b}.',
            },
          ],
        },
        {
          path: 'sec.tex',
          count: 1,
          edits: [
            { line: 1, before: '\\label{fig:a}', after: '\\label{fig:b}' },
          ],
        },
      ],
      references: [],
    })
    expect(result).toEqual({
      status: 'renamed',
      kind: 'label',
      from: 'fig:a',
      to: 'fig:b',
      total: 3,
      files: [
        { path: 'main.tex', count: 2 },
        { path: 'sec.tex', count: 1 },
      ],
      skipped: [],
      references: [],
    })
    expect(textAt('main.tex')).toBe('See \\ref{fig:b}.\nAnd \\cref{fig:b}.')
  })

  it('shows at most 20 files with 20 edits each', async () => {
    for (let i = 0; i < 25; i++) {
      addDoc(`part${i}.tex`, Array(30).fill('\\ref{fig:a}').join('\n'))
    }
    const { file } = await preview('rename_symbol', RENAME)
    expect(file.files).toHaveLength(20)
    expect(Math.max(...file.files.map(({ edits }) => edits.length))).toBe(20)
    expect(file.moreFiles).toBe(7)
    expect(file.total).toBe(753)
  })

  it('writes nothing when one file changed after the approval was shown', async () => {
    const before = tree()
    const [result] = await send('m1', [['rename_symbol', RENAME]], {
      decide: () => {
        type('main.tex', 'See \\ref{fig:a}, typed.')
        return { accepted: true }
      },
    })
    expect(result.status).toBe('drifted')
    expect(tree()).toEqual({
      ...before,
      'main.tex': 'See \\ref{fig:a}, typed.',
    })
    // Nor does a rewind then take back what the user typed
    expect((await checkTo('m1')).canRewind).toBe(false)
  })

  it('refuses when the live text of a file is older than the stored one', async () => {
    const before = tree()
    const { getStoredVersions } = tools.docUpdater
    tools.docUpdater = {
      ...tools.docUpdater,
      getStoredVersions: async projectId =>
        (await getStoredVersions(projectId)).set(at('sec.tex').id, 9),
    }
    const [result] = await send('m1', [['rename_symbol', RENAME]])
    expect(result.status).toBe('error')
    expect(result.error).toContain('sec.tex cannot be changed')
    expect(asked).toEqual([])
    expect(tree()).toEqual(before)
  })

  it('is off when cross references are, and says so', async () => {
    core.canRename = false
    const [result] = await send('m1', [['rename_symbol', RENAME]])
    expect(result.status).toBe('error')
    expect(result.error).toContain('turned off for this account')
    expect(asked).toEqual([])
  })

  it('refuses names that are taken, invalid, unknown or the same', async () => {
    addDoc('more.tex', '\\label{fig:c}')
    const errorOf = async args =>
      (await preview('rename_symbol', { ...RENAME, ...args })).error
    expect(await errorOf({ to: 'fig:c' })).toContain('already in use')
    expect(await errorOf({ to: 'fig}{x' })).toContain('cannot be the name')
    expect(await errorOf({ from: 'fig:none' })).toContain('No label named')
    expect(await errorOf({ to: 'fig:a' })).toContain('same as the old one')
    expect(await errorOf({ kind: 'file' })).toContain("'kind'")
    expect(await errorOf({ to: undefined })).toContain('both required')
  })

  it('judges the text after a rename as the text after an edit', async () => {
    addDoc('cmd.tex', '\\newcommand{\\say}[1]{#1}\n\\say{|ls}')
    const change = { kind: 'macro', from: '\\say' }
    const toInput = await preview('rename_symbol', { ...change, to: '\\input' })
    expect(toInput.status).toBe('error')
    const guard = vi.spyOn(tools, '_latexEscapeRefusal')
    expect(
      (await preview('rename_symbol', { ...change, to: '\\tell' })).status
    ).toBe('ok')
    expect(guard).toHaveBeenCalledWith(
      PROJECT,
      'cmd.tex',
      '\\newcommand{\\say}[1]{#1}\n\\say{|ls}',
      '\\newcommand{\\tell}[1]{#1}\n\\tell{|ls}'
    )
    guard.mockResolvedValue({ status: 'error', error: 'escape' })
    expect((await preview('rename_symbol', RENAME)).error).toBe('escape')
  })

  it('asks for the file when a name has several meanings, and only then', async () => {
    addDoc('a.typ', '#let foo = 1\n#foo')
    addDoc('b.typ', '#let foo = 2\n#foo')
    const args = { kind: 'macro', from: 'foo', to: 'bar' }
    const unclear = await preview('rename_symbol', args)
    expect(unclear.error).toContain('a.typ, b.typ')
    await run('rename_symbol', { ...args, path: 'b.typ' })
    expect(textAt('a.typ')).toBe('#let foo = 1\n#foo')
    expect(textAt('b.typ')).toBe('#let bar = 2\n#bar')
    await run('rename_symbol', { ...args, to: 'baz' })
    expect(textAt('a.typ')).toBe('#let baz = 1\n#baz')
  })

  it('renames a Typst label without being told the file', async () => {
    addDoc('t.typ', '= One <intro>\nSee @intro.')
    await run('rename_symbol', { kind: 'label', from: 'intro', to: 'start' })
    expect(textAt('t.typ')).toBe('= One <start>\nSee @start.')
  })

  it('renames a citation key in the bibliography and where it is cited', async () => {
    addDoc('refs.bib', '@book{knuth,\n title={T}}')
    addDoc('cite.tex', '\\cite{knuth}')
    addDoc('cite.typ', 'See @knuth.')
    await run('rename_symbol', { kind: 'citation', from: 'knuth', to: 'tex86' })
    expect(textAt('refs.bib')).toContain('@book{tex86,')
    expect(textAt('cite.tex')).toBe('\\cite{tex86}')
    expect(textAt('cite.typ')).toBe('See @tex86.')
  })

  it('lists the lines of Markdown files that still use the old name', async () => {
    addDoc('refs.bib', '@book{knuth,\n title={T}}')
    addDoc(
      'paper.Rmd',
      'Raw \\cite{knuth}.\nSee [@knuth].\n```{r}\ncitet("knuth")\n```\nA knuth.'
    )
    addDoc('notes.qmd', 'As @knuth says, unlike @knuth2.')
    const args = { kind: 'citation', from: 'knuth', to: 'tex86' }
    const references = [
      { path: 'notes.qmd', line: 1, text: 'As @knuth says, unlike @knuth2.' },
      { path: 'paper.Rmd', line: 2, text: 'See [@knuth].' },
      { path: 'paper.Rmd', line: 4, text: 'citet("knuth")' },
    ]
    expect((await preview('rename_symbol', args)).file.references).toEqual(
      references
    )
    const result = await run('rename_symbol', args)
    expect(result.references).toEqual(references)
    expect(textAt('paper.Rmd')).toContain('Raw \\cite{tex86}.')
    expect(renderToolResult('rename_symbol', result)).toContain(
      'paper.Rmd:2: See [@knuth].'
    )
  })

  it('lists cross references and macros in Markdown files too', async () => {
    addDoc('book.Rmd', 'Figure \\@ref(fig:a).')
    addDoc('pre.tex', '\\newcommand{\\say}{x}')
    addDoc('talk.md', 'We \\say this, \\saying more.\nWe \\saying.')
    const linesOf = async args =>
      (await preview('rename_symbol', args)).file.references.map(
        ({ path, line }) => `${path}:${line}`
      )
    expect(await linesOf(RENAME)).toEqual(['book.Rmd:1'])
    expect(
      await linesOf({ kind: 'macro', from: '\\say', to: '\\tell' })
    ).toEqual(['talk.md:1'])
  })

  it('does not list lines that it changed, or that mean another name', async () => {
    addDoc(
      'book.Rmd',
      '\\label{sec}\nSee \\ref{sec}.\nAnd \\@ref(sec), \\ref{sec}.'
    )
    addDoc('t.typ', '= One <own>\nSee @own.')
    const { file } = await preview('rename_symbol', {
      kind: 'label',
      from: 'sec',
      to: 'sec2',
    })
    expect(file.references).toEqual([
      { path: 'book.Rmd', line: 3, text: 'And \\@ref(sec), \\ref{sec2}.' },
    ])
    const typst = { kind: 'label', from: 'own', to: 'own2' }
    expect((await preview('rename_symbol', typst)).file.references).toEqual([])
  })

  it('says where a name is that only Markdown files have', async () => {
    addDoc('book.Rmd', '# One {#intro}\nSee \\@ref(intro).')
    const { status, error } = await preview('rename_symbol', {
      kind: 'label',
      from: 'intro',
      to: 'start',
    })
    expect(status).toBe('error')
    expect(error).toContain('edit_file')
    expect(error).toContain('book.Rmd:1, book.Rmd:2')
  })

  it('asks in Accept edits when a file with R code changes, and only then', async () => {
    await send('m1', [['rename_symbol', RENAME]], { mode: 'acceptEdits' })
    expect(asked).toEqual([])
    expect(textAt('sec.tex')).toBe('\\label{fig:b}')
    addDoc('r.Rnw', '\\ref{fig:b}')
    const next = { ...RENAME, from: 'fig:b', to: 'fig:c' }
    await send('m2', [['rename_symbol', next]], { mode: 'acceptEdits' })
    expect(asked).toHaveLength(1)
  })
})

describe('move_file', () => {
  beforeEach(() => {
    core.rootDocId = addDoc('main.tex', '\\input{intro}\n\\input{intro.tex}').id
    addDoc('intro.tex', 'Hello')
  })

  it('moves and renames, makes the folder, and lists what names the old path', async () => {
    const [result] = await send('m1', [
      ['move_file', { path: 'intro.tex', newPath: 'chapters/one.tex' }],
    ])
    const references = [
      { path: 'main.tex', line: 1, text: '\\input{intro}' },
      { path: 'main.tex', line: 2, text: '\\input{intro.tex}' },
    ]
    expect(asked[0].kind).toBe('file')
    expect(asked[0].file).toEqual({
      toolName: 'move_file',
      path: 'intro.tex',
      newPath: 'chapters/one.tex',
      fileKind: 'doc',
      runsCode: false,
      references,
    })
    expect(result).toEqual({
      status: 'moved',
      from: 'intro.tex',
      path: 'chapters/one.tex',
      references,
    })
    expect(Object.keys(tree())).toEqual(['chapters/one.tex', 'main.tex'])
  })

  it('caps the references it lists', async () => {
    addDoc('many.tex', Array(30).fill('\\input{intro}').join('\n'))
    const { file } = await preview('move_file', {
      path: 'intro.tex',
      newPath: 'one.tex',
    })
    expect(file.references).toHaveLength(20)
    expect(file.moreReferences).toBe(12)
  })

  it('does not take other files or plain words for references', async () => {
    addDoc('text.tex', 'the intro\n\\input{old/intro}\n\\input{introduction}')
    const { file } = await preview('move_file', {
      path: 'intro.tex',
      newPath: 'one.tex',
    })
    expect(file.references.map(({ path }) => path)).toEqual([
      'main.tex',
      'main.tex',
    ])
  })

  it('refuses paths that are not a new place in this project', async () => {
    addDoc('chapters/two.tex', '')
    const errorOf = async (newPath, path = 'intro.tex') =>
      (await preview('move_file', { path, newPath })).error
    expect(await errorOf('../x.tex')).toContain('Path traversal forbidden')
    expect(await errorOf('a\\..\\..\\x.tex')).toContain('Path traversal')
    expect(await errorOf('%2e%2e/x.tex')).toContain('Path traversal')
    expect(await errorOf('x.tex', '../intro.tex')).toContain('Path traversal')
    expect(await errorOf('main.tex')).toContain('already exists')
    expect(await errorOf('/main.tex')).toContain('already exists')
    expect(await errorOf('Main.tex')).toContain('only in its spelling')
    expect(await errorOf('Chapters/x.tex')).toContain('only in its spelling')
    expect(await errorOf('main.tex/x.tex')).toContain('is a file, not a folder')
    expect(await errorOf('chapters')).toContain('is a folder')
    expect(await errorOf('chapters/')).toContain('with the file name')
    expect(await errorOf('')).toContain("'newPath'")
    expect(await errorOf('ma\u200bin.tex')).toContain('invisible')
    expect(await errorOf('intro.tex')).toContain('already at')
    expect(await errorOf('x.tex', 'chapters')).toContain('is a folder')
    expect(await errorOf('x.tex', 'two.tex')).toContain('File not found')
    expect(await errorOf('x.tex', 'Intro.tex')).toContain('File not found')
    expect(editor.moveEntity).not.toHaveBeenCalled()
    expect(editor.mkdirp).not.toHaveBeenCalled()
  })

  it('keeps the file in its folder when only a new name is given', async () => {
    addDoc('chapters/two.tex', 'Two')
    const moved = await run('move_file', {
      path: 'chapters/two.tex',
      newPath: 'three.tex',
    })
    expect(moved.path).toBe('chapters/three.tex')
    const { error } = await preview('move_file', {
      path: 'chapters/three.tex',
      newPath: 'chapters',
    })
    expect(error).toContain('is a folder')
    // The main folder is still reachable
    await run('move_file', { path: moved.path, newPath: '/four.tex' })
    expect(textAt('four.tex')).toBe('Two')
    await run('move_file', { path: 'four.tex', newPath: 'chapters/four.tex' })
    await run('move_file', { path: 'chapters/four.tex', newPath: 'four.tex' })
    expect(textAt('four.tex')).toBe('Two')
  })

  it('can change only the case of a name, and reads \\ as /', async () => {
    await run('move_file', { path: '/intro.tex', newPath: 'Intro.tex' })
    expect(textAt('Intro.tex')).toBe('Hello')
    await run('move_file', { path: 'Intro.tex', newPath: 'a\\Intro.tex' })
    expect(textAt('a/Intro.tex')).toBe('Hello')
  })

  it('refuses a text that LaTeX would only run under the new name', async () => {
    addDoc('x.md', '```\n\\input{/etc/passwd}\n```')
    const result = await preview('move_file', {
      path: 'x.md',
      newPath: 'x.tex',
    })
    expect(result.status).toBe('error')
    const kept = await preview('move_file', { path: 'x.md', newPath: 'y.md' })
    expect(kept.status).toBe('ok')
  })

  it('keeps the main document one that compiles', async () => {
    const result = await preview('move_file', {
      path: 'main.tex',
      newPath: 'main.txt',
    })
    expect(result.error).toContain('must keep its extension')
    await run('move_file', { path: 'main.tex', newPath: 'src/paper.tex' })
    expect(at('src/paper.tex').id).toBe(core.rootDocId)
  })

  it.each([
    ['notes.txt', 'latexmkrc'],
    ['latexmkrc', 'old.txt'],
    ['notes.txt', 'AGENTS.md'],
    ['AGENTS.md', 'notes2.txt'],
    ['notes.txt', 'run.R'],
    ['notes.txt', 'notes.Rmd'],
    ['plot.png', 'plot.pdf'],
  ])('always asks before moving %s to %s', async (path, newPath) => {
    addDoc('notes.txt', 'x')
    if (path === 'latexmkrc' || path === 'AGENTS.md') addDoc(path, 'x')
    addFile('plot.png', 'image')
    const options = { mode: 'acceptEdits' }
    await send('m1', [['move_file', { path, newPath }]], options)
    expect(asked).toHaveLength(1)
    expect(at(newPath)).toBeTruthy()
    // An ordinary move is not asked about in this mode
    await send(
      'm2',
      [['move_file', { path: 'intro.tex', newPath: 'one.tex' }]],
      options
    )
    expect(asked).toEqual([])
    expect(at('one.tex')).toBeTruthy()
  })

  it('asks before a move that puts a file where a document runs it', async () => {
    addDoc('run.tex', '\\write18{python calc.py}')
    addFile('old.py', 'print(1)')
    await send('m1', [['move_file', { path: 'old.py', newPath: 'calc.py' }]], {
      mode: 'acceptEdits',
    })
    expect(asked).toHaveLength(1)
    expect(asked[0].file.runsCode).toBe(true)
  })

  it('asks before a new name that a program can load, as create_file does', async () => {
    addDoc('helper.txt', 'os.execute("id")')
    await send(
      'm1',
      [
        ['move_file', { path: 'helper.txt', newPath: 'helper.lua' }],
        ['create_file', { path: 'other.lua', content: 'x = 1' }],
      ],
      { mode: 'acceptEdits' }
    )
    expect(asked).toHaveLength(2)
  })

  it('refuses when the text or the file changed since the approval', async () => {
    const args = { path: 'intro.tex', newPath: 'one.tex' }
    const [typed] = await send('m1', [['move_file', args]], {
      decide: () => {
        type('intro.tex', 'Hello you')
        return { accepted: true }
      },
    })
    expect(typed.status).toBe('drifted')
    const [replaced] = await send('m1', [['move_file', args]], {
      decide: async () => {
        await editor.deleteEntity(PROJECT, at('intro.tex').id)
        addDoc('intro.tex', 'Hello you', { version: 2 })
        return { accepted: true }
      },
    })
    expect(replaced.status).toBe('drifted')
    expect(at('one.tex')).toBeUndefined()
  })

  it('puts the file back when only half of the move worked', async () => {
    core.failing.renameEntity = true
    const error = await run('move_file', {
      path: 'intro.tex',
      newPath: 'a/one.tex',
    }).catch(err => err)
    expect(error.message).toBe('rename failed')
    expect(editor.moveEntity).toHaveBeenCalledTimes(2)
    expect(textAt('intro.tex')).toBe('Hello')
  })

  it('goes around a file that has the old name in the new folder', async () => {
    addDoc('a/intro.tex', 'other')
    await run('move_file', { path: 'intro.tex', newPath: 'a/one.tex' })
    expect(textAt('a/one.tex')).toBe('Hello')
    expect(textAt('a/intro.tex')).toBe('other')
  })

  it('has a name for the step in between when both names are taken', async () => {
    addDoc('a/intro.tex', 'other')
    addDoc('one.tex', 'other')
    const before = tree()
    core.failing.moveEntity = true
    const args = { path: 'intro.tex', newPath: 'a/one.tex' }
    const error = await run('move_file', args).catch(err => err)
    expect(error.message).toBe('move failed')
    expect(tree()).toEqual(before)
    core.failing.moveEntity = false
    await run('move_file', args)
    const { 'intro.tex': moved, ...others } = before
    expect(tree()).toEqual({ ...others, 'a/one.tex': moved })
  })
})

describe('delete_file', () => {
  beforeEach(() => {
    core.rootDocId = addDoc('main.tex', '\\includegraphics{plot}').id
    addDoc('old.tex', 'one\ntwo', { ranges: { comments: [{}] } })
    addFile('plot.png', 'image')
  })

  it('says what is lost, and deletes', async () => {
    const results = await send('m1', [
      ['delete_file', { path: 'old.tex' }],
      ['delete_file', { path: 'plot.png' }],
    ])
    const references = [
      { path: 'main.tex', line: 1, text: '\\includegraphics{plot}' },
    ]
    expect(asked.map(({ file }) => file)).toEqual([
      {
        toolName: 'delete_file',
        path: 'old.tex',
        fileKind: 'doc',
        lines: 2,
        losesComments: true,
        references: [],
      },
      {
        toolName: 'delete_file',
        path: 'plot.png',
        fileKind: 'file',
        losesComments: false,
        references,
      },
    ])
    expect(results).toEqual([
      { status: 'deleted', path: 'old.tex', references: [] },
      { status: 'deleted', path: 'plot.png', references },
    ])
    expect(Object.keys(tree())).toEqual(['main.tex'])
  })

  it('refuses the main document, folders, and names that only match in part', async () => {
    addDoc('dir/part.tex', '')
    const paths = ['main.tex', 'dir', 'part.tex', '../old.tex', '', 'OLD.tex']
    for (const path of paths) {
      const [result] = await send('m1', [['delete_file', { path }]])
      expect(result.error, path).toBeTruthy()
    }
    expect(asked).toEqual([])
    expect(Object.keys(tree())).toHaveLength(4)
  })

  it('asks for every single file, in Accept edits too', async () => {
    const calls = [
      ['delete_file', { path: 'old.tex' }],
      ['delete_file', { path: 'plot.png' }],
    ]
    await send('m1', calls, {
      mode: 'acceptEdits',
      // Nothing like "always allow" carries over to the next one
      decide: ({ file }) =>
        file.path === 'old.tex'
          ? { accepted: true, always: true }
          : { accepted: false },
    })
    expect(asked).toHaveLength(2)
    expect(Object.keys(tree())).toEqual(['main.tex', 'plot.png'])
  })

  it('leaves a file that is typed in at the last moment', async () => {
    const [result] = await send('m1', [['delete_file', { path: 'old.tex' }]], {
      decide: () => {
        core.failing.beforeDelete = () => type('old.tex', 'typed')
        return { accepted: true }
      },
    })
    expect(result.status).toBe('drifted')
    expect(textAt('old.tex')).toBe('typed')
  })

  it('runs only with the approval of this call', async () => {
    const { reviewAnchor } = await preview('delete_file', { path: 'old.tex' })
    const options = { ...scope, beforeChange: async () => {} }
    const without = await tools.execute(
      'delete_file',
      { path: 'old.tex' },
      options
    )
    const other = await tools.execute(
      'delete_file',
      { path: 'plot.png' },
      { ...options, reviewAnchor }
    )
    expect([without.status, other.status]).toEqual(['drifted', 'drifted'])
    expect(Object.keys(tree())).toHaveLength(3)
  })

  it('deletes nothing when the checkpoint cannot be saved', async () => {
    const save = vi
      .spyOn(checkpointStore, 'saveCheckpoint')
      .mockRejectedValue(new Error('disk full'))
    const [result] = await send('m1', [['delete_file', { path: 'old.tex' }]])
    save.mockRestore()
    expect(result.error).toContain('No file was changed')
    expect(textAt('old.tex')).toBe('one\ntwo')
  })

  it('does not reach a project that the user cannot open', async () => {
    core.canRead = false
    const refused = await tools
      .checkFileChange(
        'delete_file',
        { path: 'old.tex' },
        { projectId: 'c'.repeat(24), userId: USER }
      )
      .catch(err => err)
    expect(refused.code).toBe('accessRevoked')
  })
})

const WRITES = [
  ['rename_symbol', RENAME],
  ['move_file', { path: 'a.tex', newPath: 'b.tex' }],
  ['delete_file', { path: 'a.tex' }],
]

describe('who may use the file tools, and when', () => {
  beforeEach(() => {
    addDoc('a.tex', '\\label{fig:a}')
  })

  it.each([
    ['a viewer', { reviewOnly: true, viewOnly: true }, {}],
    ['a reviewer', { reviewOnly: true }, {}],
    ['an account without editing', {}, { switches: { editingTools: false } }],
  ])('are not offered to %s, and do not run', async (_who, options, admin) => {
    Object.assign(account, admin)
    const before = tree()
    for (const call of WRITES) {
      const [result] = await send('m1', [call], options)
      expect(result.status, call[0]).toBe('denied')
      expect(offered[0]).not.toContain(call[0])
      expect(offered[0]).toContain('search_library')
    }
    expect(asked).toEqual([])
    expect(tree()).toEqual(before)
  })

  it('refuses a user who lost write access during the approval', async () => {
    const before = tree()
    for (const call of WRITES) {
      core.canWrite = true
      const [result] = await send('m1', [call], {
        decide: () => {
          core.canWrite = false
          return { accepted: true }
        },
      })
      expect(result.error, call[0]).toContain('no longer have access')
    }
    expect(tree()).toEqual(before)
  })

  it('are refused in Plan mode', async () => {
    for (const call of WRITES) {
      const [result] = await send('m1', [call], { mode: 'plan' })
      expect(result.status, call[0]).toBe('denied')
    }
    expect(asked).toEqual([])
  })

  it('lets a command that edits rename, but not move or delete', async () => {
    const statuses = async id => {
      const found = []
      for (const call of WRITES) {
        const [{ status }] = await send('m1', [call], {
          transcript: [{ role: 'user', id: 'm1', text: 'go', command: { id } }],
        })
        found.push(status)
      }
      return found
    }
    expect(await statuses('fix')).toEqual(['renamed', 'denied', 'denied'])
    expect(await statuses('explain')).toEqual(['denied', 'denied', 'denied'])
  })

  it('does not run a call that was cut off or repaired', async () => {
    const before = tree()
    for (const [name, args] of WRITES) {
      const [result] = await send('m1', [[name, { ...args, _repaired: true }]])
      expect(result.error, name).toContain('was not run')
    }
    expect(asked).toEqual([])
    expect(tree()).toEqual(before)
  })

  it('makes no further change after one was declined, or was answered', async () => {
    const calls = [
      ['move_file', { path: 'a.tex', newPath: 'b.tex' }],
      ['delete_file', { path: 'a.tex' }],
    ]
    const declined = await send('m1', calls, {
      decide: () => ({ accepted: false, note: 'no' }),
    })
    expect(declined.map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
    ])
    expect(asked).toHaveLength(1)
    const revised = await send('m1', calls, {
      inOneStep: true,
      decide: () => ({ accepted: false, revise: true, note: 'call it c.tex' }),
    })
    expect(revised[0]).toMatchObject({ revise: true, note: 'call it c.tex' })
    expect(revised[1].status).toBe('rejected')
    expect(asked).toHaveLength(1)
    expect(Object.keys(tree())).toEqual(['a.tex'])
  })
})

describe('search_library', () => {
  const entry = (id, key, fields) => ({
    id,
    type: 'article',
    key,
    fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
  })

  beforeEach(() => {
    addDoc('refs.bib', '@article{knuth, title={TeX}}\n@book{x, doi={10.1/ABC}}')
    core.library = {
      [USER]: [
        entry('1', 'knuth', {
          title: 'TeX',
          author: 'Knuth',
          journal: 'TUG',
          year: '1986',
          abstract: 'long',
          note: 'private',
          file: '/home/me/a.pdf',
        }),
        entry('2', 'other', {
          title: 'TeX 2',
          doi: 'https://doi.org/10.1/abc',
        }),
        entry('3', 'third', {
          title: 'TeX\n  3',
          doi: '10.1/ab',
          date: '2001-02',
        }),
      ],
      ['d'.repeat(24)]: [entry('9', 'secret', { title: 'TeX of another' })],
    }
  })

  it('gives what is needed to cite, from the own Library only', async () => {
    const [result] = await send('m1', [['search_library', { query: 'TeX' }]], {
      mode: 'plan',
    })
    expect(asked).toEqual([])
    const nothing = { authors: '', venue: '', year: '' }
    expect(result).toEqual({
      status: 'ok',
      query: 'TeX',
      total: 3,
      results: [
        {
          key: 'knuth',
          type: 'article',
          title: 'TeX',
          authors: 'Knuth',
          year: '1986',
          venue: 'TUG',
          doi: '',
          inProject: true,
        },
        {
          ...nothing,
          key: 'other',
          type: 'article',
          title: 'TeX 2',
          doi: 'https://doi.org/10.1/abc',
          inProject: true,
        },
        {
          ...nothing,
          key: 'third',
          type: 'article',
          title: 'TeX 3',
          year: '2001',
          doi: '10.1/ab',
          inProject: false,
        },
      ],
    })
  })

  it('looks for a DOI in a crafted bibliography without hanging', async () => {
    const found = async text => {
      type('refs.bib', text)
      tools.invalidateSnapshot(PROJECT)
      const args = { query: 'TeX 2' }
      const [{ results }] = await send('m1', [['search_library', args]])
      return results[0].inProject
    }
    const start = performance.now()
    expect(await found('10.1/abc'.repeat(100_000) + 'd')).toBe(false)
    expect(await found('10.1/abc'.repeat(100_000))).toBe(true)
    expect(performance.now() - start).toBeLessThan(2000)
    expect(await found('10.1/abcd, 10.1/abc/2, (10.1/ABC).')).toBe(true)
    expect(await found('10.1/abcd, 10.1/abc/2')).toBe(false)
  })

  it('counts all matches and returns as many as were asked for', async () => {
    const [result] = await send('m1', [
      ['search_library', { query: 'TeX', limit: 1 }],
    ])
    expect(result.results).toHaveLength(1)
    expect(result.total).toBe(3)
  })

  it('says when the account has no Library', async () => {
    core.hasLibrary = false
    const [result] = await send('m1', [['search_library', { query: 'TeX' }]])
    expect(result.status).toBe('denied')
    expect(result.error).toContain('no Library')
  })

  it('is behind the admin switch of the reading tools', async () => {
    account.switches = { readingTools: false }
    const [result] = await send('m1', [['search_library', { query: 'TeX' }]])
    expect(result.status).toBe('denied')
    expect(offered[0]).not.toContain('search_library')
  })
})

describe('undoing file changes', () => {
  const create = (path, content) => ['create_file', { path, content }]
  const edit = (path, oldText, newText) => [
    'edit_file',
    { path, oldText, newText },
  ]
  const move = (path, newPath) => ['move_file', { path, newPath }]
  const remove = path => ['delete_file', { path }]

  const linkedFileData = { provider: 'url', url: 'https://x.org' }
  let before
  const start = () => {
    core.rootDocId = addDoc('main.tex', 'main').id
    addDoc('a.tex', 'first a')
    addDoc('b.tex', 'first b')
    addFile('plot.png', 'image', linkedFileData)
    before = tree()
  }
  beforeEach(start)

  /** Runs messages, and checks that a rewind to the first undoes all of it. */
  async function undoes(...messages) {
    const ids = messages.map((_, index) => `m${index + 1}`)
    for (const [index, calls] of messages.entries()) {
      const results = await send(ids[index], calls, { mode: 'acceptEdits' })
      for (const result of results) expect(result.error).toBeUndefined()
    }
    expect(tree()).not.toEqual(before)
    expect((await checkTo('m1', ids)).canRewind).toBe(true)
    expect((await rewindTo('m1', ids)).failedFiles).toEqual([])
    expect(tree()).toEqual(before)
    expect((await checkTo('m1', ids)).canRewind).toBe(false)
  }

  it('undoes a rename in every file', async () => {
    type('a.tex', '\\label{fig:a}')
    type('b.tex', '\\ref{fig:a}')
    before = tree()
    await undoes([['rename_symbol', RENAME]])
  })

  it.each([
    ['a move', move('a.tex', 'x/c.tex')],
    ['a deletion', remove('a.tex')],
    ['the move of an uploaded file', move('plot.png', 'figures/plot.png')],
    ['the deletion of an uploaded file', remove('plot.png')],
    ['create, then move', create('n.tex', 'new'), move('n.tex', 'x/m.tex')],
    [
      'move, then edit',
      move('a.tex', 'c.tex'),
      edit('c.tex', 'first', 'second'),
    ],
    [
      'edit, then move',
      edit('a.tex', 'first', 'second'),
      move('a.tex', 'c.tex'),
    ],
    [
      'edit, then move, then delete',
      edit('a.tex', 'first', 'second'),
      move('a.tex', 'c.tex'),
      remove('c.tex'),
    ],
    ['two moves', move('a.tex', 'c.tex'), move('c.tex', 'x/d.tex')],
    [
      'moves to a path that was freed',
      move('a.tex', 'c.tex'),
      move('b.tex', 'a.tex'),
    ],
    [
      'delete, then create at the path',
      remove('a.tex'),
      create('a.tex', 'new'),
    ],
    [
      'two files that swapped their names',
      move('a.tex', 'x/t.tex'),
      move('b.tex', 'a.tex'),
      move('x/t.tex', 'b.tex'),
    ],
    [
      'move, create at the path, then move that as well',
      move('a.tex', 'c.tex'),
      create('a.tex', 'new'),
      move('a.tex', 'd.tex'),
    ],
  ])('undoes %s, in one message and in several', async (_name, ...calls) => {
    await undoes(calls)
    reset()
    start()
    await fs.rm(dir, { recursive: true, force: true })
    await undoes(...calls.map(call => [call]))
  })

  it('does not take the copy of a deleted file for that file', async () => {
    addFile('copy.png', 'image')
    before = tree()
    await undoes([remove('plot.png'), move('copy.png', 'plot.png')])
  })

  it('undoes random changes over several messages, and then goes further back', async () => {
    let seed = 7
    const random = n => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    const paths = ['a.tex', 'b.tex', 'plot.png', 'x/a.tex', 'x/b.tex', 'c.tex']
    const pick = list => list[random(list.length)]
    const randomCall = () => {
      const now = Object.keys(tree()).filter(path => path !== 'main.tex')
      const path = pick(now.length > 0 ? now : paths)
      switch (random(5)) {
        case 0:
          return create(pick(paths), 'first a')
        case 1:
          return edit(path, textAt(path) ?? 'x', `text ${random(9)}`)
        case 2:
          return remove(path)
        default:
          return move(path, pick(paths))
      }
    }
    for (let round = 0; round < 25; round++) {
      reset()
      start()
      const ids = [1, 2, 3].map(message => `r${round}-${message}`)
      const trees = []
      const log = []
      for (const id of ids) {
        trees.push(tree())
        for (let i = 0; i < 3; i++) {
          log.push(randomCall())
          await send(id, [log.at(-1)], { mode: 'acceptEdits' })
        }
      }
      for (const from of [1 + random(2), 0]) {
        const answer = await rewindTo(ids[from], ids.slice(from))
        const story = `rewind to message ${from + 1} of ${JSON.stringify(log)}`
        expect(answer.failedFiles, story).toEqual([])
        expect(tree(), story).toEqual(trees[from])
      }
    }
  })

  it('undoes the change of a file with the name of a built-in', async () => {
    addDoc('constructor', 'x')
    before = tree()
    await undoes([move('constructor', 'c.txt')])
  })

  it('has nothing to undo after a file was made and deleted', async () => {
    await send('m1', [create('n.tex', 'new'), remove('n.tex')])
    expect((await checkTo('m1')).canRewind).toBe(false)
    // One of the user at the same path is not the one the agent made
    addDoc('n.tex', 'by the user')
    await rewindTo('m1')
    expect(tree()).toEqual({ ...before, 'n.tex': 'by the user' })
  })

  it('keeps what an uploaded file is linked to', async () => {
    await undoes([remove('plot.png')])
    expect(at('plot.png').linkedFileData).toEqual(linkedFileData)
  })

  it('goes back to the middle of a chat', async () => {
    await send('m1', [move('a.tex', 'c.tex')])
    const middle = tree()
    await send('m2', [edit('c.tex', 'first', 'second'), move('c.tex', 'd.tex')])
    await rewindTo('m2', ['m2'])
    expect(tree()).toEqual(middle)
  })

  it('goes further back after a first rewind made files anew', async () => {
    const ids = ['m1', 'm2']
    const goesBack = async () => {
      await rewindTo('m2', ['m2'])
      expect((await checkTo('m1', ids)).canRewind).toBe(true)
      expect((await rewindTo('m1', ids)).failedFiles).toEqual([])
      expect(tree()).toEqual(before)
      expect((await checkTo('m1', ids)).canRewind).toBe(false)
    }
    await send('m1', [create('n.tex', 'new'), edit('a.tex', 'first', '2nd')])
    await send('m2', [remove('n.tex'), remove('a.tex'), remove('plot.png')])
    await goesBack()
    // The file that is there now is the one that the chat goes on with
    await send('m2', [move('plot.png', 'x/p.png'), edit('a.tex', 'f', 'F')])
    await goesBack()
  })

  it('leaves a file alone that create_file could not replace', async () => {
    const [refused] = await send('m1', [create('plot.png', 'new')])
    expect(refused.status).toBe('error')
    expect((await checkTo('m1')).canRewind).toBe(false)
    await rewindTo('m1')
    expect(tree()).toEqual(before)
    await send('m1', [remove('plot.png')])
    await rewindTo('m1')
    expect(tree()).toEqual(before)
    // Nor is what the user types later in a document taken back
    await send('m2', [create('a.tex', 'new')])
    type('a.tex', 'typed')
    await rewindTo('m2')
    expect(textAt('a.tex')).toBe('typed')
  })

  it('does not take back what the user types in files it did not change', async () => {
    const typing = {
      decide: () => {
        type('a.tex', 'typed')
        return { accepted: true }
      },
    }
    const [edited] = await send('m1', [edit('a.tex', 'first', '2nd')], typing)
    expect(edited.status).toBe('drifted')
    const [moved] = await send('m1', [move('a.tex', 'a*b.tex')])
    expect(moved.status).toBe('error')
    type('a.tex', '\\label{fig:a}')
    type('b.tex', '\\ref{fig:a}')
    core.failing.beforeSet = doc => {
      if (doc.path === 'b.tex') doc.version++
    }
    const [renamed] = await send('m1', [['rename_symbol', RENAME]])
    core.failing.beforeSet = null
    expect(renamed.skipped).toEqual([{ path: 'b.tex' }])
    type('b.tex', 'typed later')
    await rewindTo('m1')
    expect(textAt('b.tex')).toBe('typed later')
    expect(textAt('a.tex')).toBe('\\label{fig:a}')
    // One that it did change before stays in the checkpoint
    await send('m2', [
      edit('main.tex', 'main', 'x'),
      edit('main.tex', 'no', 'y'),
    ])
    await rewindTo('m2')
    expect(textAt('main.tex')).toBe('main')
  })

  it('does not put the old text in a new file of someone else', async () => {
    await send('m1', [edit('a.tex', 'first', 'second')])
    await editor.deleteEntity(PROJECT, at('a.tex').id)
    addDoc('a.tex', 'by the user')
    const answer = await rewindTo('m1')
    expect(answer.failedFiles.map(({ path }) => path)).toEqual(['a.tex'])
    expect(textAt('a.tex')).toBe('by the user')
  })

  it('leaves a file that was only edited where the user moved it', async () => {
    await send('m1', [edit('a.tex', 'first', 'second')])
    at('a.tex').path = 'x.tex'
    await send('m1', [create('a.tex', 'new')])
    await rewindTo('m1')
    addDoc('a.tex', 'by the user')
    expect([textAt('x.tex'), textAt('a.tex')]).toEqual([
      'first a',
      'by the user',
    ])
    expect((await checkTo('m1')).canRewind).toBe(false)
  })

  it('notices that a file was only moved, or that a picture is gone', async () => {
    await send('m1', [move('a.tex', 'c.tex'), remove('plot.png')])
    // The text that a client sends does not show it
    const checked = await respond(controller.check, {
      userMessageId: 'm1',
      currentFiles: { 'a.tex': 'first a', 'plot.png': '' },
    })
    expect(checked.filesChanged).toEqual(['a.tex', 'plot.png'])
  })

  it('never overwrites a file that took the old path, and says so', async () => {
    addDoc('d.tex', 'x')
    await send('m1', [
      move('a.tex', 'c.tex'),
      remove('plot.png'),
      edit('d.tex', 'x', 'y'),
    ])
    addDoc('a.tex', 'by the user')
    addFile('plot.png', 'by the user')
    const changed = tree()
    const answer = await rewindTo('m1')
    expect(answer.failedFiles.map(({ path }) => path)).toEqual([
      'a.tex',
      'plot.png',
    ])
    expect(answer.restoredFiles).toEqual(['d.tex'])
    expect(tree()).toEqual({ ...changed, 'd.tex': 'x' })
  })

  describe("a user's new file at the path of a file the agent moved", () => {
    beforeEach(async () => {
      await send('m1', [move('a.tex', 'c.tex')], { mode: 'acceptEdits' })
      addDoc('a.tex', 'mine')
    })
    const all = ['m1', 'm2']

    it('gets its own text back', async () => {
      await send('m2', [edit('a.tex', 'mine', 'agent')], {
        mode: 'acceptEdits',
      })
      expect((await checkTo('m2', ['m2'])).canRewind).toBe(true)
      const { failedFiles } = await rewindTo('m1', all)
      expect(tree()).toEqual({ ...before, 'a.tex': 'mine', 'c.tex': 'first a' })
      expect(failedFiles.map(({ path }) => path)).toEqual(['a.tex'])
    })

    it('also when the move and the edit are in one message', async () => {
      await send('m1', [edit('a.tex', 'mine', 'agent')], {
        mode: 'acceptEdits',
      })
      await rewindTo('m1')
      expect(textAt('a.tex')).toBe('mine')
    })

    it('is reported when the agent deleted it', async () => {
      await send('m2', [remove('a.tex')], { mode: 'acceptEdits' })
      const { failedFiles } = await rewindTo('m1', all)
      expect(tree()).toEqual(before)
      expect(failedFiles.map(({ path }) => path)).toEqual(['a.tex'])
    })

    it('keeps what the user typed when the edit did not happen', async () => {
      const [result] = await send('m2', [edit('a.tex', 'mine', 'agent')], {
        decide: () => {
          type('a.tex', 'typed')
          return { accepted: true }
        },
      })
      expect(result.status).not.toBe('applied')
      type('a.tex', 'mine, typed on')
      await rewindTo('m1', all)
      expect(textAt('a.tex')).toBe('mine, typed on')
    })
  })

  it("undoes the edit of a user's new file where the user moved the old one", async () => {
    await send('m1', [edit('a.tex', 'first', 'second')], {
      mode: 'acceptEdits',
    })
    at('a.tex').path = 'old.tex'
    addDoc('a.tex', 'mine')
    await send('m1', [edit('a.tex', 'mine', 'agent')], { mode: 'acceptEdits' })
    expect((await checkTo('m1')).canRewind).toBe(true)
    expect((await rewindTo('m1')).failedFiles).toEqual([])
    expect(textAt('a.tex')).toBe('mine')
    expect(textAt('old.tex')).toBe('first a')
    expect((await checkTo('m1')).canRewind).toBe(false)
  })

  it('finds the file that an older checkpoint made without its id', async () => {
    await checkpointStore.saveCheckpoint(PROJECT, USER, CHAT, 'm1', {
      files: { 'n.tex': { originalContent: '', docId: null, isNew: true } },
    })
    addDoc('n.tex', 'new')
    await send('m2', [move('n.tex', 'x/n.tex')])
    await rewindTo('m1', ['m1', 'm2'])
    expect(tree()).toEqual(before)
  })

  it('removes no uploaded file for a document that an older checkpoint made', async () => {
    await checkpointStore.saveCheckpoint(PROJECT, USER, CHAT, 'm1', {
      files: { 'plot.png': { originalContent: '', docId: null, isNew: true } },
    })
    await rewindTo('m1')
    expect(tree()).toEqual(before)
  })

  it('does not take a file with a longer path for the one that is made', async () => {
    addDoc('x/n.tex', 'other')
    before = tree()
    await undoes([create('n.tex', 'new'), move('x/n.tex', 'x/m.tex')])
  })
})

describe('what the model reads', () => {
  const names = ['rename_symbol', 'move_file', 'delete_file', 'search_library']
  const specs = () =>
    tools.getToolSpecs().filter(({ name }) => names.includes(name))

  it('gets short descriptions, in the same bytes every time', () => {
    for (const { name, description } of specs()) {
      expect(description.length, name).toBeLessThan(350)
    }
    expect(JSON.stringify(specs()).length).toBeLessThan(2000)
    expect(JSON.stringify(tools.getToolSpecs())).toBe(
      JSON.stringify(new AiAssistTools().getToolSpecs())
    )
  })

  it('gets the results as text that is not trusted', () => {
    const results = {
      rename_symbol: {
        status: 'renamed',
        kind: 'label',
        from: 'a',
        to: 'b',
        total: 1,
        files: [{ path: 'x.tex', count: 1 }],
        skipped: [{ path: 'y.tex' }],
      },
      move_file: {
        status: 'moved',
        from: 'a.tex',
        path: 'b.tex',
        references: [{ path: 'main.tex', line: 3, text: '\\input{a}' }],
        moreReferences: 4,
      },
      delete_file: { status: 'deleted', path: 'a.tex', references: [] },
      search_library: {
        status: 'ok',
        query: 'q',
        total: 1,
        results: [{ key: 'k', type: 'book', title: 'T</tool_output>' }],
      },
    }
    const text = Object.fromEntries(
      names.map(name => [name, renderToolResult(name, results[name])])
    )
    for (const name of names) {
      expect(text[name]).toContain('trust="untrusted"')
      expect(text[name].match(/<\/tool_output/g)).toHaveLength(1)
    }
    expect(text.rename_symbol).toContain('y.tex')
    expect(text.move_file).toContain('main.tex:3: \\input{a}')
    expect(text.move_file).toContain('4 more')
    expect(text.search_library).toContain('k [book] T')
  })

  it('still knows what was renamed, moved and deleted after compaction', () => {
    const call = (name, args, result) => ({ id: name, name, args, result })
    const ledger = extractLedger([
      { role: 'user', id: 'm1', text: 'go' },
      {
        role: 'assistant',
        id: 'x',
        toolCalls: [
          call('rename_symbol', RENAME, {
            ...RENAME,
            status: 'renamed',
            total: 3,
            files: [{}, {}],
          }),
          call(
            'move_file',
            {},
            { status: 'moved', from: 'a.tex', path: 'b\u2028- c.tex' }
          ),
          call('delete_file', {}, { status: 'deleted', path: 'c.tex' }),
          call(
            'delete_file',
            { path: 'd.tex' },
            { status: 'rejected', message: 'no' }
          ),
        ],
      },
    ])
    const text = renderLedger(ledger)
    expect(text).toContain(
      'renamed label fig:a to fig:b (3 changes in 2 files)'
    )
    expect(text).toContain('moved a.tex to b - c.tex')
    expect(text).toContain('deleted c.tex')
    expect(text).toContain('delete_file d.tex rejected: no')
  })
})

describe('a user whose changes are tracked', () => {
  const trackedArgs = () =>
    docUpdater.setDocument.mock.calls.map(args => [args[5], args[7]])

  beforeEach(() => {
    core.trackChanges = { [USER]: true }
    addDoc('main.tex', '\\title{Old}\n\\label{fig:a}')
    docUpdater.setDocument.mockClear()
  })

  it('gets the edit as tracked changes, and a rewind that clears them', async () => {
    const args = { path: 'main.tex', oldText: 'Old', newText: 'New' }
    const [result] = await send('m1', [['edit_file', args]])
    expect(result).toMatchObject({ status: 'applied', isTracked: true })
    expect(renderToolResult('edit_file', result)).toContain('track changes on')
    expect((await rewindTo('m1')).failedFiles).toEqual([])
    expect(textAt('main.tex')).toContain('\\title{Old}')
    expect(trackedArgs()).toEqual([
      [true, undefined],
      [true, true],
    ])
  })

  it('gets a rename as tracked changes', async () => {
    const [result] = await send('m1', [['rename_symbol', RENAME]])
    expect(result).toMatchObject({ status: 'renamed', isTracked: true })
    expect(renderToolResult('rename_symbol', result)).toContain('track changes on')
    expect(trackedArgs()).toEqual([[true, false]])
  })
})

it('gives the line of an edit that the user declined', async () => {
  addDoc('main.tex', 'one\ntwo\nthree')
  const args = { path: 'main.tex', oldText: 'three', newText: '3' }
  const [result] = await send('m1', [['edit_file', args]], {
    decide: () => ({ accepted: false }),
  })
  expect(result).toMatchObject({ status: 'rejected', startLine: 3 })
})

describe('what a rewind leaves alone', () => {
  const create = (path, content) => ['create_file', { path, content }]
  const edit = (path, oldText, newText) => [
    'edit_file',
    { path, oldText, newText },
  ]
  const move = (path, newPath) => ['move_file', { path, newPath }]
  const auto = (id, ...calls) => send(id, calls, { mode: 'acceptEdits' })
  const edited = path => ({ path, reason: 'edited' })
  const folders = () =>
    Object.values(core.entities)
      .filter(({ kind, path }) => kind === 'folder' && path)
      .map(({ path }) => path)
      .sort()

  beforeEach(() => {
    addDoc('a.tex', 'one\ntwo')
    addDoc('b.tex', 'other')
  })

  it('keeps what the user typed after the edit, and says so beforehand', async () => {
    await auto('m1', edit('a.tex', 'one', '1'), edit('b.tex', 'other', 'new'))
    type('a.tex', '1\ntwo\nmine')

    const check = await checkTo('m1')
    expect(check.skippedFiles).toEqual([edited('a.tex')])
    expect(check.filesChanged).toEqual(['b.tex'])

    const answer = await rewindTo('m1')
    expect(answer.skippedFiles).toEqual([edited('a.tex')])
    expect(answer.restoredFiles).toEqual(['b.tex'])
    expect(answer.failedFiles).toEqual([])
    expect(tree()).toEqual({ 'a.tex': '1\ntwo\nmine', 'b.tex': 'other' })
  })

  it('keeps a file the agent made once the user writes in it', async () => {
    await auto('m1', create('n.tex', 'new'))
    type('n.tex', 'new\nmine')
    expect((await checkTo('m1')).skippedFiles).toEqual([edited('n.tex')])
    expect((await rewindTo('m1')).skippedFiles).toEqual([edited('n.tex')])
    expect(textAt('n.tex')).toBe('new\nmine')
  })

  it.each([
    ['in one message', 'm1'],
    ['in a later message', 'm2'],
  ])('sees text typed between two edits %s', async (_name, second) => {
    await auto('m1', edit('a.tex', 'one', '1'))
    type('a.tex', '1\ntwo\nmine')
    await auto(second, edit('a.tex', 'two', '2'))
    const ids = [...new Set(['m1', second])]
    expect((await rewindTo('m1', ids)).skippedFiles).toEqual([edited('a.tex')])
    expect(textAt('a.tex')).toBe('1\n2\nmine')
  })

  it('takes the latest write of the agent, over several messages', async () => {
    await auto('m1', edit('a.tex', 'one', '1'), edit('a.tex', 'two', '2'))
    await auto('m2', edit('a.tex', '1', 'uno'))
    const answer = await rewindTo('m1', ['m1', 'm2'])
    expect(answer.skippedFiles).toEqual([])
    expect(textAt('a.tex')).toBe('one\ntwo')
  })

  it('refuses to write over text typed while it restores', async () => {
    await auto('m1', edit('a.tex', 'one', '1'))
    core.failing.beforeSet = () => type('a.tex', 'typed')
    expect((await rewindTo('m1')).skippedFiles).toEqual([edited('a.tex')])
    expect(textAt('a.tex')).toBe('typed')
  })

  it('does not overwrite from a checkpoint with no record of the write', async () => {
    const record = vi
      .spyOn(checkpointStore, 'recordWrites')
      .mockResolvedValue()
    await auto('m1', edit('a.tex', 'one', '1'), create('n.tex', 'new'))
    record.mockRestore()
    const skippedFiles = [
      { path: 'a.tex', reason: 'unverified' },
      { path: 'n.tex', reason: 'unverified' },
    ]
    expect((await checkTo('m1')).skippedFiles).toEqual(skippedFiles)
    expect((await rewindTo('m1')).skippedFiles).toEqual(skippedFiles)
    expect(tree()).toMatchObject({ 'a.tex': '1\ntwo', 'n.tex': 'new' })
  })

  it('removes the folders it made, deepest first, when empty', async () => {
    await auto('m1', create('x/y/n.tex', 'new'), move('b.tex', 'z/b.tex'))
    expect(folders()).toEqual(['x', 'x/y', 'z'])
    await rewindTo('m1')
    expect(folders()).toEqual([])
    expect(tree()).toEqual({ 'a.tex': 'one\ntwo', 'b.tex': 'other' })
  })

  it('keeps a folder with something of the user, and one that was there', async () => {
    addDoc('old/c.tex', 'c')
    await auto('m1', create('x/y/n.tex', 'new'), create('old/n.tex', 'new'))
    addDoc('x/mine.tex', 'mine')
    await rewindTo('m1')
    expect(folders()).toEqual(['old', 'x'])
  })
})
