import { expect } from 'chai'
import sinon from 'sinon'
import { act, render, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { useEffect, type ComponentProps } from 'react'
import { ConnectionContext } from '@/features/ide-react/context/connection-context'
import { EditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { IdeReactContext } from '@/features/ide-react/context/ide-react-context'
import {
  ReferencesProvider,
  useReferencesContext,
} from '@/features/ide-react/context/references-context'
import { IdeEventEmitter } from '@/features/ide-react/create-ide-event-emitter'
import { FileTreeDataContext } from '@/shared/context/file-tree-data-context'
import { ProjectContext } from '@/shared/context/project-context'

const entry = (key: string) => `@article{${key},\n  title = {X}\n}\n`

type SocketListener = (...args: unknown[]) => void

describe('ReferencesProvider', function () {
  const indexerPath = require.resolve(
    '@/features/ide-react/references/reference-indexer'
  )
  // The .bib file as the server has it
  let bib: string
  let keys: string[]
  let eventEmitter: IdeEventEmitter
  let socketListeners: Map<string, SocketListener>

  // mocha cannot load the real one, which starts a worker from import.meta.url
  class FakeIndexer {
    async updateFromSnapshot() {
      return new Set([...bib.matchAll(/@\w+\{(\w+),/g)].map(([, key]) => key))
    }
  }

  function Keys() {
    const { referenceKeys } = useReferencesContext()
    useEffect(() => {
      keys = [...referenceKeys]
    }, [referenceKeys])
    return null
  }

  const closeBib = () =>
    act(async () => {
      eventEmitter.emit('document:closed', {
        doc_id: 'bib',
        getSnapshot: () => bib,
      } as any)
    })

  const shows = (expected: string[]) =>
    waitFor(() => expect(keys).to.deep.equal(expected))

  before(function () {
    require.cache[indexerPath] = {
      loaded: true,
      exports: { ReferenceIndexer: FakeIndexer },
    } as NodeJS.Module
  })

  after(function () {
    delete require.cache[indexerPath]
  })

  beforeEach(async function () {
    // Node's does not take the signals of jsdom
    sinon.stub(AbortSignal, 'any').returns(new AbortController().signal)
    fetchMock.removeRoutes().clearHistory()
    fetchMock.post(/\/references\/indexAll/, 200)
    bib = entry('first')
    keys = []
    eventEmitter = new IdeEventEmitter()
    socketListeners = new Map()
    const value = <T,>(context: object) => context as T
    const ide = value<ComponentProps<typeof IdeReactContext.Provider>['value']>(
      {
        eventEmitter,
        projectId: 'project',
        permissionsLevel: 'owner',
        projectJoined: true,
      }
    )
    const connection = value<
      ComponentProps<typeof ConnectionContext.Provider>['value']
    >({
      socket: {
        on: (name: string, listener: SocketListener) =>
          socketListeners.set(name, listener),
        removeListener: () => {},
      },
    })
    const fileTree = value<
      ComponentProps<typeof FileTreeDataContext.Provider>['value']
    >({
      fileTreeData: {
        _id: 'root',
        name: '',
        folders: [],
        fileRefs: [],
        docs: [{ _id: 'bib', name: 'references.bib' }],
      },
    })
    const project = value<
      ComponentProps<typeof ProjectContext.Provider>['value']
    >({
      projectSnapshot: { refresh: async () => {} },
    })
    const editorManager = value<
      ComponentProps<typeof EditorManagerContext.Provider>['value']
    >({ openDocs: { awaitBufferedOps: async () => {} } })

    render(
      <IdeReactContext.Provider value={ide}>
        <ConnectionContext.Provider value={connection}>
          <FileTreeDataContext.Provider value={fileTree}>
            <ProjectContext.Provider value={project}>
              <EditorManagerContext.Provider value={editorManager}>
                <ReferencesProvider>
                  <Keys />
                </ReferencesProvider>
              </EditorManagerContext.Provider>
            </ProjectContext.Provider>
          </FileTreeDataContext.Provider>
        </ConnectionContext.Provider>
      </IdeReactContext.Provider>
    )
    await shows(['first'])
    await closeBib()
    // Once for the closed file
    await waitFor(() =>
      expect(fetchMock.callHistory.calls(/indexAll/)).to.have.length(1)
    )
  })

  afterEach(function () {
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
  })

  it('forgets an added reference that is deleted again', async function () {
    const before = bib
    bib += entry('LeCun2015')
    act(() => {
      window.dispatchEvent(new Event('reference:added'))
    })
    await shows(['first', 'LeCun2015'])
    // The file is now as it was when it was last closed
    bib = before
    await closeBib()
    await shows(['first'])
  })

  it('forgets a reference of someone else that is deleted again', async function () {
    const before = bib
    bib += entry('LeCun2015')
    act(() => {
      socketListeners.get('references:keys:updated')!([], true, 'someone else')
    })
    await shows(['first', 'LeCun2015'])
    bib = before
    await closeBib()
    await shows(['first'])
  })

  it('does not index a file again that has not changed', async function () {
    await closeBib()
    expect(fetchMock.callHistory.calls(/indexAll/)).to.have.length(1)
  })
})
