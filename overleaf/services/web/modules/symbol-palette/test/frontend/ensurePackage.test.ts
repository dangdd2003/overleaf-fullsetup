import { EditorView } from '@codemirror/view'
import { history } from '@codemirror/commands'
import { expect } from 'chai'
import sinon from 'sinon'
import { StringFileData, TextOperation } from 'overleaf-editor-core'
import {
  BackgroundDocClient,
  BackgroundDocSnapshot,
  createSocketBackgroundDocClient,
  ensurePackage,
  isCompilerSupported,
} from '../../frontend/js/editor/ensurePackage'
import { parsePreamble } from '../../frontend/js/editor/preamble'
import type { SymbolEntry } from '../../frontend/js/data/types'
import type { Socket } from '@/features/ide-react/connection/types/socket'

const VARNOTHING: SymbolEntry = {
  id: 'amssymb:varnothing',
  cmd: '\\varnothing',
  glyph: '∅',
  katex: true,
  category: 'Logic & Sets',
  pkg: 'amssymb',
  safeAutoImport: true,
  mode: 'math',
  name: 'Empty set',
  aliases: ['empty set'],
  tier: 1,
}

const MNSYMBOL_TRI: SymbolEntry = {
  id: 'MnSymbol:filledmedtriangleup',
  cmd: '\\filledmedtriangleup',
  glyph: '▲',
  katex: false,
  category: 'Text & Misc',
  pkg: 'MnSymbol',
  safeAutoImport: false,
  mode: 'math',
  name: 'Filled medium up triangle',
  aliases: ['triangle'],
  tier: 3,
}

const ALPHA: SymbolEntry = {
  id: 'latex:alpha',
  cmd: '\\alpha',
  glyph: 'α',
  katex: true,
  category: 'Greek',
  safeAutoImport: true,
  mode: 'math',
  name: 'Greek small letter alpha',
  aliases: ['alpha'],
  tier: 1,
}

const UNICODE_MUPCHI: SymbolEntry = {
  id: 'unicode-math:mupChi',
  cmd: '\\mupChi',
  glyph: 'Χ',
  katex: false,
  category: 'Greek',
  pkg: 'unicode-math',
  engine: 'unicode',
  safeAutoImport: false,
  mode: 'math',
  name: 'Mathematical upright capital Chi',
  aliases: ['chi'],
  tier: 3,
}

const WASY_SUN: SymbolEntry = {
  id: 'wasysym:astrosun',
  cmd: '\\astrosun',
  glyph: '☉',
  katex: false,
  category: 'Text & Misc',
  pkg: 'wasysym',
  engine: 'any',
  safeAutoImport: true,
  mode: 'math',
  name: 'Sun',
  aliases: ['sun'],
  tier: 3,
}

const OZ_DSUB: SymbolEntry = {
  id: 'oz:dsub',
  cmd: '\\dsub',
  glyph: '⩤',
  katex: false,
  category: 'Relations',
  pkg: 'oz',
  engine: 'any',
  safeAutoImport: false,
  mode: 'math',
  name: 'Domain subtraction',
  aliases: ['dsub'],
  tier: 3,
}

describe('ensurePackage preamble resolution and safe-import guard', function () {
  let view: EditorView | null = null

  afterEach(function () {
    view?.destroy()
    view = null
  })

  it('ignores commented-out \\begin{document} and \\usepackage lines', function () {
    const doc = [
      '\\documentclass{article}',
      '% \\usepackage{amssymb}',
      '% \\begin{document}',
      '\\begin{document}',
      'Hello',
      '\\end{document}',
    ].join('\n')

    expect(parsePreamble(doc).packages.has('amssymb')).to.equal(false)
    const insertPos = parsePreamble(doc).begin
    expect(doc.slice(insertPos!)).to.match(/^\\begin\{document\}/)
  })

  it('recognizes comma-separated and implied packages (mathtools -> amsmath)', function () {
    const doc =
      '\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{mathtools, amssymb}\n\\begin{document}\n\\end{document}'
    expect(parsePreamble(doc).packages.has('amssymb')).to.equal(true)
    expect(parsePreamble(doc).packages.has('amsmath')).to.equal(true)
    expect(parsePreamble(doc).packages.has('amsfonts')).to.equal(true)
    expect(parsePreamble(doc).packages.has('stmaryrd')).to.equal(false)
  })

  it('Priority 1: injects into active buffer right above \\begin{document} and supports undo', async function () {
    const initial =
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n$\\varnothing$\n\\end{document}'
    view = new EditorView({
      doc: initial,
      extensions: [history()],
    })

    const res = await ensurePackage(VARNOTHING, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })

    expect(res.status).to.equal('injected')
    if (res.status === 'injected') {
      expect(res.target).to.equal('active')
      expect(res.pkg).to.equal('amssymb')
      expect(view.state.doc.toString()).to.equal(
        '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\begin{document}\n$\\varnothing$\n\\end{document}'
      )
      await res.undo()
      expect(view.state.doc.toString()).to.equal(initial)
    }
  })

  it('Priority 2: edits project.rootDocId in background via ShareJS client when editing a subfile', async function () {
    let rootDocText =
      '\\documentclass{article}\n\\begin{document}\n\\input{chapters/ch1}\n\\end{document}'
    const rootSnap: BackgroundDocSnapshot = {
      text: rootDocText,
      version: 7,
      type: 'sharejs-text-ot',
      docLength: rootDocText.length,
    }

    const backgroundClient: BackgroundDocClient = {
      joinAndRead: sinon.spy(async () => ({
        ...rootSnap,
        text: rootDocText,
        docLength: rootDocText.length,
      })),
      insertText: sinon.spy(async (_docId, pos, text) => {
        rootSnap.version++
        rootDocText = rootDocText.slice(0, pos) + text + rootDocText.slice(pos)
      }),
      deleteText: sinon.spy(async (_docId, pos, text) => {
        rootDocText =
          rootDocText.slice(0, pos) + rootDocText.slice(pos + text.length)
      }),
    }

    view = new EditorView({
      doc: '% chapter 1 subfile\n$\\varnothing$',
      extensions: [history()],
    })

    const res = await ensurePackage(VARNOTHING, {
      view,
      currentDocumentId: 'subfile-2',
      currentDocName: 'chapters/ch1.tex',
      rootDocId: 'root-1',
      rootDocName: 'main.tex',
      canWrite: true,
      backgroundClient,
    })

    expect(res.status).to.equal('injected')
    expect(backgroundClient.joinAndRead).to.have.been.calledWith('root-1')
    expect(backgroundClient.insertText).to.have.been.calledOnce
    expect(rootDocText).to.equal(
      '\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}\n\\input{chapters/ch1}\n\\end{document}'
    )

    if (res.status === 'injected') {
      expect(res.target).to.equal('root')
      await res.undo()
      expect(rootDocText).to.equal(
        '\\documentclass{article}\n\\begin{document}\n\\input{chapters/ch1}\n\\end{document}'
      )
    }
  })

  it('Priority 3: returns fallback-reminder when neither active nor root file has \\begin{document}', async function () {
    const backgroundClient: BackgroundDocClient = {
      joinAndRead: sinon.spy(async () => ({
        text: '% no begin document',
        version: 1,
        type: 'sharejs-text-ot' as const,
        docLength: 19,
      })),
      insertText: sinon.spy(async () => {}),
      deleteText: sinon.spy(async () => {}),
    }
    view = new EditorView({ doc: 'plain fragment' })

    const res = await ensurePackage(VARNOTHING, {
      view,
      currentDocumentId: 'sub-1',
      currentDocName: 'sub.tex',
      rootDocId: 'root-1',
      rootDocName: 'main.tex',
      canWrite: true,
      backgroundClient,
    })

    expect(res).to.deep.equal({ status: 'fallback-reminder', pkg: 'amssymb' })
  })

  it('blocks silent auto-injection for font-overriding packages until forced', async function () {
    const initial =
      '\\documentclass{article}\n\\begin{document}\n$\\filledmedtriangleup$\n\\end{document}'
    view = new EditorView({ doc: initial, extensions: [history()] })

    const guarded = await ensurePackage(MNSYMBOL_TRI, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(guarded).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'MnSymbol',
      cmd: '\\filledmedtriangleup',
    })
    expect(view.state.doc.toString()).to.equal(initial)

    const forced = await ensurePackage(
      MNSYMBOL_TRI,
      {
        view,
        currentDocumentId: 'doc-1',
        currentDocName: 'main.tex',
        rootDocId: 'doc-1',
        rootDocName: 'main.tex',
        canWrite: true,
      },
      { force: true }
    )
    expect(forced.status).to.equal('injected')
    expect(view.state.doc.toString()).to.include('\\usepackage{MnSymbol}')
  })

  it('reports compiler restriction for unicode-math only when active compiler does not support it', async function () {
    expect(isCompilerSupported(VARNOTHING, 'pdflatex')).to.equal(true)
    expect(isCompilerSupported(UNICODE_MUPCHI, 'pdflatex')).to.equal(false)
    expect(isCompilerSupported(UNICODE_MUPCHI, 'latex')).to.equal(false)
    expect(isCompilerSupported(UNICODE_MUPCHI, undefined)).to.equal(false)
    expect(isCompilerSupported(UNICODE_MUPCHI, 'xelatex')).to.equal(true)
    expect(isCompilerSupported(UNICODE_MUPCHI, 'lualatex')).to.equal(true)

    const initial =
      '\\documentclass{article}\n\\begin{document}\n$\\mupChi$\n\\end{document}'
    view = new EditorView({ doc: initial, extensions: [history()] })

    const underPdflatex = await ensurePackage(UNICODE_MUPCHI, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
      compiler: 'pdflatex',
    })
    expect(underPdflatex).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'unicode-math',
      cmd: '\\mupChi',
      onlyCompilers: 'XeLaTeX, LuaLaTeX',
    })

    const underXelatex = await ensurePackage(UNICODE_MUPCHI, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
      compiler: 'xelatex',
    })
    expect(underXelatex).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'unicode-math',
      cmd: '\\mupChi',
    })
  })

  it('injects [nointegrals]{wasysym} when amsmath or mathtools is present and bare wasysym otherwise', async function () {
    const withAmsmath =
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n$\\astrosun$\n\\end{document}'
    view = new EditorView({ doc: withAmsmath, extensions: [history()] })

    const resWithAmsmath = await ensurePackage(WASY_SUN, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(resWithAmsmath.status).to.equal('injected')
    expect(view.state.doc.toString()).to.equal(
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage[nointegrals]{wasysym}\n\\begin{document}\n$\\astrosun$\n\\end{document}'
    )

    view.destroy()
    const withMathtools =
      '\\documentclass{article}\n\\usepackage{mathtools}\n\\begin{document}\n$\\astrosun$\n\\end{document}'
    view = new EditorView({ doc: withMathtools, extensions: [history()] })

    const resWithMathtools = await ensurePackage(WASY_SUN, {
      view,
      currentDocumentId: 'doc-1b',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1b',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(resWithMathtools.status).to.equal('injected')
    expect(view.state.doc.toString()).to.include('\\usepackage[nointegrals]{wasysym}')

    view.destroy()
    const withoutAmsmath =
      '\\documentclass{article}\n\\begin{document}\n$\\astrosun$\n\\end{document}'
    view = new EditorView({ doc: withoutAmsmath, extensions: [history()] })

    const resWithMeta = await ensurePackage(WASY_SUN, {
      view,
      currentDocumentId: 'doc-1c',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1c',
      rootDocName: 'main.tex',
      canWrite: true,
      metadataPackages: new Set(['amsmath']),
    })
    expect(resWithMeta.status).to.equal('injected')
    expect(view.state.doc.toString()).to.include('\\usepackage[nointegrals]{wasysym}')

    view.destroy()
    view = new EditorView({ doc: withoutAmsmath, extensions: [history()] })

    const resWithoutAmsmath = await ensurePackage(WASY_SUN, {
      view,
      currentDocumentId: 'doc-2',
      currentDocName: 'plain.tex',
      rootDocId: 'doc-2',
      rootDocName: 'plain.tex',
      canWrite: true,
    })
    expect(resWithoutAmsmath.status).to.equal('injected')
    expect(view.state.doc.toString()).to.equal(
      '\\documentclass{article}\n\\usepackage{wasysym}\n\\begin{document}\n$\\astrosun$\n\\end{document}'
    )
  })

  it('reports conflictPkg: amssymb on font-overriding packages only when amssymb is present', async function () {
    const withAmsymb =
      '\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}\n\\end{document}'
    view = new EditorView({ doc: withAmsymb, extensions: [history()] })

    for (const pkg of ['stix', 'MnSymbol', 'fdsymbol', 'txfonts', 'mathabx', 'fourier', 'isomath']) {
      const entry: SymbolEntry = {
        id: `${pkg}:test`,
        cmd: '\\testSym',
        glyph: '▲',
        katex: false,
        category: 'Text & Misc',
        pkg,
        safeAutoImport: false,
        mode: 'math',
        name: 'Test symbol',
        aliases: ['test'],
        tier: 3,
      }
      const res = await ensurePackage(entry, {
        view,
        currentDocumentId: 'doc-1',
        currentDocName: 'main.tex',
        rootDocId: 'doc-1',
        rootDocName: 'main.tex',
        canWrite: true,
      })
      expect(res).to.deep.equal({
        status: 'needs-confirmation',
        pkg,
        cmd: '\\testSym',
        conflictPkg: 'amssymb',
      })
    }

    view.destroy()
    const withoutAmsymb =
      '\\documentclass{article}\n\\begin{document}\n\\end{document}'
    view = new EditorView({ doc: withoutAmsymb, extensions: [history()] })

    const resMetaConflict = await ensurePackage(MNSYMBOL_TRI, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
      metadataPackages: new Set(['amssymb']),
    })
    expect(resMetaConflict).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'MnSymbol',
      cmd: '\\filledmedtriangleup',
      conflictPkg: 'amssymb',
    })

    const resNoConflict = await ensurePackage(MNSYMBOL_TRI, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(resNoConflict).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'MnSymbol',
      cmd: '\\filledmedtriangleup',
    })
  })

  it('requires confirmation before injecting oz', async function () {
    const initial =
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n$\\dsub$\n\\end{document}'
    view = new EditorView({ doc: initial, extensions: [history()] })

    const guarded = await ensurePackage(OZ_DSUB, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(guarded).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'oz',
      cmd: '\\dsub',
    })
    expect(view.state.doc.toString()).to.equal(initial)
  })

  it('requires confirmation for mathbbol and reports conflictPkg: amssymb when amssymb is present', async function () {
    const mathbbolLparen: SymbolEntry = {
      id: 'mathbbol:Lparen',
      cmd: '\\Lparen',
      glyph: '⦅',
      katex: false,
      category: 'Delimiters & Accents',
      pkg: 'mathbbol',
      engine: 'any',
      safeAutoImport: false,
      mode: 'math',
      name: 'LEFT WHITE PARENTHESIS',
      aliases: ['lparen'],
      tier: 3,
    }
    const initial =
      '\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}\n$\\Lparen$\n\\end{document}'
    view = new EditorView({ doc: initial, extensions: [history()] })

    const guarded = await ensurePackage(mathbbolLparen, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(guarded).to.deep.equal({
      status: 'needs-confirmation',
      pkg: 'mathbbol',
      cmd: '\\Lparen',
      conflictPkg: 'amssymb',
    })
    expect(view.state.doc.toString()).to.equal(initial)
  })

  it('injects [version=4]{mhchem} instead of bare mhchem', async function () {
    const mhchemCe: SymbolEntry = {
      id: 'mhchem:ce',
      cmd: '\\ce',
      glyph: '→',
      katex: true,
      category: 'Arrows',
      pkg: 'mhchem',
      engine: 'any',
      safeAutoImport: true,
      mode: 'math',
      name: 'Chemical formula',
      aliases: ['ce'],
      tier: 2,
    }
    const initial =
      '\\documentclass{article}\n\\begin{document}\n$\\ce{H2O}$\n\\end{document}'
    view = new EditorView({ doc: initial, extensions: [history()] })

    const res = await ensurePackage(mhchemCe, {
      view,
      currentDocumentId: 'doc-1',
      currentDocName: 'main.tex',
      rootDocId: 'doc-1',
      rootDocName: 'main.tex',
      canWrite: true,
    })
    expect(res.status).to.equal('injected')
    expect(view.state.doc.toString()).to.equal(
      '\\documentclass{article}\n\\usepackage[version=4]{mhchem}\n\\begin{document}\n$\\ce{H2O}$\n\\end{document}'
    )
  })

  it('returns not-needed for built-in commands with no pkg', async function () {
    const res = await ensurePackage(ALPHA, {
      view: null,
      currentDocumentId: null,
      currentDocName: null,
      rootDocId: null,
      rootDocName: null,
      canWrite: true,
    })
    expect(res).to.deep.equal({ status: 'not-needed' })
  })

  it('preserves inline preamble and undoes only the inserted package after edits', async function () {
    const initial = '\\documentclass{article}\\begin{document}body'
    view = new EditorView({ doc: initial, extensions: [history()] })
    const result = await ensurePackage(VARNOTHING, {
      view, currentDocumentId: 'main', currentDocName: 'main.tex',
      rootDocId: 'main', rootDocName: 'main.tex', canWrite: true,
    })
    expect(result.status).to.equal('injected')
    if (result.status !== 'injected') return
    expect(view.state.doc.toString()).to.equal(
      '\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}body'
    )
    view.dispatch({ changes: { from: 0, insert: '% edit\n' } })
    await result.undo()
    expect(view.state.doc.toString()).to.equal('% edit\n' + initial)
    expect(() => result.undo()).to.throw()
  })

  it('refuses background undo after a collaborator replaces the line with identical text', async function () {
    let text = '\\begin{document}'
    let version = 1
    const client: BackgroundDocClient = {
      joinAndRead: async () => ({ text, version, type: 'sharejs-text-ot', docLength: text.length }),
      insertText: async (_id, pos, inserted) => { text = text.slice(0, pos) + inserted + text.slice(pos) },
      deleteText: sinon.spy(async () => {}),
    }
    const result = await ensurePackage(VARNOTHING, {
      view: null, currentDocumentId: 'sub', currentDocName: 'sub.tex',
      rootDocId: 'main', rootDocName: 'main.tex', canWrite: true, backgroundClient: client,
    })
    if (result.status !== 'injected') throw new Error('Expected injection')
    version += 3 // Our insert and a collaborator's removal and replacement.
    let failed = false
    try { await result.undo() } catch { failed = true }
    expect(failed).to.equal(true)
    expect(client.deleteText).not.to.have.been.called
  })

  it('refuses targeted undo if the inserted package was edited', async function () {
    view = new EditorView({ doc: '\\begin{document}', extensions: [history()] })
    const result = await ensurePackage(VARNOTHING, {
      view, currentDocumentId: 'main', currentDocName: 'main.tex',
      rootDocId: 'main', rootDocName: 'main.tex', canWrite: true,
    })
    if (result.status !== 'injected') throw new Error('Expected injection')
    view.dispatch({ changes: { from: 1, to: 2, insert: 'X' } })
    const edited = view.state.doc.toString()
    expect(() => result.undo()).to.throw()
    expect(view.state.doc.toString()).to.equal(edited)
  })

  it('handles whitespace, comments and escaped percent signs without shifting offsets', function () {
    const doc = String.raw`\usepackage [options] {first}
\RequirePackage
  {second}
\\% \begin{document}
\% \usepackage {third}
\begin{document}
\usepackage{ignored}`
    const { begin, packages } = parsePreamble(doc)
    expect(begin).to.equal(doc.lastIndexOf('\\begin'))
    expect([...packages]).to.deep.equal(['first', 'second', 'third'])
  })

  function socketEvents() {
    const handlers = new Map<string, (...args: any[]) => void>()
    return {
      on: (event: string, handler: (...args: any[]) => void) => handlers.set(event, handler),
      removeListener: (event: string) => handlers.delete(event),
      handlers,
    }
  }

  for (const event of ['disconnect', 'otUpdateError']) {
    it(`rejects a queued background write on ${event}`, async function () {
      const events = socketEvents()
      const client = createSocketBackgroundDocClient({
        ...events,
        emit: (_event: string, ...args: any[]) => args.at(-1)(null),
      } as unknown as Socket)
      const pending = client.insertText('root', 0, 'x', {
        text: '', version: 1, docLength: 0, type: 'sharejs-text-ot',
      })
      events.handlers.get(event)!('failed', { doc_id: 'root' })
      const error = await pending.catch(err => err)
      expect(error).to.be.instanceOf(Error)
      expect(events.handlers.size).to.equal(0)
    })
  }

  it('maps history OT insertion and deletion across tracked deletions', async function () {
    const raw = {
      content: 'abXXcdYYef',
      trackedChanges: [2, 6].map(pos => ({
        range: { pos, length: 2 },
        tracking: { type: 'delete' as const, ts: '2024-01-01T00:00:00.000Z', userId: 'u' },
      })),
    }
    const ops: any[] = []
    const events = socketEvents()
    const socket = {
      ...events,
      emit(event: string, ...args: any[]) {
        const callback = args[args.length - 1]
        if (event === 'joinDoc') callback(null, raw, 3, [], {}, 'history-ot')
        else {
          ops.push(args[1].op[0])
          callback(null)
          events.handlers.get('otUpdateApplied')!({ doc: args[0], v: args[1].v })
        }
      },
    } as unknown as Socket
    const client = createSocketBackgroundDocClient(socket)
    const snapshot = await client.joinAndRead('root')
    expect(snapshot.text).to.equal('abcdef')
    await client.insertText('root', 3, 'Z', snapshot)
    await client.deleteText('root', 1, 'bcde', snapshot)
    const inserted = StringFileData.fromRaw(raw)
    TextOperation.fromJSON(ops[0]).apply(inserted)
    expect(inserted.getContent()).to.equal('abXXcZdYYef')
    const deleted = StringFileData.fromRaw(raw)
    TextOperation.fromJSON(ops[1]).apply(deleted)
    expect(deleted.getContent()).to.equal('aXXYYf')
  })

  it('createSocketBackgroundDocClient emits joinDoc and strict ShareJS applyOtUpdate ops', async function () {
    const emitted: Array<{ event: string; args: unknown[] }> = []
    const events = socketEvents()
    const mockSocket = {
      ...events,
      emit(event: string, ...args: unknown[]) {
        emitted.push({ event, args })
        const cb = args[args.length - 1] as (...cbArgs: unknown[]) => void
        if (event === 'joinDoc') {
          cb(
            null,
            ['\\documentclass{article}', '\\begin{document}'],
            12,
            [],
            {},
            'sharejs-text-ot'
          )
        } else if (event === 'applyOtUpdate') {
          cb(null)
        }
      },
    } as unknown as Socket

    const client = createSocketBackgroundDocClient(mockSocket)
    const snap = await client.joinAndRead('root-123')
    expect(snap.text).to.equal('\\documentclass{article}\n\\begin{document}')
    expect(snap.version).to.equal(12)

    const pending = client.insertText('root-123', 24, '\\usepackage{amssymb}\n', snap)
    const applied = events.handlers.get('otUpdateApplied')!
    applied({ doc: 'other', v: 12 })
    applied({ doc: 'root-123', v: 12, op: [] })
    expect(events.handlers.has('otUpdateApplied')).to.equal(true)
    applied({ doc: 'root-123', v: 13 })
    await pending
    expect(events.handlers.size).to.equal(0)
    const applyCall = emitted.find(e => e.event === 'applyOtUpdate')
    expect(applyCall?.args[0]).to.equal('root-123')
    expect(applyCall?.args[1]).to.deep.equal({
      doc: 'root-123',
      op: [{ p: 24, i: '\\usepackage{amssymb}\n' }],
      v: 12,
    })
  })
})
