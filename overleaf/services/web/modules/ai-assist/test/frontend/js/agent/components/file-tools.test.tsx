import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen } from '@testing-library/react'
import { SubresultGroup } from '../../../../../frontend/js/features/ai-assist/components/agent/subresult-group'
import { ToolCallCard } from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-card'
import { ToolCallDetailView } from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-detail'
import { EditedCodeBadge } from '../../../../../frontend/js/features/ai-assist/components/agent/edited-code-badge'

const RENAME = {
  toolName: 'rename_symbol' as const,
  symbol: 'label' as const,
  from: 'sec:old',
  to: 'sec:new',
  total: 3,
  files: [
    {
      path: 'main.tex',
      count: 3,
      edits: [
        { line: 4, before: '\\ref{sec:old} <img src=x>', after: '\\ref{sec:new}' },
      ],
    },
  ],
  moreFiles: 2,
  references: [{ path: 'paper.Rmd', line: 9, text: '\\@ref(sec:old)' }],
}

const DELETE = {
  toolName: 'delete_file' as const,
  path: 'old.tex',
  fileKind: 'doc' as const,
  lines: 12,
  losesComments: true,
  references: [{ path: 'main.tex', line: 7, text: '\\input{old}' }],
}

function renderApproval(name: string, file: any, onDecision = sinon.spy()) {
  const view = render(
    <SubresultGroup
      items={[{ type: 'tool_call', call: { id: 'f1', name, args: {} } }]}
      pendingApprovalId="f1"
      approvalContext={
        file ? { callId: 'f1', kind: 'file', file } : { callId: 'f1' }
      }
      onDecision={onDecision}
    />
  )
  return { ...view, onDecision }
}

describe('file operation tools', function () {
  describe('approval card', function () {
    it('shows a rename with its changed lines as text', function () {
      const { container } = renderApproval('rename_symbol', RENAME)

      screen.getByText('Rename this label?')
      screen.getByText('sec:old → sec:new')
      screen.getByText('main.tex')
      screen.getByText('Lines that still use the old name:')
      screen.getByText('\\@ref(sec:old)')
      expect(container.querySelector('.diff-del')?.textContent).to.contain(
        '<img src=x>'
      )
      expect(container.querySelector('img')).to.not.exist
      expect(container.textContent).to.contain('2 more')
    })

    it('shows where a file moves and which lines still name it', function () {
      const { container } = renderApproval('move_file', {
        toolName: 'move_file',
        path: 'a.tex',
        newPath: 'parts/a.tex',
        fileKind: 'doc',
        runsCode: false,
        references: [{ path: 'main.tex', line: 2, text: '\\input{a}' }],
      })

      screen.getByText('Move this file?')
      expect(container.textContent).to.contain('a.tex → parts/a.tex')
      screen.getByText('main.tex:2')
      screen.getByText('\\input{a}')
    })

    it('warns about a delete and has no way to always allow it', function () {
      const { onDecision } = renderApproval('delete_file', DELETE)

      screen.getByText('Delete this file?')
      screen.getByText('You can bring it back with rewind or project history.')
      screen.getByRole('alert')
      expect(
        screen.getAllByRole('button').map(button => button.textContent)
      ).to.include.members(['Reject', 'Accept'])
      expect(screen.queryByRole('button', { name: /always|all/i })).to.not.exist

      fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
      sinon.assert.calledOnceWithExactly(onDecision, {
        accepted: true,
        id: 'f1',
      })
    })

    it('does not crash on missing or unknown payload fields', function () {
      for (const name of ['rename_symbol', 'move_file', 'delete_file']) {
        const bare = renderApproval(name, undefined)
        screen.getByRole('button', { name: 'Reject' })
        bare.unmount()
        const odd = renderApproval(name, {
          toolName: name,
          files: [null, { edits: 'no' }],
          references: 'no',
          extra: {},
        })
        screen.getByRole('button', { name: 'Reject' })
        odd.unmount()
      }
    })
  })

  describe('finished calls', function () {
    const row = (name: string, args: object, result?: object) =>
      render(<ToolCallCard call={{ id: name, name, args, result }} />)

    it('labels running, done, declined and drifted calls', function () {
      const move = { path: 'a.tex', newPath: 'b.tex' }
      row('move_file', move).unmount()
      let view = row('move_file', move, {
        status: 'moved',
        from: 'a.tex',
        path: 'b.tex',
        references: [],
      })
      screen.getByText('Moved file')
      expect(view.container.querySelector('.ai-assist-file-link')?.textContent).to.equal('b.tex')
      view.unmount()

      view = row('delete_file', { path: 'a.tex' }, {
        status: 'deleted',
        path: 'a.tex',
        references: [],
      })
      screen.getByText('Deleted file')
      expect(view.container.querySelector('.ai-assist-file-link')).to.not.exist
      view.unmount()

      view = row('delete_file', { path: 'a.tex' }, { status: 'rejected', error: 'no' })
      screen.getByText('Deletion rejected')
      view.unmount()

      row('rename_symbol', { from: 'a', to: 'b' }, { status: 'drifted', error: 'changed' })
      screen.getByText('Renamed symbol (failed)')
      screen.getByText('a → b')
    })

    it('explains file failures without showing instructions for the model', function () {
      for (const [name, status, error, expected] of [
        [
          'move_file',
          'drifted',
          'Look at the files again and make a new call.',
          'The project changed after review. No changes were applied.',
        ],
        [
          'delete_file',
          'error',
          'Cannot save a restorable checkpoint. No file was changed; check checkpoint storage and try again.',
          'Could not save a restore point.',
        ],
        [
          'edit_file',
          'error',
          'Cannot save a restorable checkpoint. No file was changed; check checkpoint storage and document access, then try again.',
          'Check the checkpoint storage and document access, then try again.',
        ],
        [
          'create_file',
          'error',
          'Cannot save a restorable checkpoint. No file was changed; start a new chat or check checkpoint storage and try again.',
          'Start a new chat or check the checkpoint storage and try again.',
        ],
        [
          'search_library',
          'denied',
          'The user has no Library of references on this site. Do not search it again.',
          'The reference library is unavailable for this account.',
        ],
        [
          'search_library',
          'error',
          "Parameter 'query' is required.",
          'The library search needs a search term.',
        ],
        [
          'rename_symbol',
          'error',
          'Renaming symbols is turned off for this account. Edit each use of the name instead.',
          'Symbol renaming is disabled for this account.',
        ],
        [
          'rename_symbol',
          'error',
          'The new name is the same as the old one.',
          'The new name is the same as the current name.',
        ],
        [
          'edit_file',
          'error',
          'That edit would put new text after \\end{document} in parts/a.tex, where LaTeX ignores it. Insert it before the \\end{document} line.',
          'LaTeX ignores text after \\end{document} in parts/a.tex.',
        ],
        [
          'add_review',
          'error',
          'That edit puts Markdown text inside a code chunk of notes.Rmd. The chunk closes on line 17: insert the text after that closing fence, from line 18, not before it.',
          'inside a code block in notes.Rmd. Insert it after the block ends on line 17.',
        ],
        [
          'edit_file',
          'error',
          'newText still has the line numbers of the context (the line "4: title"). The "N: " before a line is not part of the file: send the text again without them.',
          'Example: 4: title',
        ],
        [
          'delete_file',
          'error',
          'assets/old.png could not be brought back, so it was not deleted.',
          'assets/old.png was not deleted because it could not be restored.',
        ],
        [
          'move_file',
          'error',
          'parts/a.tex was only moved in part. Look up where it is with list_files and tell the user.',
          'The move of parts/a.tex was only partly completed.',
        ],
        [
          'move_file',
          'error',
          'Refs.bib exists and differs from refs.bib only in its spelling. Choose another path.',
          'Refs.bib already exists and differs from refs.bib only in spelling.',
        ],
        [
          'rename_symbol',
          'error',
          'The storage of the project did not answer. Nothing was changed. Try once more; if it fails again, stop and tell the user.',
          'Nothing was changed. Try once more. If it fails again, stop.',
        ],
        [
          'edit_file',
          'error',
          "parts/a.tex cannot be changed: the editor holds an older copy of it than the server's storage, so a change could not be saved, or would replace newer text. Nothing was changed. Do not try to change this file again. Tell the user to stop editing it and to contact the administrator of the site.",
          'Stop editing parts/a.tex and contact the site administrator.',
        ],
        [
          'add_review',
          'error',
          'The change is in intro.typ, but the server could not save it to storage. Do not make it again. Stop changing this file, and tell the user that the last change is not saved yet.',
          'The change is visible in intro.typ, but the server has not saved it.',
        ],
        [
          'move_file',
          'error',
          'The server could not complete this call (HTTP 503). If this call changes a file or a comment, look at it again before you retry, as the change may have been made.',
          'The server could not complete the request (HTTP 503).',
        ],
        [
          'add_comment',
          'error',
          'The server did not answer in time. If this call changes a file or a comment, look at it again before you retry, as the change may have been made.',
          'check it before retrying. The change may already have been applied.',
        ],
        ['rename_symbol', 'error', 'Unexpected diagnostic', 'The tool execution failed.'],
      ]) {
        const view = render(
          <ToolCallDetailView
            call={{ id: name, name, args: {}, result: { status, error } }}
          />
        )
        expect(screen.getByRole('alert').textContent).to.contain(expected)
        view.unmount()
      }
    })

    it('keeps the symbol, locations and remaining count for manual renames', function () {
      const error =
        'sec:old is only in files that rename_symbol does not change. Change these lines with edit_file: a.md:3, b.md:7, and 2 more.'
      render(
        <ToolCallDetailView
          call={{
            id: 'r',
            name: 'rename_symbol',
            args: { from: 'sec:old', to: 'sec:new' },
            result: { status: 'error', error },
          }}
        />
      )
      const message = screen.getByRole('alert').textContent
      expect(message).to.contain('sec:old')
      expect(message).to.contain('Edit these lines manually: a.md:3, b.md:7')
      expect(message).to.contain('+2 more')
      expect(message).not.to.contain('edit_file')
    })

    it('does not link lines of a deleted file', function () {
      const { container } = render(
        <ToolCallDetailView
          call={{
            id: 'd',
            name: 'delete_file',
            args: { path: 'a.tex' },
            result: {
              status: 'deleted',
              path: 'a.tex',
              references: [
                { path: 'a.tex', line: 1, text: 'self' },
                { path: 'main.tex', line: 2, text: '\\input{a}' },
              ],
              moreReferences: 4,
            },
          }}
        />
      )
      const links = [...container.querySelectorAll('.ai-assist-file-link')]
      expect(links.map(link => link.textContent)).to.deep.equal(['main.tex:2'])
      expect(container.textContent).to.contain('4 more')
    })

    it('lists library results', function () {
      render(
        <ToolCallDetailView
          call={{
            id: 's',
            name: 'search_library',
            args: { query: 'graphs' },
            result: {
              status: 'ok',
              query: 'graphs',
              total: 1,
              results: [
                { key: 'doe20', title: 'On graphs', authors: ['J. Doe'], year: 2020 },
                null,
              ],
            },
          }}
        />
      )
      screen.getByText('doe20')
      screen.getByText('J. Doe · 2020')
    })
  })

  describe('edited code badge', function () {
    const edit = (id: string, path: string) => ({
      id,
      name: 'edit_file',
      args: { path, oldText: 'a', newText: 'b' },
      result: { status: 'applied', path },
    })
    const badge = (toolCalls: any[]) =>
      render(
        <EditedCodeBadge
          entry={{ id: 'a1', role: 'assistant', text: '', toolCalls }}
        />
      )

    it('follows a move and drops a deleted file', function () {
      badge([
        edit('1', 'a.tex'),
        edit('2', 'gone.tex'),
        {
          id: '3',
          name: 'move_file',
          args: {},
          result: { status: 'moved', from: 'a.tex', path: 'b.tex' },
        },
        {
          id: '4',
          name: 'delete_file',
          args: {},
          result: { status: 'deleted', path: 'gone.tex' },
        },
      ])
      screen.getByRole('button', { name: 'View edited code in b.tex' })
    })

    it('counts the files a rename changed, and hides when none is left', function () {
      const rename = {
        id: '1',
        name: 'rename_symbol',
        args: { from: 'a', to: 'b' },
        result: { status: 'renamed', files: [{ path: 'main.tex', count: 1 }] },
      }
      const view = badge([rename])
      screen.getByRole('button', { name: 'View edited code in main.tex' })
      view.unmount()

      badge([
        rename,
        {
          id: '2',
          name: 'delete_file',
          args: {},
          result: { status: 'deleted', path: 'main.tex' },
        },
      ])
      expect(screen.queryByRole('button')).to.not.exist
    })
  })
})
