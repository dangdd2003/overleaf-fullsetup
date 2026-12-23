import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  SubresultGroup,
  formatSubresultsSummary,
} from '../../../../../frontend/js/features/ai-assist/components/agent/subresult-group'
import { ToolCallDetailView } from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-detail'

const PLACE = {
  threadId: 't1',
  path: 'main.tex',
  startLine: 3,
  endLine: 3,
  text: 'three',
}

function detail(name: string, result: any, args: any = {}) {
  return render(<ToolCallDetailView call={{ id: '1', name, args, result }} />)
    .container
}

describe('collaborator tools', function () {
  it('asks about a reply with the thread it goes to, and sends the decision', function () {
    const onDecision = sinon.stub()
    render(
      <SubresultGroup
        items={
          [
            {
              type: 'tool_call',
              call: {
                id: 'c1',
                name: 'reply_comment',
                args: { threadId: 't1', comment: 'Done' },
              },
            },
          ] as any
        }
        isLive
        pendingApprovalId="c1"
        approvalContext={{
          callId: 'c1',
          kind: 'comment',
          comment: {
            toolName: 'reply_comment',
            ...PLACE,
            messages: [{ author: 'Ann', content: 'Why?', time: '' }],
            comment: 'Done',
          },
        }}
        onDecision={onDecision}
      />
    )
    expect(screen.getByText('Post this reply?')).to.exist
    expect(screen.getByText('Why?')).to.exist
    expect(screen.getByText('Done')).to.exist
    fireEvent.click(screen.getByRole('button', { name: /accept/i }))
    expect(onDecision.calledOnceWith({ id: 'c1', accepted: true })).to.equal(
      true
    )
  })

  it('counts the calls of the group in the summary line', function () {
    // More than two kinds of action become a plain count
    for (const [names, summary] of [
      [
        ['list_comments', 'add_comment', 'resolve_comment'],
        'Read comments, updated comments (2)',
      ],
      [
        ['list_reviews', 'add_review'],
        'Read tracked changes, suggested changes',
      ],
      [['list_history', 'get_history_diff'], 'Checked history'],
    ] as const) {
      const items = names.map(name => ({
        type: 'tool_call',
        call: { name, args: {} },
      }))
      expect(formatSubresultsSummary(items as any, false).title).to.equal(
        summary
      )
    }
  })

  it('shows threads and tracked changes with their authors', function () {
    const comments = detail('list_comments', {
      comments: [
        {
          ...PLACE,
          messages: [
            { author: 'Ann', content: 'Why?', time: '2026-12-22 20:15' },
          ],
        },
      ],
      total: 1,
    })
    expect(comments.textContent).to.contain('“three”')
    expect(comments.textContent).to.contain('Ann 2026-12-22 20:15: Why?')

    const reviews = detail('list_reviews', {
      reviews: [
        { ...PLACE, type: 'added', author: 'Bo', time: '2026-12-22 20:15' },
      ],
      total: 1,
    })
    expect(reviews.textContent).to.contain('Bo · 2026-12-22 20:15')
    expect(detail('list_comments', { comments: [] }).textContent).to.contain(
      'No open comments.'
    )
  })

  it('shows a suggested change as a diff', function () {
    const container = detail(
      'add_review',
      { status: 'suggested', path: 'main.tex', startLine: 3, endLine: 3 },
      { path: 'main.tex', oldText: 'three', newText: 'THREE' }
    )
    expect(container.querySelector('.diff-del')?.textContent).to.contain(
      'three'
    )
    expect(container.querySelector('.diff-ins')?.textContent).to.contain(
      'THREE'
    )
  })

  it('shows history by file, by stretch, and how far back it was read', function () {
    const row = {
      changes: ['edited'],
      authors: ['Ann', 'Bo'],
      fromVersion: 3,
      toVersion: 7,
    }
    const files = detail('list_history', {
      from: null,
      to: '2026-12-23 09:00',
      files: [{ ...row, path: 'main.tex', lastTime: '2026-12-22 21:00' }],
      readBackTo: '2026-12-01 08:00',
    })
    expect(files.textContent).to.contain('main.tex')
    expect(files.textContent).to.contain('Ann, Bo')
    expect(files.textContent).to.contain('versions 3 to 7')
    expect(files.textContent).to.contain('Read back to 2026-12-01 08:00 only.')

    const sessions = detail('list_history', {
      path: 'main.tex',
      from: null,
      to: '2026-12-23 09:00',
      sessions: [
        { ...row, start: '2026-12-22 20:00', end: '2026-12-22 21:00' },
      ],
    })
    expect(sessions.textContent).to.contain(
      '2026-12-22 20:00 – 2026-12-22 21:00'
    )
  })

  it('shows a history diff, or the map of a long one', function () {
    const versions = { path: 'main.tex', fromVersion: 3, toVersion: 7 }
    const diff = detail('get_history_diff', {
      ...versions,
      changes: [
        {
          type: 'added',
          startLine: 2,
          endLine: 2,
          text: 'new text',
          authors: ['Ann'],
        },
      ],
    })
    expect(diff.querySelector('.diff-ins')?.textContent).to.contain('new text')
    expect(diff.textContent).to.contain('Ann')

    const map = detail('get_history_diff', {
      ...versions,
      ranges: [
        {
          startLine: 1,
          endLine: 90,
          addedChars: 5000,
          deletedChars: 20,
          authors: ['Bo'],
        },
      ],
    })
    expect(map.textContent).to.contain('+5000 −20 · Bo')
  })
})
