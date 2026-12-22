import sinon from 'sinon'
import { expect } from 'chai'
import { EventEmitter } from 'events'
import { EditorFacade } from '../../../../../frontend/js/features/source-editor/extensions/realtime'
import {
  historyOT,
  rangesState,
} from '../../../../../frontend/js/features/source-editor/extensions/history-ot'
import { EditorView } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { history, undo, redo, undoDepth } from '@codemirror/commands'
import {
  AddCommentOperation,
  EditOperation,
  Range,
  SetCommentStateOperation,
  StringFileData,
  TextOperation,
  TrackingProps,
} from 'overleaf-editor-core'
import { historyOTType } from '../../../../../frontend/js/features/ide-react/editor/share-js-history-ot-type'

const aiUpdate = (userId: string) => ({
  meta: { type: 'external', source: 'ai-assist', user_id: userId },
})

describe('CodeMirror EditorFacade', function () {
  let state: EditorState, view: EditorView
  beforeEach(function () {
    state = EditorState.create()
    view = new EditorView({ state })
  })

  it('should allow us to manipulate the CodeMirror document', function () {
    const editor = new EditorFacade(view)
    const text = 'basic test, nothing more'

    editor.cmInsert(0, text)

    expect(editor.getValue()).to.equal(text)

    editor.cmDelete(0, 'b')

    expect(editor.getValue()).to.equal(text.slice(1))
  })

  it('should allow us to attach change listeners', function () {
    const editor = new EditorFacade(view)
    const listenerA = sinon.stub()
    const listenerB = sinon.stub()

    editor.on('change', listenerA)
    editor.on('change', listenerB)

    expect(listenerA).to.not.have.been.called
    expect(listenerB).to.not.have.been.called

    const magicNumber = Math.random()
    editor.emit('change', magicNumber)

    expect(listenerA).to.have.been.calledWith(magicNumber)
    expect(listenerB).to.have.been.calledWith(magicNumber)
  })

  it('records only the author’s server edit as one undo step without echoing it', function () {
    const oldUser = window.metaAttributesCache.get('ol-user_id')
    window.metaAttributesCache.set('ol-user_id', 'me')
    const doc = Object.assign(new EventEmitter(), {
      otType: 'sharejs-text-ot' as const,
      snapshot: 'abc',
      getText: () => doc.snapshot,
      insert: sinon.stub(),
      del: sinon.stub(),
      submitOp: sinon.stub(),
    })
    let editor: EditorFacade
    const view = new EditorView({
      state: EditorState.create({
        doc: 'abc',
        extensions: [
          history(),
          EditorView.updateListener.of(update =>
            editor.handleUpdateFromCM(update.transactions)
          ),
        ],
      }),
    })
    try {
      editor = new EditorFacade(view)
      editor.attachShareJs(doc)
      doc.snapshot = 'axc'
      doc.emit(
        'remoteop',
        [
          { p: 1, d: 'b' },
          { p: 1, i: 'x' },
        ],
        'abc',
        aiUpdate('me')
      )
      doc.snapshot = 'axc!'
      doc.emit('remoteop', [{ p: 3, i: '!' }], 'axc', aiUpdate('another-user'))
      expect(editor.getValue()).to.equal('axc!')
      expect(doc.insert.called || doc.del.called).to.equal(false)
      expect(undoDepth(view.state)).to.equal(1)
      expect(undo(view)).to.equal(true)
      expect(editor.getValue()).to.equal('abc!')
      expect(doc.insert.calledOnce && doc.del.calledOnce).to.equal(true)
      expect(redo(view)).to.equal(true)
      expect(editor.getValue()).to.equal('axc!')
    } finally {
      view.destroy()
      window.metaAttributesCache.set('ol-user_id', oldUser)
    }
  })

  it('should attach to ShareJs document', function () {
    const editor = new EditorFacade(view)
    const text = 'something nice'
    const shareDoc = {
      on: sinon.stub(),
      getText: sinon.stub().returns(text),
      removeListener: sinon.stub(),
      detach_cm6: undefined,
    }

    editor.cmInsert(0, text)

    // @ts-ignore
    editor.attachShareJs(shareDoc)

    expect(shareDoc.on).to.have.been.calledOnceWith('remoteop')

    expect(shareDoc.detach_cm6).to.be.a('function')
  })
})

describe('HistoryOTAdapter remote ops', function () {
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))

  const snapshotWithTrackedDelete = (
    content: string,
    { pos, length }: { pos: number; length: number }
  ) => {
    const snapshot = new StringFileData(content)
    const op = new TextOperation()
    if (pos > 0) {
      op.retain(pos)
    }
    op.retain(length, {
      tracking: new TrackingProps(
        'delete',
        'user-1',
        new Date('2025-01-01T00:00:00.000Z')
      ),
    })
    if (pos + length < content.length) {
      op.retain(content.length - pos - length)
    }
    snapshot.edit(op)
    return snapshot
  }

  const setup = (contentOrSnapshot: string | StringFileData) => {
    const snapshot =
      typeof contentOrSnapshot === 'string'
        ? new StringFileData(contentOrSnapshot)
        : contentOrSnapshot

    const shareDoc = Object.assign(new EventEmitter(), {
      otType: 'history-ot',
      snapshot,
      submitOp: sinon.spy((ops: EditOperation[]) => {
        shareDoc.snapshot = historyOTType.apply(shareDoc.snapshot, ops)
      }),
      getText: () =>
        shareDoc.snapshot.getContent({ filterTrackedDeletes: true }),
    })

    const errors: unknown[] = []
    shareDoc.on('error', (error: unknown) => errors.push(error))

    // Emit a remote batch like sharejs `_otApply`: set the post-batch snapshot
    // first, then pass the old snapshot as the 2nd arg (vendor/libs/sharejs.js).
    const applyRemote = (
      operations: EditOperation[],
      update?: ReturnType<typeof aiUpdate>
    ) => {
      const oldSnapshot = shareDoc.snapshot
      shareDoc.snapshot = historyOTType.apply(oldSnapshot, operations)
      shareDoc.emit('remoteop', operations, oldSnapshot, update)
    }

    const currentDoc = {
      historyOTShareDoc: shareDoc,
      doc: { _doc: shareDoc },
    }
    const state = EditorState.create({
      doc: snapshot.getContent({ filterTrackedDeletes: true }),
      extensions: [history(), historyOT(currentDoc as any)],
    })
    const view = new EditorView({ state })
    const editor = new EditorFacade(view)
    editor.attachShareJs(shareDoc as any)

    return { view, shareDoc, errors, applyRemote }
  }

  it('undoes and redoes an author’s AI edit once while retaining collaborator text', function () {
    const oldUser = window.metaAttributesCache.get('ol-user_id')
    window.metaAttributesCache.set('ol-user_id', 'me')
    const { view, shareDoc, applyRemote } = setup('abc')
    try {
      applyRemote(
        [new TextOperation().retain(1).remove(1).insert('x').retain(1)],
        aiUpdate('me')
      )
      applyRemote(
        [new TextOperation().retain(3).insert('!')],
        aiUpdate('another-user')
      )
      expect(shareDoc.submitOp.called).to.equal(false)
      expect(undoDepth(view.state)).to.equal(1)
      expect(undo(view)).to.equal(true)
      expect(view.state.doc.toString()).to.equal('abc!')
      expect(shareDoc.getText()).to.equal('abc!')
      expect(shareDoc.submitOp.calledOnce).to.equal(true)
      expect(redo(view)).to.equal(true)
      expect(shareDoc.getText()).to.equal('axc!')
    } finally {
      view.destroy()
      window.metaAttributesCache.set('ol-user_id', oldUser)
    }
  })

  it('keeps review metadata out of text-only undo history', async function () {
    const previous = window.metaAttributesCache.get('ol-user_id')
    window.metaAttributesCache.set('ol-user_id', 'me')
    const snapshot = new StringFileData('abc')
    new AddCommentOperation('thread-1', [new Range(0, 1)]).apply(snapshot)
    const { view, applyRemote, shareDoc } = setup(snapshot)
    try {
      applyRemote([new TextOperation().retain(3).insert('x')], aiUpdate('me'))
      expect(shareDoc.getText()).to.equal('abcx')
      expect(undoDepth(view.state)).to.equal(0)
      expect(view.state.field(rangesState).comments.length).to.equal(1)
      await tick()
    } finally {
      view.destroy()
      window.metaAttributesCache.set('ol-user_id', previous)
    }
  })

  it('refreshes comment decorations when a remote AddCommentOperation arrives', async function () {
    const { view, errors, applyRemote } = setup('hello world')
    expect(view.state.field(rangesState).decorations.size).to.equal(0)

    applyRemote([new AddCommentOperation('thread-1', [new Range(0, 5)])])

    expect(view.state.field(rangesState).comments.length).to.equal(1)
    expect(view.state.field(rangesState).decorations.size).to.equal(1)
    await tick()
    expect(errors).to.deep.equal([])
  })

  it('drops the decoration when a remote SetCommentStateOperation resolves it', async function () {
    const snapshot = new StringFileData('hello world')
    new AddCommentOperation('thread-1', [new Range(0, 5)]).apply(snapshot)
    const { view, errors, applyRemote } = setup(snapshot)
    expect(view.state.field(rangesState).decorations.size).to.equal(1)

    applyRemote([new SetCommentStateOperation('thread-1', true)])

    expect(view.state.field(rangesState).decorations.size).to.equal(0)
    await tick()
    expect(errors).to.deep.equal([])
  })

  it('interprets each operation against the document produced by the previous one', async function () {
    const { view, shareDoc, errors, applyRemote } = setup('abc')

    const opA = new TextOperation()
    opA.remove(1)
    opA.retain(2)

    const opB = new TextOperation()
    opB.retain(2)
    opB.insert('X')

    applyRemote([opA, opB])

    expect(shareDoc.snapshot.getContent()).to.equal('bcX')
    expect(view.state.doc.toString()).to.equal('bcX')
    await tick()
    expect(errors).to.deep.equal([])
  })

  it('maps positions through tracked deletes advanced by earlier operations', async function () {
    const { view, shareDoc, errors, applyRemote } = setup(
      snapshotWithTrackedDelete('AAAAddBBBB', { pos: 4, length: 2 })
    )
    expect(view.state.doc.toString()).to.equal('AAAABBBB')

    const opA = new TextOperation()
    opA.remove(4)
    opA.retain(6)

    const opB = new TextOperation()
    opB.retain(6)
    opB.insert('X')

    applyRemote([opA, opB])

    expect(
      shareDoc.snapshot.getContent({ filterTrackedDeletes: true })
    ).to.equal('BBBBX')
    expect(view.state.doc.toString()).to.equal('BBBBX')
    await tick()
    expect(errors).to.deep.equal([])
  })

  it('stops applying a batch that does not fit the snapshot', async function () {
    const { view, shareDoc, errors } = setup('abc')
    // flush the attach-time content check while still in sync
    await tick()

    const opA = new TextOperation()
    opA.remove(1)
    opA.retain(2)

    const opB = new TextOperation()
    opB.retain(2)
    opB.insert('X')

    // an oldSnapshot the ops cannot apply to: the local advance throws and the
    // rest of the batch must not reach the editor
    shareDoc.emit('remoteop', [opA, opB], new StringFileData('xy'))

    expect(errors).to.have.length(1)
    expect(view.state.doc.toString()).to.equal('abc')
  })

  it('reports divergence between the editor and the snapshot after a remote op', async function () {
    const { shareDoc, errors } = setup('abc')
    // flush the attach-time content check while still in sync
    await tick()
    expect(errors).to.deep.equal([])

    shareDoc.snapshot = new StringFileData('abcd')
    shareDoc.emit('remoteop', [])

    await tick()
    expect(errors).to.have.length(1)
  })
})
