import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  SubresultGroup,
  SubresultItem,
  formatSubresultsSummary,
} from '../../../../../frontend/js/features/ai-assist/components/agent/subresult-group'
import { partitionBlocks } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-message'

describe('partitionBlocks', function () {
  it('groups continuous thinking and tool actions together until text', function () {
    const blocks = [
      { type: 'thinking' as const, thinking: 'T1', elapsedMs: 1000 },
      {
        type: 'tool_call' as const,
        call: { id: '1', name: 'list_files', args: {} },
      },
      {
        type: 'tool_call' as const,
        call: { id: '2', name: 'read_file', args: { path: 'main.tex' } },
      },
      { type: 'text' as const, text: 'Here is the response' },
    ]

    const segments = partitionBlocks(blocks)
    expect(segments).to.have.length(2)
    expect(segments[0].type).to.equal('subresults')
    expect((segments[0] as any).items).to.have.length(3)
    expect((segments[0] as any).items[0].type).to.equal('thinking')
    expect((segments[0] as any).items[1].type).to.equal('tool_call')
    expect((segments[0] as any).items[2].type).to.equal('tool_call')
    expect(segments[1].type).to.equal('text')
  })

  it('splits into new subresults segment when tools follow text', function () {
    const blocks = [
      {
        type: 'tool_call' as const,
        call: { id: '1', name: 'list_files', args: {} },
      },
      { type: 'text' as const, text: 'Intermediate text' },
      {
        type: 'tool_call' as const,
        call: { id: '2', name: 'edit_file', args: { path: 'main.tex' } },
      },
      { type: 'text' as const, text: 'Final text' },
    ]

    const segments = partitionBlocks(blocks)
    expect(segments).to.have.length(4)
    expect(segments[0].type).to.equal('subresults')
    expect(segments[1].type).to.equal('text')
    expect(segments[2].type).to.equal('subresults')
    expect(segments[3].type).to.equal('text')
  })
})

describe('formatSubresultsSummary', function () {

  it('summarizes multiple tool actions', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: { name: 'read_file', args: { path: 'main.tex' } },
      },
      { type: 'tool_call', call: { name: 'list_references', args: {} } },
    ]

    const { title } = formatSubresultsSummary(items, false)
    expect(title).to.include('Read 1 file')
    expect(title.toLowerCase()).to.include('checked references')
  })

  it('summarizes a thinking-only live group as nothing at all', function () {
    // The activity line tallies completed actions. A group that has only
    // thought so far has nothing to tally, and saying "Thinking…" here would
    // duplicate the separate status line that already reports the run is live.
    const items: any[] = [{ type: 'thinking', thinking: 'thinking' }]
    const { title } = formatSubresultsSummary(items, true)
    expect(title).to.equal('')
  })

  it('summarizes settings tools in formatSubresultsSummary', function () {
    const items: any[] = [
      { type: 'tool_call', call: { name: 'get_project_settings', args: {} } },
      {
        type: 'tool_call',
        call: { name: 'configure_editor_settings', args: {} },
      },
    ]

    const { title } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('configured settings')
    expect(title.toLowerCase()).to.include('checked settings')
  })

  it('does not say that settings were configured when the change failed', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: { name: 'configure_editor_settings', args: {}, result: { error: 'User not found' } },
      },
    ]
    const { title } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.not.include('configured settings')
  })

  it('says that a page could not be fetched instead of counting it as fetched', function () {
    const fetched = (result: unknown, isError = false) => ({
      type: 'tool_call',
      call: { name: 'web_fetch', args: { url: 'https://example.org' }, result, isError },
    })
    const title = (items: any[]) => formatSubresultsSummary(items, false).title

    expect(title([fetched({ error: 'Every route failed' }, true)])).to.equal(
      'Couldn’t fetch 1 page'
    )
    expect(title([fetched({ error: 'a' }), fetched({ error: 'b' })])).to.equal(
      'Couldn’t fetch 2 pages'
    )
    expect(title([fetched({ text: 'ok' }), fetched({ error: 'b' })])).to.equal(
      'Fetched 1 page, couldn’t fetch 1 page'
    )
  })

  it('summarizes multiple configured settings and checked settings with counts', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: { name: 'configure_project_settings', args: {} },
      },
      {
        type: 'tool_call',
        call: { name: 'configure_appearance_settings', args: {} },
      },
    ]

    const { title } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('configured settings (2)')
  })

  it('aggregates line diff stats across edit_file and create_file calls', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'a.tex', oldText: 'x', newText: 'x\ny' },
          result: { status: 'applied' },
        },
      },
      {
        type: 'tool_call',
        call: {
          name: 'create_file',
          args: { path: 'b.tex', content: 'p\nq' },
          result: { status: 'applied' },
        },
      },
    ]

    const { diffStats } = formatSubresultsSummary(items, false)
    expect(diffStats).to.deep.equal({ added: 3, removed: 0 })
  })

  it('has no diff stats when no calls wrote to a file', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: { name: 'read_file', args: { path: 'a.tex' } },
      },
    ]
    const { diffStats } = formatSubresultsSummary(items, false)
    expect(diffStats).to.equal(null)
  })

  it('summarizes rejected edits as rejected rather than edited', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          result: { status: 'rejected' },
        },
      },
    ]
    const { title, diffStats } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('1 edit rejected')
    expect(title.toLowerCase()).to.not.include('edited 1 file')
    expect(diffStats).to.equal(null)
  })

  it('summarizes both applied and rejected edits when present', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          result: { status: 'applied' },
        },
      },
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'other.tex', oldText: 'c', newText: 'd' },
          result: { status: 'rejected' },
        },
      },
    ]
    const { title } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('edited 1 file')
    expect(title.toLowerCase()).to.include('1 edit rejected')
  })

  it('summarizes cancelled or unfinished edits as cancelled rather than edited', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { lines: ['a'] },
        },
      },
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          result: { status: 'stopped' },
        },
      },
    ]
    const { title, diffStats } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('read 1 file')
    expect(title.toLowerCase()).to.include('1 edit cancelled')
    expect(title.toLowerCase()).to.not.include('edited 1 file')
    expect(diffStats).to.equal(null)
  })

  it('treats in-flight edits without a result as cancelled after run finished', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        },
      },
    ]
    const { title, diffStats } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('1 edit cancelled')
    expect(title.toLowerCase()).to.not.include('edited 1 file')
    expect(diffStats).to.equal(null)
  })

  it('summarizes cancelled file creations as cancelled rather than created', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          name: 'create_file',
          args: { path: 'new.tex', content: 'abc' },
          result: { status: 'stopped' },
        },
      },
    ]
    const { title, diffStats } = formatSubresultsSummary(items, false)
    expect(title.toLowerCase()).to.include('1 file creation cancelled')
    expect(title.toLowerCase()).to.not.include('created 1 file')
    expect(diffStats).to.equal(null)
  })
})

describe('SubresultGroup Component', function () {
  it('renders summary header and toggles dropdown on click', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
    ]

    const { container } = render(
      <SubresultGroup items={items} isLive={false} onDecision={sinon.stub()} />
    )

    const headerBtn = screen.getByRole('button')
    expect(headerBtn.textContent).to.include('Read 1 file')
    const chevron = container.querySelector(
      '.ai-assist-subresult-group-chevron'
    ) as SVGElement
    expect(chevron.classList.contains('is-expanded')).to.be.false

    // Initially collapsed when isLive is false
    expect(screen.queryByText('main.tex')).to.equal(null)

    // Click to expand
    fireEvent.click(headerBtn)
    expect(screen.getByText('main.tex')).to.exist
    expect(chevron.classList.contains('is-expanded')).to.be.true
    expect(container.querySelector('.ai-assist-subresult-group-dropdown')).to
      .exist

    // Click to collapse
    fireEvent.click(headerBtn)
    expect(chevron.classList.contains('is-expanded')).to.be.false
  })

  it('shows the aggregated +/- diff badge in the group header', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'a\nb\nc' },
          result: { status: 'applied' },
        },
      },
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'create_file',
          args: { path: 'new.tex', content: 'x\ny' },
          result: { status: 'applied' },
        },
      },
    ]

    render(
      <SubresultGroup items={items} isLive={false} onDecision={sinon.stub()} />
    )

    const headerBtn = screen.getByRole('button')
    expect(headerBtn.textContent).to.include('+4')
  })

  it('is folded by default while generating (isLive = true)', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
      {
        type: 'thinking',
        thinking: 'Working on next step...',
      },
    ]

    render(
      <SubresultGroup items={items} isLive={true} onDecision={sinon.stub()} />
    )

    // Initially folded even though isLive is true
    expect(screen.queryByText('main.tex')).to.equal(null)
    expect(screen.queryByText('Working on next step...')).to.equal(null)
  })

  it('unfolds by default when there is a pending approval', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c-edit',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        },
      },
    ]

    render(
      <SubresultGroup
        items={items}
        isLive={false}
        pendingApprovalId="c-edit"
        onDecision={sinon.stub()}
      />
    )

    // Shows the approval card directly
    expect(screen.getByText('main.tex')).to.exist
    expect(screen.getByRole('button', { name: /accept/i })).to.exist
  })

  it('keeps activity folded while the confirmed edit remains actionable', function () {
    const onDecision = sinon.stub()
    const items: any[] = [
      { type: 'tool_call', call: { id: 'read', name: 'read_file', args: { path: 'internal.tex' }, result: {} } },
      { type: 'tool_call', call: { id: 'edit', name: 'edit_file', args: { path: 'raw.tex', oldText: 'raw old', newText: 'raw new' } } },
    ]
    render(
      <SubresultGroup
        items={items}
        pendingApprovalId="edit"
        approvalContext={{ callId: 'edit', edit: { path: 'confirmed.tex', oldText: 'before', newText: 'after' } }}
        onDecision={onDecision}
      />
    )
    expect(screen.getByText('confirmed.tex')).to.exist
    expect(document.body.textContent).to.contain('before').and.contain('after')
    expect(document.body.textContent).not.to.contain('raw old')
    expect(document.body.textContent).not.to.contain('internal.tex')
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(onDecision.calledOnceWith({ id: 'edit', accepted: true })).to.equal(true)
  })

  it('shows the resolved edit rather than the original tool arguments', function () {
    const items: any[] = [{
      type: 'tool_call',
      call: { id: 'c-edit', name: 'edit_file', args: { path: 'original.tex', oldText: 'old', newText: 'new' } },
    }]
    render(<SubresultGroup items={items} isLive={false} pendingApprovalId="c-edit"
      approvalContext={{ callId: 'c-edit', startLine: 4, edit: { path: 'resolved.tex', oldText: 'actual old', newText: 'actual new' } }}
      onDecision={sinon.stub()} />)
    expect(screen.getByText('resolved.tex')).to.exist
    expect(screen.queryByText('original.tex')).to.equal(null)
    expect(document.body.textContent).to.contain('actual old')
  })

  it('requests a new proposal on Enter, but not during IME composition', function () {
    const items: any[] = [{
      type: 'tool_call',
      call: { id: 'c-edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } },
    }]
    const onDecision = sinon.stub()
    render(<SubresultGroup items={items} isLive={false} pendingApprovalId="c-edit" onDecision={onDecision} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Try another approach' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: true })
    expect(onDecision.called).to.equal(false)
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })
    expect(onDecision.calledOnceWith({ id: 'c-edit', accepted: false, revise: true, note: 'Try another approach' })).to.equal(true)
  })

  for (const name of ['edit_file', 'create_file', 'configure_editor_settings']) {
    it(`changes the primary ${name} action only for nonblank instructions`, function () {
      const onDecision = sinon.stub()
      const items: any[] = [{ type: 'tool_call', call: { id: 'p', name, args: { path: 'main.tex' } } }]
      render(<SubresultGroup items={items} isLive pendingApprovalId="p" onDecision={onDecision} />)
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '   ' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(screen.getByRole('button', { name: 'Accept' })).to.exist
      expect(onDecision.called).to.equal(false)
      fireEvent.change(input, { target: { value: '  Giữ nguyên tiêu đề  ' } })
      expect(screen.queryByRole('button', { name: 'Accept' })).not.to.exist
      fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
      expect(onDecision.firstCall.args[0]).to.deep.equal({
        id: 'p', accepted: false, revise: true, note: 'Giữ nguyên tiêu đề',
      })
    })
  }

  it('prevents duplicate edit decisions and allows retry after a transport error', async function () {
    const items: any[] = [{
      type: 'tool_call',
      call: { id: 'c-edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } },
    }]
    let fail!: (error: Error) => void
    const onDecision = sinon.stub()
    onDecision.onFirstCall().returns(new Promise((_, reject) => { fail = reject }))
    onDecision.onSecondCall().resolves()
    render(<SubresultGroup items={items} isLive={false} pendingApprovalId="c-edit" onDecision={onDecision} />)
    const reject = screen.getByRole('button', { name: /reject/i }) as HTMLButtonElement
    fireEvent.click(reject)
    fireEvent.click(reject)
    expect(onDecision.calledOnce).to.equal(true)
    expect(reject.disabled || reject.closest('fieldset')?.disabled).to.equal(true)
    fail(new Error('network'))
    await waitFor(() => expect(screen.getByRole('alert')).to.exist)
    fireEvent.click(reject)
    expect(onDecision.calledTwice).to.equal(true)
    expect(onDecision.secondCall.args[0]).to.include({ id: 'c-edit', accepted: false })
  })

  describe('connector tool approval', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c-mcp',
          name: 'mcp__github__create_issue',
          args: { title: 'Bug' },
        },
      },
    ]
    const approvalContext = {
      kind: 'connector',
      connector: {
        connectorId: 'conn-1',
        connectorName: 'GitHub',
        toolName: 'mcp__github__create_issue',
      },
    }

    function renderPrompt(onDecision = sinon.stub()) {
      render(
        <SubresultGroup
          items={items}
          isLive={false}
          pendingApprovalId="c-mcp"
          approvalContext={approvalContext as any}
          onDecision={onDecision}
        />
      )
      return {
        onDecision,
        card: screen.getByTestId('connector-approval-card'),
      }
    }

    it('shows one live web approval outside the folded activity, including after reconnect', function () {
      const onDecision = sinon.stub()
      const calls: any = [
        { type: 'tool_call', call: { id: 'old', name: 'read_file', args: { path: 'main.tex' }, result: {} } },
        { type: 'tool_call', call: { id: 'web', name: 'web_fetch', args: { url: 'https://example.org' } } },
      ]
      const view = (pending: string | null) => (
        <SubresultGroup items={calls} isLive pendingApprovalId={pending} onDecision={onDecision} />
      )
      const { rerender, unmount } = render(view(null))
      expect(screen.queryByTestId('connector-approval-card')).to.equal(null)
      rerender(view('web'))
      expect(screen.getAllByTestId('connector-approval-card')).to.have.length(1)
      const header = screen.getByRole('button', { expanded: false })
      fireEvent.click(header)
      expect(screen.getAllByTestId('connector-approval-card')).to.have.length(1)
      unmount()
      render(view('web'))
      expect(screen.getAllByTestId('connector-approval-card')).to.have.length(1)
      fireEvent.click(screen.getAllByRole('option')[0])
      expect(onDecision.firstCall.args[0].id).to.equal('web')
    })

    it('shows a web page fetch as the permission prompt, without "don\'t ask again"', function () {
      const onDecision = sinon.stub()
      render(
        <SubresultGroup
          items={[
            {
              type: 'tool_call',
              call: {
                id: 'c-web',
                name: 'web_fetch',
                args: { url: 'https://example.com/page' },
              },
            } as any,
          ]}
          isLive={false}
          pendingApprovalId="c-web"
          approvalContext={
            {
              kind: 'connector',
              connector: {
                connectorId: 'web',
                connectorName: 'Web',
                toolTitle: 'Open a web page',
              },
            } as any
          }
          onDecision={onDecision}
        />
      )
      const card = screen.getByTestId('connector-approval-card')
      expect(card.textContent).to.contain('Web — Open a web page')
      expect(card.querySelector('.ai-assist-connector-approval-tag')).to.equal(null)
      expect(card.textContent).to.contain('https://example.com/page')
      const options = screen.getAllByRole('option')
      expect(options.map(o => o.textContent)).to.deep.equal([
        '❯1.Yes',
        '2.No',
      ])
      fireEvent.click(options[1])
      expect(onDecision.firstCall.args[0]).to.deep.equal({
        id: 'c-web',
        accepted: false,
        note: undefined,
      })
    })

    it('shows the permission prompt for a pending mcp__ call', function () {
      renderPrompt()
      expect(screen.getByText('Do you want to proceed?')).to.exist
      expect(screen.getByText('GitHub — create_issue')).to.exist
      expect(screen.getByText('MCP')).to.exist
      expect(screen.getByText('"Bug"')).to.exist
      const options = screen.getAllByRole('option')
      expect(options.map(o => o.textContent)).to.deep.equal([
        '❯1.Yes',
        '2.Yes, and don’t ask again for GitHub — create_issue commands',
        '3.No',
      ])
    })

    it('submits a clicked approval and allows retry after a failure', async function () {
      const onDecision = sinon.stub()
      onDecision.onFirstCall().rejects(new Error('Network error'))
      onDecision.onSecondCall().resolves()
      renderPrompt(onDecision)
      fireEvent.click(screen.getAllByRole('option')[0])
      await waitFor(() => expect(screen.getByRole('alert').textContent).to.contain('Please try again'))
      fireEvent.click(screen.getAllByRole('option')[0])
      expect(onDecision).to.have.been.calledTwice
      expect(onDecision.firstCall.args[0]).to.deep.equal({ id: 'c-mcp', accepted: true, always: false, note: undefined })
    })

    it('allows once on Enter', function () {
      const { onDecision, card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'Enter' })
      expect(onDecision).to.have.been.calledOnceWith({
        id: 'c-mcp',
        accepted: true,
        always: false,
        note: undefined,
      })
    })

    it('allows always from the second option', function () {
      const { onDecision, card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'ArrowDown' })
      fireEvent.keyDown(card, { key: 'Enter' })
      expect(onDecision).to.have.been.calledOnceWith({
        id: 'c-mcp',
        accepted: true,
        always: true,
      })
    })

    it('declines without a note on Esc', function () {
      const { onDecision, card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'Escape' })
      expect(onDecision).to.have.been.calledOnceWith({
        id: 'c-mcp',
        accepted: false,
        note: undefined,
      })
    })

    it('declines with what to do differently after Tab on No', function () {
      const { onDecision, card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'ArrowUp' })
      fireEvent.keyDown(card, { key: 'Tab' })
      const note = screen.getByRole('textbox')
      fireEvent.change(note, { target: { value: 'Use the bug label' } })
      fireEvent.keyDown(note, { key: 'Enter' })
      expect(onDecision).to.have.been.calledOnceWith({
        id: 'c-mcp',
        accepted: false,
        revise: true,
        note: 'Use the bug label',
      })
    })

    it('sends instructions after Tab on Yes without granting permission', function () {
      const { onDecision, card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'Tab' })
      const note = screen.getByRole('textbox')
      fireEvent.change(note, { target: { value: 'Then link it' } })
      fireEvent.keyDown(note, { key: 'Enter' })
      expect(onDecision).to.have.been.calledOnceWith({
        id: 'c-mcp',
        accepted: false,
        revise: true,
        note: 'Then link it',
      })
    })

    it('has nothing to amend on the always option', function () {
      const { card } = renderPrompt()
      fireEvent.keyDown(card, { key: 'ArrowDown' })
      fireEvent.keyDown(card, { key: 'Tab' })
      expect(screen.queryByRole('textbox')).to.equal(null)
    })
  })

  it('leaves past tool activities folded when there is a pending approval', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c-read',
          name: 'read_file',
          args: { path: 'chapter1.tex' },
          result: { content: 'hello' },
        },
      },
      {
        type: 'tool_call',
        call: {
          id: 'c-edit',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        },
      },
    ]

    render(
      <SubresultGroup
        items={items}
        isLive={false}
        pendingApprovalId="c-edit"
        onDecision={sinon.stub()}
      />
    )

    // Header says Read 1 file and is folded (chapter1.tex not visible)
    expect(screen.getByText('Read 1 file')).to.exist
    expect(screen.queryByText('chapter1.tex')).to.equal(null)

    // But the approval card for main.tex is visible directly
    expect(screen.getByText('main.tex')).to.exist
    expect(screen.getByRole('button', { name: /accept/i })).to.exist
  })

  it('keeps activity state unfolded when new activity triggers or items change', function () {
    const initialItems: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
    ]

    const { container, rerender } = render(
      <SubresultGroup
        groupId="group-test-1"
        items={initialItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    const headerBtn = screen.getByRole('button')
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('false')

    // User explicitly unfolds the activity line
    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('true')
    expect(screen.getByText('main.tex')).to.exist

    // AI triggers a new activity (second tool call added while live)
    const updatedItems: any[] = [
      ...initialItems,
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'search_project',
          args: { query: 'theorem' },
          result: { matches: [] },
        },
      },
    ]

    rerender(
      <SubresultGroup
        groupId="group-test-1"
        items={updatedItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // MUST remain unfolded — AI actions never collapse user-unfolded state
    const updatedHeader = container.querySelector(
      '.ai-assist-subresult-group-header'
    )
    expect(updatedHeader?.getAttribute('aria-expanded')).to.equal('true')
    expect(screen.getByText('main.tex')).to.exist
  })

  it('preserves user fold state when explicitly folded by user', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
    ]

    const { container, rerender } = render(
      <SubresultGroup
        groupId="group-test-2"
        items={items}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    const headerBtn = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!

    // Unfold then fold again
    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('true')

    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('false')

    // Remount / new activity arriving
    const updatedItems: any[] = [
      ...items,
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'search_project',
          args: { query: 'theorem' },
          result: { matches: [] },
        },
      },
    ]

    rerender(
      <SubresultGroup
        groupId="group-test-2"
        items={updatedItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // MUST remain folded
    const updatedHeader = container.querySelector(
      '.ai-assist-subresult-group-header'
    )
    expect(updatedHeader?.getAttribute('aria-expanded')).to.equal('false')
  })

  it('appends 2nd activity next to 1st activity without folding activity bar or sub activity lines', function () {
    const initialItems: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
    ]

    const { container, rerender } = render(
      <SubresultGroup
        groupId="group-append-test"
        items={initialItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // User unfolds the activity bar with only 1 activity
    const headerBtn = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!
    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('true')

    // Inside dropdown: 1st activity line is present and folded by default
    const subItemsBefore = container.querySelectorAll('.ai-assist-subresult-item')
    expect(subItemsBefore).to.have.length(1)
    const firstSubToggle = subItemsBefore[0].querySelector('.ai-assist-tool-call-summary')!
    expect(firstSubToggle.getAttribute('aria-expanded')).to.equal('false')

    // User unfolds the 1st sub-activity line
    fireEvent.click(firstSubToggle)
    expect(firstSubToggle.getAttribute('aria-expanded')).to.equal('true')

    // 2nd activity is added in
    const updatedItems: any[] = [
      ...initialItems,
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          result: { status: 'applied' },
        },
      },
    ]

    rerender(
      <SubresultGroup
        groupId="group-append-test"
        items={updatedItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // 1. The activity bar MUST STAY unfolded
    const updatedHeader = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!
    expect(updatedHeader.getAttribute('aria-expanded')).to.equal('true')

    // 2. 2nd activity appends next to 1st activity in dropdown
    const subItemsAfter = container.querySelectorAll('.ai-assist-subresult-item')
    expect(subItemsAfter).to.have.length(2)

    // 3. 1st activity MUST NOT fold — user unfolded it, so it remains unfolded
    const firstSubToggleAfter = subItemsAfter[0].querySelector('.ai-assist-tool-call-summary')!
    expect(firstSubToggleAfter.getAttribute('aria-expanded')).to.equal('true')

    // 4. 2nd activity starts folded (static), user choice to unfold
    const secondSubToggle = subItemsAfter[1].querySelector('.ai-assist-tool-call-summary')!
    expect(secondSubToggle.getAttribute('aria-expanded')).to.equal('false')
  })

  it('keeps activity bar open when next activity is added in-flight without result', function () {
    const initialItems: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
    ]

    const { container, rerender } = render(
      <SubresultGroup
        groupId="group-live-append-test"
        items={initialItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // User unfolds the activity bar
    const headerBtn = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!
    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-expanded')).to.equal('true')

    // Next activity starts in-flight (no result property yet)
    const inFlightItems: any[] = [
      ...initialItems,
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'search_project',
          args: { query: 'theorem' },
        },
      },
    ]

    rerender(
      <SubresultGroup
        groupId="group-live-append-test"
        items={inFlightItems}
        isLive={true}
        onDecision={sinon.stub()}
      />
    )

    // Activity bar MUST REMAIN open and rendered without blinking or folding
    const updatedHeader = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!
    expect(updatedHeader).to.exist
    expect(updatedHeader.getAttribute('aria-expanded')).to.equal('true')

    // In-flight call is appended as 2nd item in dropdown
    const subItems = container.querySelectorAll('.ai-assist-subresult-item')
    expect(subItems).to.have.length(2)
  })

  it('does not inherit expansion across segmented groups (each line persists independently)', function () {
    const { container: c1 } = render(
      <SubresultGroup
        groupId="entryA-subresults-0"
        items={[
          {
            type: 'tool_call',
            call: { id: 'c1', name: 'read_file', args: {}, result: {} },
          },
        ]}
        isLive={false}
        onDecision={sinon.stub()}
      />
    )

    const btn1 = c1.querySelector('.ai-assist-subresult-group-header')!
    fireEvent.click(btn1)
    expect(btn1.getAttribute('aria-expanded')).to.equal('true')

    // A subsequent segment in the same entry (e.g. after model emitted text)
    const { container: c2 } = render(
      <SubresultGroup
        groupId="entryA-subresults-2"
        items={[
          {
            type: 'tool_call',
            call: { id: 'c2', name: 'edit_file', args: {}, result: {} },
          },
        ]}
        isLive={false}
        onDecision={sinon.stub()}
      />
    )

    const btn2 = c2.querySelector('.ai-assist-subresult-group-header')!
    // A different group persists its own folded state
    expect(btn2.getAttribute('aria-expanded')).to.equal('false')
  })

  it('marks header and title as active and renders blooming spinner when group has active tool call', function () {
    const items: any[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          result: { content: 'doc' },
        },
      },
      {
        type: 'tool_call',
        call: {
          id: 'c2',
          name: 'edit_file',
          args: { path: 'main.tex' },
          // in flight, result is undefined
        },
      },
    ]

    const { container } = render(
      <SubresultGroup items={items} isLive={true} onDecision={sinon.stub()} />
    )

    const headerBtn = container.querySelector(
      '.ai-assist-subresult-group-header'
    )!
    expect(headerBtn.classList.contains('is-active')).to.be.true
    expect(headerBtn.querySelector('.ai-assist-activity-dot')).to.exist

    const title = container.querySelector('.ai-assist-subresult-group-title')!
    expect(title.classList.contains('is-active')).to.be.true
    expect(title.textContent).to.contain('Read 1 file')
    expect(title.textContent).to.contain('Edit main.tex')

    // When clicked to expand, verify active tool call item has is-active
    fireEvent.click(headerBtn)
    const itemsDom = container.querySelectorAll('.ai-assist-subresult-item')
    expect(itemsDom).to.have.length(2)
    expect(itemsDom[0].classList.contains('is-active')).to.be.false
    expect(itemsDom[1].classList.contains('is-active')).to.be.true

    const activeToolCall = itemsDom[1].querySelector('.ai-assist-tool-call')!
    expect(activeToolCall.classList.contains('is-active')).to.be.true
    expect(activeToolCall.querySelector('.ai-assist-activity-dot')).to.exist
  })

  it('renders active activity bar when first tool call is in flight with no prior completed tools', function () {
    const items: SubresultItem[] = [
      {
        type: 'tool_call',
        call: {
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
          // in flight, result is undefined
        },
      },
    ]

    const { container } = render(
      <SubresultGroup items={items} isLive={true} onDecision={sinon.stub()} />
    )

    const headerBtn = container.querySelector(
      '.ai-assist-subresult-group-header'
    )
    expect(headerBtn).to.exist
    expect(headerBtn?.classList.contains('is-active')).to.be.true
    expect(headerBtn?.querySelector('.ai-assist-activity-dot')).to.exist

    const title = container.querySelector('.ai-assist-subresult-group-title')!
    expect(title.textContent).to.contain('Read main.tex')
    expect(title.classList.contains('is-active')).to.be.true
  })
})
