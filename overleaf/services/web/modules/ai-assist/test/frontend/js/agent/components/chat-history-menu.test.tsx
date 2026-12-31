import { expect } from 'chai'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import i18next from 'i18next'
import { ChatHistoryMenu } from '../../../../../frontend/js/features/ai-assist/components/agent/chat-history-menu'
import { resetDocumentFocus } from '../../helpers/document-focus'

const PROJECT = 'project-1'

describe('ChatHistoryMenu rename', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`/ai-assist/projects/${PROJECT}/chats`, {
      chats: [
        {
          id: 'chat_a',
          title: 'Original title',
          createdAt: 1,
          updatedAt: Date.now(),
          messageCount: 1,
        },
      ],
    })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    resetDocumentFocus()
  })

  async function rename(
    onRename: (id: string, title: string) => Promise<void>
  ) {
    render(
      <ChatHistoryMenu
        projectId={PROJECT}
        activeChatId="other"
        onOpen={() => {}}
        onDelete={async () => {}}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
    await screen.findByText('Original title')
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const input = screen.getByDisplayValue('Original title')
    fireEvent.change(input, { target: { value: 'New title' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
  }

  it('keeps the new title when the server saves it', async function () {
    const calls: string[] = []
    await rename(async (_id, title) => {
      calls.push(title)
    })
    expect(calls).to.deep.equal(['New title'])
    await screen.findByText('New title')
    expect(screen.queryByText('Original title')).to.be.null
  })

  it('puts the old title back when the rename fails', async function () {
    await rename(() => Promise.reject(new Error('save failed')))
    await waitFor(() => {
      expect(screen.getByText('Original title')).to.exist
      expect(screen.queryByText('New title')).to.be.null
    })
  })
})

describe('ChatHistoryMenu delete', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`/ai-assist/projects/${PROJECT}/chats`, {
      chats: [
        {
          id: 'chat_a',
          title: 'Original title',
          createdAt: 1,
          updatedAt: Date.now(),
          messageCount: 1,
        },
      ],
    })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    resetDocumentFocus()
  })

  it('deletes only once confirmed', async function () {
    const deleted: string[] = []
    render(
      <ChatHistoryMenu
        projectId={PROJECT}
        activeChatId="other"
        onOpen={() => {}}
        onDelete={async id => {
          deleted.push(id)
        }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
    await screen.findByText('Original title')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    let dialog = await screen.findByRole('dialog')
    expect(deleted).to.deep.equal([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(deleted).to.deep.equal([])
    expect(screen.getByText('Original title')).to.exist

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(deleted).to.deep.equal(['chat_a'])
    await waitFor(() => {
      expect(screen.queryByText('Original title')).to.be.null
    })
  })
})

describe('ChatHistoryMenu floating', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`/ai-assist/projects/${PROJECT}/chats`, {
      chats: [
        {
          id: 'chat_a',
          title: 'Original title',
          createdAt: 1,
          updatedAt: Date.now(),
          messageCount: 1,
        },
      ],
    })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    resetDocumentFocus()
  })

  async function openMenu() {
    render(
      <ChatHistoryMenu
        projectId={PROJECT}
        activeChatId="other"
        onOpen={() => {}}
        onDelete={async () => {}}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
    await screen.findByText('Original title')
    return screen.getByRole('menu') as HTMLElement
  }

  it('floats with the panel-tracking engine, like the other popovers', async function () {
    const menu = await openMenu()
    // floating-ui with autoUpdate: fixed positioning, repositioned by the
    // engine as the anchor (and the panel around it) resizes
    expect(menu.style.position).to.equal('fixed')
    expect(menu.style.transform).to.not.equal('')
  })

  it('closes on a mousedown outside the box and the toggle', async function () {
    await openMenu()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByText('Original title')).to.be.null
  })

  it('stays open while the mousedown starts on the toggle', async function () {
    await openMenu()
    fireEvent.mouseDown(
      screen.getByRole('button', { name: 'Chat history' })
    )
    expect(screen.getByText('Original title')).to.exist
  })

  it('does not bring the tooltip back once the menu closes', async function () {
    render(
      <ChatHistoryMenu
        projectId={PROJECT}
        activeChatId="other"
        onOpen={() => {}}
        onDelete={async () => {}}
      />
    )
    const toggle = screen.getByRole('button', { name: 'Chat history' })
    // The tooltip's delayed show is still pending when the menu opens
    fireEvent.mouseOver(toggle)
    fireEvent.click(toggle)
    await screen.findByText('Original title')
    await new Promise(resolve => setTimeout(resolve, 500))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByText('Original title')).to.be.null
    expect(screen.queryByRole('tooltip')).to.be.null
  })
})

describe('ChatHistoryMenu search', function () {
  const updatedAt = new Date(new Date().setHours(18, 8, 0, 0)).getTime()

  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`/ai-assist/projects/${PROJECT}/chats`, {
      chats: ['Fix the table', 'Write the intro'].map((title, index) => ({
        id: `chat_${index}`,
        title,
        createdAt: 1,
        updatedAt,
        messageCount: 1,
      })),
    })
  })

  afterEach(async function () {
    await i18next.changeLanguage('en')
    fetchMock.removeRoutes().clearHistory()
    resetDocumentFocus()
  })

  async function openMenu() {
    render(
      <ChatHistoryMenu
        projectId={PROJECT}
        activeChatId="other"
        onOpen={() => {}}
        onDelete={async () => {}}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
    return (await screen.findByRole('textbox')) as HTMLInputElement
  }

  it('filters by title, with the keyboard, and says when nothing matches', async function () {
    const search = await openMenu()
    expect(document.activeElement).to.equal(search)

    fireEvent.change(search, { target: { value: 'INTRO' } })
    expect(screen.queryByText('Fix the table')).to.equal(null)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).to.contain('Write the intro')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).to.equal(search)

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No results found')).to.exist
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('menu')).to.equal(null)
  })

  it("writes the time in the interface's language", async function () {
    await i18next.changeLanguage('vi')
    await openMenu()
    expect(screen.getAllByText('18:08')).to.have.length(2)
  })
})
