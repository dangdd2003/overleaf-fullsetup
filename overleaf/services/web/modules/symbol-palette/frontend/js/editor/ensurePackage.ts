import { parsePreamble } from './preamble'
import { EditorView } from '@codemirror/view'
import { StateEffect, StateField } from '@codemirror/state'
import { StringFileData, TextOperation } from 'overleaf-editor-core'
import type { StringFileRawData } from 'overleaf-editor-core/lib/types'
import { decodeUtf8 } from '@/utils/decode-utf8'
import type { Socket } from '@/features/ide-react/connection/types/socket'
import type { SymbolEntry } from '../data/types'
import fontWarningPackages from '../data/font-warning-packages.json'

type UndoRange = { from: number; to: number }
const addUndoRange = StateEffect.define<{ id: symbol; range: UndoRange }>()
const removeUndoRange = StateEffect.define<symbol>()
const undoRanges = StateField.define<Map<symbol, UndoRange>>({
  create: () => new Map(),
  update(ranges, transaction) {
    if (
      (!transaction.docChanged || !ranges.size) &&
      !transaction.effects.some(e => e.is(addUndoRange) || e.is(removeUndoRange))
    ) return ranges
    const next = new Map<symbol, UndoRange>()
    for (const [id, range] of ranges) {
      let touched = false
      transaction.changes.iterChanges((from, to) => {
        if (from < range.to && to > range.from ||
            from === to && from > range.from && from < range.to) touched = true
      })
      if (!touched) {
        next.set(id, {
          from: transaction.changes.mapPos(range.from, 1),
          to: transaction.changes.mapPos(range.to, -1),
        })
      }
    }
    for (const effect of transaction.effects) {
      if (effect.is(addUndoRange)) next.set(effect.value.id, effect.value.range)
      if (effect.is(removeUndoRange)) next.delete(effect.value)
    }
    return next
  },
})

export const UNSAFE_FONT_PACKAGES: ReadonlySet<string> = new Set(
  fontWarningPackages
)

export const AMSYMB_CONFLICTING_PACKAGES: ReadonlySet<string> = new Set([
  'stix',
  'stix2',
  'fdsymbol',
  'txfonts',
  'pxfonts',
  'MnSymbol',
  'mathabx',
  'fourier',
  'isomath',
  'arevmath',
  'boisik',
  'kpfonts',
  'oz',
  'mathbbol',
])

/**
 * Returns whether the given symbol's TeX package/engine works under the active
 * Overleaf project compiler (`pdflatex`, `latex`, `xelatex`, `lualatex`,
 * `phitex`, which changes to XeLaTeX when the document loads unicode-math).
 * Defaults to `pdflatex` when compiler is unset.
 */
export function isCompilerSupported(
  entry: Pick<SymbolEntry, 'engine' | 'pkg'>,
  compiler?: string | null
): boolean {
  const isUnicodeOnly =
    entry.engine === 'unicode' || entry.pkg === 'unicode-math'
  if (!isUnicodeOnly) return true
  return ['xelatex', 'lualatex', 'phitex'].includes(compiler ?? '')
}

export type DocumentOtType = 'sharejs-text-ot' | 'history-ot'

export interface BackgroundDocSnapshot {
  text: string
  version: number
  type: DocumentOtType
  docLength: number
  trackedDeletes?: { start: number; end: number }[]
}

export interface BackgroundDocClient {
  joinAndRead(docId: string): Promise<BackgroundDocSnapshot>
  insertText(
    docId: string,
    pos: number,
    text: string,
    snapshot: BackgroundDocSnapshot
  ): Promise<void>
  deleteText(
    docId: string,
    pos: number,
    text: string,
    snapshot: BackgroundDocSnapshot
  ): Promise<void>
}

export interface EnsurePackageContext {
  view: EditorView | null
  currentDocumentId: string | null
  currentDocName: string | null
  rootDocId: string | null
  rootDocName: string | null
  canWrite: boolean
  compiler?: string | null
  metadataPackages?: ReadonlySet<string>
  backgroundClient?: BackgroundDocClient | null
}

export type EnsurePackageResult =
  | { status: 'not-needed' }
  | {
      status: 'already-present'
      pkg: string
      target: 'active' | 'root' | 'metadata'
    }
  | {
      status: 'needs-confirmation'
      pkg: string
      cmd: string
      onlyCompilers?: string
      conflictPkg?: string
    }
  | {
      status: 'injected'
      pkg: string
      target: 'active' | 'root'
      docName: string
      undo: () => Promise<void> | void
    }
  | { status: 'fallback-reminder'; pkg: string }

function buildHistoryOp(
  pos: number,
  text: string,
  snapshot: BackgroundDocSnapshot,
  remove: boolean
): unknown[] {
  const op = new TextOperation()
  let raw = 0
  const deletions = snapshot.trackedDeletes ?? []
  let index = 0

  const consume = (length: number, deleting: boolean) => {
    while (length > 0) {
      const next = deletions[index]
      if (next && raw === next.start) {
        op.retain(next.end - next.start)
        raw = next.end
        index++
        continue
      }
      const count = Math.min(length, next ? next.start - raw : length)
      if (deleting) op.remove(count)
      else op.retain(count)
      raw += count
      length -= count
    }
  }

  consume(pos, false)
  if (remove) consume(text.length, true)
  else op.insert(text)
  if (snapshot.docLength > raw) op.retain(snapshot.docLength - raw)
  return [op.toJSON()]
}

// Sender acknowledgements contain only doc and version, not an operation ID.
// Never let two background writes compete for the same acknowledgement.
const pendingWrites = new WeakMap<Socket, Set<string>>()

async function applyBackgroundUpdate(
  socket: Socket,
  docId: string,
  version: number,
  op: unknown[]
): Promise<void> {
  const pending = pendingWrites.get(socket) ?? new Set<string>()
  if (pending.has(docId)) throw new Error('Document update already pending')
  pending.add(docId)
  pendingWrites.set(socket, pending)
  try {
    await new Promise<void>((resolve, reject) => {
      function finish(error?: Error) {
        clearTimeout(timer)
        socket.removeListener('otUpdateApplied', applied)
        socket.removeListener('otUpdateError', failed)
        socket.removeListener('disconnect', disconnected)
        if (error) reject(error)
        else resolve()
      }
      function applied(update: { doc: string; v: number; op?: unknown }) {
        // Collaborator broadcasts carry an op. Only the sender gets a bare ack.
        if (update.doc === docId && update.op == null && update.v >= version) {
          finish()
        }
      }
      function failed(error: unknown, message: { doc_id: string }) {
        if (message?.doc_id === docId) finish(new Error(String(error)))
      }
      function disconnected() {
        finish(new Error('Disconnected during document update'))
      }
      const timer = setTimeout(() => finish(new Error('Document update timed out')), 15000)
      socket.on('otUpdateApplied', applied)
      socket.on('otUpdateError', failed)
      socket.on('disconnect', disconnected)
      // The RPC callback confirms queueing only. Wait for otUpdateApplied.
      socket.emit('applyOtUpdate', docId, { doc: docId, op, v: version }, error => {
        if (error) finish(error)
      })
    })
  } finally {
    pending.delete(docId)
  }
}

/**
 * Creates a ShareJS socket-backed client for reading and editing non-open docs
 * (e.g. `project.rootDocId`) using Overleaf's `joinDoc` + `applyOtUpdate` protocol.
 */
export function createSocketBackgroundDocClient(
  socket: Socket
): BackgroundDocClient {
  return {
    joinAndRead(docId: string): Promise<BackgroundDocSnapshot> {
      return new Promise<BackgroundDocSnapshot>((resolve, reject) => {
        function disconnected() {
          cleanup()
          reject(new Error('Disconnected during document read'))
        }
        const timer = setTimeout(() => {
          cleanup()
          reject(new Error('Document read timed out'))
        }, 15000)
        socket.on('disconnect', disconnected)
        function cleanup() {
          clearTimeout(timer)
          socket.removeListener('disconnect', disconnected)
        }
        socket.emit(
          'joinDoc',
          docId,
          { encodeRanges: true, supportsHistoryOT: true },
          (
            error: Error | null,
            docLines: unknown,
            version: number,
            _updates: unknown,
            _ranges: unknown,
            type: DocumentOtType = 'sharejs-text-ot'
          ) => {
            cleanup()
            if (error) {
              reject(error)
              return
            }
            if (type === 'history-ot') {
              const fileData = StringFileData.fromRaw(
                docLines as StringFileRawData
              )
              resolve({
                text: fileData.getContent({ filterTrackedDeletes: true }),
                version,
                type: 'history-ot',
                docLength: fileData.getStringLength(),
                trackedDeletes: fileData.trackedChanges.asSorted()
                  .filter(change => change.tracking.type === 'delete')
                  .map(change => ({ start: change.range.start, end: change.range.end })),
              })
              return
            }
            const lines = Array.isArray(docLines) ? (docLines as string[]) : []
            const text = lines.map(line => decodeUtf8(line)).join('\n')
            resolve({
              text,
              version,
              type: 'sharejs-text-ot',
              docLength: text.length,
            })
          }
        )
      })
    },

    insertText(
      docId: string,
      pos: number,
      text: string,
      snapshot: BackgroundDocSnapshot
    ): Promise<void> {
      const op =
        snapshot.type === 'history-ot'
          ? buildHistoryOp(pos, text, snapshot, false)
          : [{ p: pos, i: text }]
      return applyBackgroundUpdate(socket, docId, snapshot.version, op)
    },

    deleteText(
      docId: string,
      pos: number,
      text: string,
      snapshot: BackgroundDocSnapshot
    ): Promise<void> {
      const op =
        snapshot.type === 'history-ot'
          ? buildHistoryOp(pos, text, snapshot, true)
          : [{ p: pos, d: text }]
      return applyBackgroundUpdate(socket, docId, snapshot.version, op)
    },
  }
}

function formatUsepackageLine(
  pkg: string,
  packages: ReadonlySet<string>,
  metadataPackages?: ReadonlySet<string>
): string {
  if (
    pkg === 'wasysym' &&
    (packages.has('amsmath') ||
      Boolean(
        metadataPackages?.has('amsmath') || metadataPackages?.has('mathtools')
      ))
  ) {
    return '\\usepackage[nointegrals]{wasysym}\n'
  }
  if (
    pkg === 'gensymb' &&
    !packages.has('textcomp') &&
    !metadataPackages?.has('textcomp')
  ) {
    return '\\usepackage{textcomp}\n\\usepackage{gensymb}\n'
  }
  if (pkg === 'mhchem') {
    return '\\usepackage[version=4]{mhchem}\n'
  }
  return `\\usepackage{${pkg}}\n`
}

/**
 * Ensures the LaTeX package required by `entry` is present in the project preamble:
 * - Priority 1: Active editor buffer (if it contains `\begin{document}`)
 * - Priority 2: Project configured main document (`project.rootDocId`) via ShareJS op
 * - Priority 3: Fallback reminder when neither contains `\begin{document}`
 *
 * Non-safe font-overriding packages (`safeAutoImport: false`) require explicit user
 * confirmation (`options.force = true`) before modifying any preamble.
 */
export async function ensurePackage(
  entry: SymbolEntry,
  ctx: EnsurePackageContext,
  options?: { force?: boolean }
): Promise<EnsurePackageResult> {
  const pkg = entry.pkg
  if (!pkg) {
    return { status: 'not-needed' }
  }

  const activeText = ctx.view ? ctx.view.state.doc.toString() : null
  const { begin: activeBeginPos, packages } = parsePreamble(activeText ?? '')

  if (
    activeText !== null &&
    activeBeginPos !== null &&
    packages.has(pkg)
  ) {
    return { status: 'already-present', pkg, target: 'active' }
  }

  const compilerSupported = isCompilerSupported(entry, ctx.compiler)
  const requiresConfirmation =
    !entry.safeAutoImport ||
    UNSAFE_FONT_PACKAGES.has(pkg) ||
    !compilerSupported

  if (requiresConfirmation && !options?.force) {
    if (ctx.metadataPackages?.has(pkg)) {
      return { status: 'already-present', pkg, target: 'metadata' }
    }
    let hasAmsymb =
      (activeText !== null &&
        activeBeginPos !== null &&
        packages.has('amssymb')) ||
      Boolean(ctx.metadataPackages?.has('amssymb'))
    if (
      !hasAmsymb &&
      activeBeginPos === null &&
      ctx.rootDocId &&
      ctx.rootDocId !== ctx.currentDocumentId &&
      ctx.backgroundClient
    ) {
      try {
        const snapshot = await ctx.backgroundClient.joinAndRead(ctx.rootDocId)
        hasAmsymb = parsePreamble(snapshot.text).packages.has('amssymb')
      } catch {
        // Ignore background read errors when probing for conflict hint
      }
    }
    const conflictPkg =
      AMSYMB_CONFLICTING_PACKAGES.has(pkg) && hasAmsymb ? 'amssymb' : undefined
    return {
      status: 'needs-confirmation',
      pkg,
      cmd: entry.cmd,
      ...(compilerSupported ? {} : { onlyCompilers: 'XeLaTeX, LuaLaTeX' }),
      ...(conflictPkg ? { conflictPkg } : {}),
    }
  }

  // Priority 1: Active Editor Buffer
  if (
    ctx.view &&
    !ctx.view.state.readOnly &&
    activeText !== null &&
    activeBeginPos !== null
  ) {
    const view = ctx.view
    const insertLine =
      (activeBeginPos > 0 && activeText[activeBeginPos - 1] !== '\n' ? '\n' : '') +
      formatUsepackageLine(pkg, packages, ctx.metadataPackages)
    const undoId = Symbol('package insertion')
    view.dispatch({
      changes: {
        from: activeBeginPos,
        to: activeBeginPos,
        insert: insertLine,
      },
    })
    view.dispatch({
      effects: [
        ...(view.state.field(undoRanges, false) ? [] : [StateEffect.appendConfig.of(undoRanges)]),
        addUndoRange.of({ id: undoId, range: { from: activeBeginPos, to: activeBeginPos + insertLine.length } }),
      ],
    })
    const expiry = setTimeout(() => {
      if (view.state.field(undoRanges, false)?.has(undoId)) {
        view.dispatch({ effects: removeUndoRange.of(undoId) })
      }
    }, 5000)
    let undone = false
    return {
      status: 'injected',
      pkg,
      target: 'active',
      docName: ctx.currentDocName ?? 'main.tex',
      undo: () => {
        if (undone) throw new Error('Package insertion has already been undone')
        undone = true
        clearTimeout(expiry)
        const range = view.state.field(undoRanges, false)?.get(undoId)
        if (!range || view.state.readOnly || view.state.sliceDoc(range.from, range.to) !== insertLine) {
          if (range) view.dispatch({ effects: removeUndoRange.of(undoId) })
          throw new Error('Package insertion can no longer be undone')
        }
        view.dispatch({
          changes: { from: range.from, to: range.to },
          effects: removeUndoRange.of(undoId),
        })
      },
    }
  }

  // Priority 2: Project Root Document (rootDocId) via ShareJS background op
  if (
    ctx.rootDocId &&
    ctx.rootDocId !== ctx.currentDocumentId &&
    ctx.canWrite &&
    ctx.backgroundClient
  ) {
    const rootDocId = ctx.rootDocId
    const client = ctx.backgroundClient
    const snapshot = await client.joinAndRead(rootDocId)
    const { begin: rootBeginPos, packages } = parsePreamble(snapshot.text)

    if (rootBeginPos !== null) {
      if (packages.has(pkg)) {
        return { status: 'already-present', pkg, target: 'root' }
      }

      const insertLine =
        (rootBeginPos > 0 && snapshot.text[rootBeginPos - 1] !== '\n' ? '\n' : '') +
        formatUsepackageLine(pkg, packages, ctx.metadataPackages)
      await client.insertText(rootDocId, rootBeginPos, insertLine, snapshot)

      let undone = false
      return {
        status: 'injected',
        pkg,
        target: 'root',
        docName: ctx.rootDocName ?? 'main.tex',
        undo: async () => {
          if (undone) throw new Error('Package insertion has already been undone')
          undone = true
          const latest = await client.joinAndRead(rootDocId)
          // Only the single version created by our insertion is safe to undo.
          // A collaborator may have replaced it with identical text since then.
          if (
            latest.version !== snapshot.version + 1 ||
            !latest.text.startsWith(insertLine, rootBeginPos)
          ) {
            throw new Error('Package insertion can no longer be undone')
          }
          await client.deleteText(rootDocId, rootBeginPos, insertLine, latest)
        },
      }
    }
  }

  // Priority 3: Fallback reminder (unless metadata already reports the package elsewhere)
  if (ctx.metadataPackages?.has(pkg)) {
    return { status: 'already-present', pkg, target: 'metadata' }
  }

  return { status: 'fallback-reminder', pkg }
}
