import { expect } from 'chai'
import sinon from 'sinon'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RewindDialog, RewindChoice } from '../../../../../frontend/js/features/ai-assist/components/agent/rewind-dialog'
import * as rewindClient from '../../../../../frontend/js/features/ai-assist/agent/rewind-client'
import fetchMock from 'fetch-mock'
import { FetchError } from '@/infrastructure/fetch-json'

describe('RewindDialog Component', function () {
  let checkRewindStub: sinon.SinonStub

  beforeEach(function () {
    checkRewindStub = sinon.stub(rewindClient, 'checkRewind')
  })

  afterEach(function () {
    checkRewindStub.restore()
  })

  it('leaves a viewer the conversation rewind only', async function () {
    checkRewindStub.resolves({ filesChanged: [] })
    const onConfirm = sinon.stub().resolves()
    render(<RewindDialog isOpen projectId="p" chatId="c" userMessageId="u0"
      canEdit={false} onClose={() => {}} onConfirm={onConfirm} />)
    const code = screen.getByRole('button', { name: /^Restore code and conversation/ }) as HTMLButtonElement
    expect(code.disabled).to.be.true
    await waitFor(() => expect(screen.queryByText('Checking code changes...')).not.to.exist)
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }))
    expect(onConfirm.calledOnceWithExactly('conversation')).to.be.true
  })

  it('never shows the technical message of a failed request', async function () {
    const response = new Response(null, { status: 500 })
    checkRewindStub.resolves({ filesChanged: ['main.tex'] })
    const onConfirm = sinon.stub()
    onConfirm.onCall(0).rejects(new FetchError('request failed', '/', {}, response))
    onConfirm.onCall(1).rejects(new TypeError('Failed to fetch'))
    onConfirm.onCall(2).rejects(new Error('Could not restore: main.tex'))
    render(<RewindDialog isOpen projectId="p" chatId="c" userMessageId="u0"
      onClose={() => {}} onConfirm={onConfirm} />)
    await waitFor(() => expect(screen.queryByText('Checking code changes...')).not.to.exist)
    for (const text of [
      'Couldn’t finish this request.',
      'The connection to the server was interrupted.',
      'Could not restore: main.tex',
    ]) {
      fireEvent.click(await screen.findByRole('button', { name: 'Rewind' }))
      await waitFor(() => expect(screen.getByRole('alert').textContent).to.contain(text))
    }
  })

  it('lists the files that will be left alone before the user confirms', async function () {
    checkRewindStub.resolves({
      canRewind: false,
      filesChanged: [],
      skippedFiles: [
        { path: 'mine.tex', reason: 'edited' },
        { path: 'old.tex', reason: 'unverified' },
      ],
    })
    render(<RewindDialog isOpen projectId="p" chatId="c" userMessageId="u0"
      onClose={() => {}} onConfirm={sinon.stub().resolves()} />)
    await waitFor(() => expect(screen.getByText('mine.tex')).to.exist)
    expect(screen.getByText('old.tex')).to.exist
    expect(screen.getByText(/were edited after the AI changed them/)).to.exist
    expect(screen.getByText(/there is no record/)).to.exist
    expect(screen.queryByText(/The code has not changed/)).to.equal(null)
  })

  it('renders nothing when isOpen is false', function () {
    const { container } = render(
      <RewindDialog
        isOpen={false}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )
    expect(container.firstChild).to.be.null
  })

  it('renders loading state and triggers checkRewind on open', async function () {
    checkRewindStub.returns(new Promise(() => {})) // never resolves immediately

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    expect(checkRewindStub.calledOnceWith('project-123', 'chat-123', 'u0')).to.be.true
    expect(screen.getByText('Checking code changes...')).to.exist
  })

  it('displays code changes summary when check succeeds with changes', async function () {
    checkRewindStub.resolves({
      canRewind: true,
      filesChanged: ['main.tex', 'references.bib'],
      insertions: 5,
      deletions: 12,
    })

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    // Rewinding undoes the edits: lines they inserted are removed and lines
    // they deleted come back
    expect(document.querySelector('.ai-assist-rewind-deletions')?.textContent).to.equal('5 lines')
    expect(document.querySelector('.ai-assist-rewind-additions')?.textContent).to.equal('12 lines')
    expect(screen.getByText('main.tex')).to.exist
    expect(screen.getByText('references.bib')).to.exist
  })

  it('displays no changes notice when check returns no changed files', async function () {
    checkRewindStub.resolves({
      canRewind: false,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    })

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    expect(
      screen.getByText('The code has not changed, so no code will be restored.')
    ).to.exist
  })

  it('displays error message when check fails', async function () {
    checkRewindStub.rejects(new Error('Checkpoint data corrupted'))

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    expect(screen.getByText('Checkpoint data corrupted')).to.exist
  })

  it('allows selecting different restore options and confirms with choice', async function () {
    checkRewindStub.resolves({
      canRewind: true,
      filesChanged: ['main.tex'],
      insertions: 2,
      deletions: 3,
    })

    const onConfirm = sinon.stub().resolves()
    const onClose = sinon.stub()

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        initialChoice="both"
        onClose={onClose}
        onConfirm={onConfirm}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    const conversationBtn = screen.getByText('Restore conversation').closest('button')!
    fireEvent.click(conversationBtn)
    expect(conversationBtn.getAttribute('aria-pressed')).to.equal('true')

    const confirmBtn = screen.getByRole('button', { name: 'Rewind' })
    fireEvent.click(confirmBtn)

    expect(onConfirm.calledOnceWith('conversation')).to.be.true
  })

  it('calls onClose when the Cancel button is clicked', async function () {
    checkRewindStub.resolves({
      canRewind: false,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    })

    const onClose = sinon.stub()
    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        onClose={onClose}
        onConfirm={sinon.stub().resolves()}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    const cancelBtn = screen.getByText('Cancel')
    fireEvent.click(cancelBtn)
    expect(onClose.calledOnce).to.be.true
  })

  it('renders fork note and Continue label when willFork is true', async function () {
    checkRewindStub.resolves({
      canRewind: true,
      filesChanged: ['main.tex'],
      insertions: 1,
      deletions: 1,
    })

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        willFork={true}
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    expect(screen.getByText('Fork and rewind')).to.exist
    expect(
      screen.getByText('A new forked conversation will be created after rewinding.')
    ).to.exist
    expect(screen.getByText('Continue')).to.exist
  })

  it('forwards userMessageIds to the check', async function () {
    checkRewindStub.resolves({ canRewind: false, filesChanged: [] })

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        userMessageIds={['u0', 'u1']}
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    expect(
      checkRewindStub.calledOnceWith('project-123', 'chat-123', 'u0', ['u0', 'u1'])
    ).to.be.true
  })

  it('keeps the dialog open and shows the reason when confirming fails', async function () {
    checkRewindStub.resolves({
      canRewind: true,
      filesChanged: ['main.tex'],
      insertions: 1,
      deletions: 1,
    })

    const onConfirm = sinon
      .stub()
      .rejects(new Error('Could not restore: main.tex'))
    const onClose = sinon.stub()

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        initialChoice="code"
        onClose={onClose}
        onConfirm={onConfirm}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }))

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).to.contain(
        'Could not restore: main.tex'
      )
    })
    expect(onConfirm.calledOnceWith('code')).to.be.true
    expect(onClose.called).to.be.false
    expect(screen.getByText('Restore conversation')).to.exist
    expect(
      (screen.getByRole('button', { name: 'Rewind' }) as HTMLButtonElement)
        .disabled
    ).to.be.false

    // Changing the choice clears the reason
    fireEvent.click(screen.getByText('Restore conversation').closest('button')!)
    expect(screen.queryByRole('alert')).to.not.exist
  })

  it('disables confirm for code-only rewind when no code changed', async function () {
    checkRewindStub.resolves({
      canRewind: false,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    })

    render(
      <RewindDialog
        isOpen={true}
        projectId="project-123"
        chatId="chat-123"
        userMessageId="u0"
        initialChoice="code"
        onClose={sinon.stub()}
        onConfirm={sinon.stub().resolves()}
      />
    )

    await waitFor(() => {
      expect(screen.queryByText('Checking code changes...')).to.not.exist
    })

    const confirmBtn = () =>
      screen.getByRole('button', { name: 'Rewind' }) as HTMLButtonElement
    expect(confirmBtn().disabled).to.be.true

    fireEvent.click(screen.getByText('Restore code and conversation').closest('button')!)
    expect(confirmBtn().disabled).to.be.false
  })
})

describe('checkRewind request', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('sends userMessageIds in the body', async function () {
    fetchMock.post('/ai-assist/projects/project-123/chats/chat-123/rewind/check', {
      canRewind: false,
      filesChanged: [],
    })

    await rewindClient.checkRewind('project-123', 'chat-123', 'u1', ['u1', 'u2'])

    const calls = fetchMock.callHistory.calls()
    const body = JSON.parse(String(calls[calls.length - 1]?.options?.body ?? '{}'))
    expect(body).to.deep.equal({ userMessageId: 'u1', userMessageIds: ['u1', 'u2'] })
  })
})
