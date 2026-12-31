import { expect } from 'chai'
import sinon from 'sinon'
import { act } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { AgentComposer } from '../../../../frontend/js/features/ai-assist/components/agent/agent-composer'
import * as imageUtils from '../../../../frontend/js/features/ai-assist/generator/image'
import { ProjectContext } from '@/shared/context/project-context'
import { FileTreeDataContext } from '@/shared/context/file-tree-data-context'

const PATHS = ['main.tex', 'sections/results.tex', 'frog.jpg']

function composer(
  props: Partial<Parameters<typeof AgentComposer>[0]> = {}
) {
  return (
    <AgentComposer
      running={false}
      paths={PATHS}
      onSend={() => {}}
      onStop={() => {}}
      {...props}
    />
  )
}

const textbox = () => screen.getByRole('textbox') as HTMLTextAreaElement
const type = (value: string) =>
  fireEvent.change(textbox(), { target: { value } })
const press = (key: string) => fireEvent.keyDown(textbox(), { key })
const marked = () =>
  screen
    .getAllByRole('option')
    .filter(option => option.getAttribute('aria-selected') === 'true')
    .map(option => option.getAttribute('aria-label'))

describe('AgentComposer keyboard, drafts and mentions', function () {
  afterEach(function () {
    sinon.restore()
  })

  describe('@ file list', function () {
    it('marks a row, moves with the arrows and picks with Enter', function () {
      const onSend = sinon.stub()
      render(composer({ onSend }))
      type('@')
      expect(marked()).to.deep.equal(['main.tex'])
      press('ArrowDown')
      expect(marked()).to.deep.equal(['sections/results.tex'])
      expect(textbox().getAttribute('aria-activedescendant')).to.equal(
        screen.getByRole('option', { name: 'sections/results.tex' }).id
      )
      press('ArrowUp')
      press('ArrowUp')
      expect(marked()).to.deep.equal(['frog.jpg'])
      press('ArrowDown')
      press('Enter')
      expect(screen.queryByRole('listbox')).to.equal(null)
      expect(screen.getByText('main.tex')).to.exist
      expect(onSend.called).to.equal(false)
    })

    it('picks with Tab', function () {
      render(composer())
      type('@res')
      press('Tab')
      expect(screen.getByText('sections/results.tex')).to.exist
    })

    it('leaves the keys of an input method alone', function () {
      const onSend = sinon.stub()
      render(composer({ onSend }))
      type('@')
      fireEvent.keyDown(textbox(), { key: 'Enter', keyCode: 229 })
      expect(textbox().value).to.equal('@')
      expect(onSend.called).to.equal(false)
    })

    it('does not hold Enter back when nothing matches', function () {
      const onSend = sinon.stub()
      render(composer({ onSend }))
      type('ask @nobody')
      press('Enter')
      expect(onSend.calledOnce).to.equal(true)
    })
  })

  describe('Esc while a reply runs', function () {
    let reached: sinon.SinonStub
    beforeEach(function () {
      // Stands for the panel's listener, which stops the run
      reached = sinon.stub()
      window.addEventListener('keydown', reached)
    })
    afterEach(function () {
      window.removeEventListener('keydown', reached)
    })

    for (const typed of ['@', '/', 'a draft']) {
      it(`keeps the key to itself after ${typed}`, function () {
        const onStop = sinon.stub()
        render(composer({ running: true, onStop }))
        type(typed)
        press('Escape')
        expect(reached.called).to.equal(false)
        expect(onStop.called).to.equal(false)
      })
    }

    for (const [name, toggle] of [
      ['+ menu', /add files or actions/i],
      ['mode menu', /select mode/i],
    ] as const) {
      it(`keeps the key to itself in the ${name}`, function () {
        const onStop = sinon.stub()
        render(composer({ running: true, onStop }))
        const button = screen.getByRole('button', { name: toggle })
        fireEvent.click(button)
        fireEvent.keyDown(screen.getAllByRole('menuitem')[0], { key: 'Escape' })
        expect(button.getAttribute('aria-expanded')).to.equal('false')
        expect(reached.called).to.equal(false)
        expect(onStop.called).to.equal(false)
      })
    }

    it('closes the context panel only, with the focus in the box', function () {
      const onStop = sinon.stub()
      const onContextOpenChange = sinon.stub()
      render(
        composer({
          running: true,
          onStop,
          contextOpen: true,
          onContextOpenChange,
          contextUsage: {
            usedTokens: 0,
            contextWindow: 1000,
            percentUsed: 0,
            state: 'ok',
            unmeasured: true,
            thresholds: { warnAt: 900, autoCompactAt: 950 },
            categories: [],
            deferred: [],
          } as any,
        })
      )
      textbox().focus()
      press('Escape')
      expect(onContextOpenChange.calledOnceWithExactly(false)).to.equal(true)
      expect(onStop.called).to.equal(false)
      expect(reached.called).to.equal(false)
      expect(document.activeElement).to.equal(textbox())
    })
  })

  it('closes the context panel on typing', function () {
    const onContextOpenChange = sinon.stub()
    render(composer({ contextOpen: true, onContextOpenChange }))
    type('/')
    expect(onContextOpenChange.calledWith(false)).to.equal(true)
  })

  describe('drafts', function () {
    it('keeps each chat its own draft', function () {
      const { rerender } = render(composer({ chatId: 'a' }))
      type('about a')
      rerender(composer({ chatId: 'b' }))
      expect(textbox().value).to.equal('')
      type('about b')
      rerender(composer({ chatId: 'a' }))
      expect(textbox().value).to.equal('about a')
      rerender(composer({ chatId: 'b' }))
      expect(textbox().value).to.equal('about b')
    })

    it("puts a fork's text alone in the new chat's box", function () {
      const { rerender } = render(composer({ chatId: 'a' }))
      type('unsent words')
      rerender(
        composer({ chatId: 'fork', restoredDraft: { text: 'forked message' } })
      )
      expect(textbox().value).to.equal('forked message')
    })
  })

  describe('mentioned picture', function () {
    const fileTreeData = {
      _id: 'root',
      name: 'rootFolder',
      docs: [],
      folders: [],
      fileRefs: [{ _id: 'f1', name: 'frog.jpg', hash: 'abc' }],
    }
    let fetchStub: sinon.SinonStub

    beforeEach(function () {
      fetchStub = sinon
        .stub(globalThis, 'fetch')
        .resolves(new Response(new Uint8Array([1, 2, 3])))
      sinon.stub(imageUtils, 'normalizeImage').callsFake(async file => ({
        mediaType: 'image/jpeg',
        data: 'frogbytes',
        name: file.name,
        size: file.size,
        width: 10,
        height: 10,
      }))
    })

    const inProject = (onSend: sinon.SinonStub, chatId = 'a') => (
      <ProjectContext.Provider value={{ projectId: 'p1' } as any}>
        <FileTreeDataContext.Provider value={{ fileTreeData } as any}>
          {composer({ onSend, projectId: 'p1', chatId })}
        </FileTreeDataContext.Provider>
      </ProjectContext.Provider>
    )

    it('is sent as a picture, like an uploaded one', async function () {
      const onSend = sinon.stub()
      render(inProject(onSend))
      type('what is this? @frog')
      await act(async () => {
        press('Enter')
      })
      await waitFor(() => screen.getByText(/Image: frog/))
      expect(fetchStub.calledWith('/project/p1/blob/abc')).to.equal(true)
      press('Enter')
      expect(onSend.firstCall.args[1]).to.deep.equal([])
      expect(onSend.firstCall.args[4]).to.deep.equal([
        { mediaType: 'image/jpeg', data: 'frogbytes' },
      ])
    })

    it('stays with its chat when that is left while it loads', async function () {
      let arrive: (response: Response) => void = () => {}
      fetchStub.returns(new Promise(resolve => (arrive = resolve)))
      const onSend = sinon.stub()
      const { rerender } = render(inProject(onSend))
      type('what is this? @frog')
      press('Enter')
      rerender(inProject(onSend, 'b'))
      await act(async () => {
        arrive(new Response(new Uint8Array([1])))
      })
      expect(screen.queryByText(/Image: frog/)).to.equal(null)
      rerender(inProject(onSend, 'a'))
      await waitFor(() => screen.getByText(/Image: frog/))
    })

    it('stays a file reference when it cannot be read', async function () {
      ;(imageUtils.normalizeImage as sinon.SinonStub).rejects(new Error('bad'))
      const onSend = sinon.stub()
      render(inProject(onSend))
      type('what is this? @frog')
      await act(async () => {
        press('Enter')
      })
      press('Enter')
      expect(onSend.firstCall.args[1]).to.deep.equal([{ path: 'frog.jpg' }])
    })

    it('waits for the picture before sending', async function () {
      let arrive: (response: Response) => void = () => {}
      fetchStub.returns(new Promise(resolve => (arrive = resolve)))
      const onSend = sinon.stub()
      render(inProject(onSend))
      type('what is this? @frog')
      press('Enter')
      press('Enter')
      expect(onSend.called).to.equal(false)
      await act(async () => {
        arrive(new Response(new Uint8Array([1])))
      })
      await waitFor(() => screen.getByText(/Image: frog/))
      press('Enter')
      expect(onSend.calledOnce).to.equal(true)
    })
  })
})
