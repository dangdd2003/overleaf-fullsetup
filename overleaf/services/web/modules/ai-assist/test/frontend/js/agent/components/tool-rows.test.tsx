import { fireEvent, render, screen } from '@testing-library/react'
import { expect } from 'chai'
import { ToolCallCard } from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-card'
import { ToolCallDetailView } from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-detail'
import { ThinkingBlock } from '../../../../../frontend/js/features/ai-assist/components/agent/thinking-block'

const detail = (name: string, args: any, result: any, isError?: boolean) =>
  render(
    <ToolCallDetailView call={{ id: name, name, args, result, isError }} />
  )

const edit = { path: 'main.tex', oldText: 'a', newText: 'b' }

describe('tool rows', function () {
  it('keeps the folded output of a row and of thinking out of the tab order', function () {
    const { container } = render(
      <>
        <ToolCallCard
          call={{
            id: 'folded',
            name: 'read_file',
            args: { path: 'main.tex' },
            result: { content: 'a\nb', from: 1 },
          }}
        />
        <ThinkingBlock thinking="hm" />
      </>
    )
    const body = container.querySelector('.ai-assist-tool-call-body')!
    const thinking = container.querySelector('.ai-assist-thinking-body')!
    expect(body.hasAttribute('inert')).to.be.true
    expect(thinking.hasAttribute('inert')).to.be.true

    for (const button of container.querySelectorAll('button[aria-expanded]')) {
      fireEvent.click(button)
    }
    expect(body.hasAttribute('inert')).to.be.false
    expect(thinking.hasAttribute('inert')).to.be.false
  })

  it('never shows the text written for the model on a failed edit', function () {
    for (const [status, shown] of [
      ['noMatch', 'Could not find the text to edit in main.tex'],
      ['ambiguous', 'appears more than once in main.tex'],
      ['denied', 'This tool is not available'],
    ]) {
      const view = detail(
        'edit_file',
        edit,
        { status, error: 'Copy the anchor from those exact lines.' },
        true
      )
      const text = screen.getByRole('alert').textContent
      expect(text).to.contain(shown)
      expect(text).not.to.contain('anchor')
      view.unmount()
    }
  })

  it('says a declined change was declined, without the instructions', function () {
    const message =
      'The user declined this change. Do not attempt any further file modifications.'
    for (const [name, args] of [
      ['edit_file', edit],
      ['add_comment', { path: 'main.tex' }],
      ['configure_editor_settings', {}],
    ] as const) {
      const view = detail(name, args, { status: 'rejected', message })
      expect(view.container.textContent).to.contain(
        'You declined this request'
      )
      expect(view.container.textContent).not.to.contain('Do not attempt')
      view.unmount()
    }
  })

  it('says a call was skipped when only an earlier one was declined', function () {
    const { container } = detail('mcp__docs__search', {}, {
      status: 'rejected',
      error: 'Not run: the user declined an earlier tool call in this step.',
    })
    expect(container.textContent).not.to.contain('You declined')
    expect(container.textContent).not.to.contain('in this step.')
    expect(container.querySelector('.ai-assist-tool-detail-note')).to.exist
  })

  it('shows no line number for a declined edit whose line is unknown', function () {
    const unknown = detail('edit_file', edit, { status: 'rejected' })
    expect(unknown.container.querySelector('.diff-line-no')).to.be.null
    expect(unknown.container.querySelector('.diff-gutter-clickable')).to.be.null
    unknown.unmount()

    const known = detail('edit_file', edit, { status: 'rejected', startLine: 16 })
    expect(
      known.container.querySelector('.diff-line-no')?.textContent
    ).to.equal('16')
  })

  it('drops the tool note and instructions of other results', function () {
    const applied = detail('edit_file', edit, {
      status: 'applied',
      note: "Text was located in 'main.tex'.",
    })
    expect(applied.container.textContent).not.to.contain('Text was located')
    applied.unmount()

    const connector = detail(
      'mcp__docs__search',
      {},
      { error: 'docs is signed out. Ask the user to sign in again.' },
      true
    )
    expect(connector.container.textContent).not.to.contain('Ask the user')
    connector.unmount()

    const page = detail(
      'web_fetch',
      { url: 'https://a.org' },
      { error: 'Page blocked. Read another result instead.' },
      true
    )
    expect(page.container.textContent).not.to.contain('Read another result')
  })

  it('renders no rows of a clamped page list below the fold', function () {
    const results = Array.from({ length: 9 }, (_, n) => ({
      url: `https://a.org/${n}`,
      title: `Page ${n}`,
    }))
    const { container } = detail(
      'mcp__docs__search',
      {},
      { result: JSON.stringify(results) }
    )
    const rows = () => container.querySelectorAll('.ai-assist-web-row')
    expect(rows()).to.have.length(6)
    fireEvent.click(container.querySelector('.ai-assist-mcp-more')!)
    expect(rows()).to.have.length(9)
  })
})
