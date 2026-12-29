import { expect } from 'chai'
import { renderEnvelope } from '../../../../frontend/js/features/ai-assist/agent/context/project-context'
import { getPackagesTool } from '../../../../frontend/js/features/ai-assist/agent/tools/get-packages'
import { getOutlineTool } from '../../../../frontend/js/features/ai-assist/agent/tools/get-outline'

function envelope(paths: string[], open: string) {
  return renderEnvelope({
    snapshot: {
      rootDocPath: null,
      files: paths.map(path => ({ path, type: 'doc' })) as any,
      openFile: { path: open, cursorLine: 2 },
      selection: null,
      compile: null,
    },
    attachments: [],
    turn: 1,
    previous: null,
  }).text
}

describe('envelope and tool text for other file formats', function () {
  it('marks Markdown and code files', function () {
    const text = envelope(['a.md', 'b.py'], 'a.md')
    expect(text).to.include('<files tex="0" md="1" bib="0" other="1">')
    expect(text).to.include('a.md [md]')
    expect(text).to.include(
      '<open-file format="markdown">a.md, cursor line 2</open-file>'
    )
    expect(envelope(['b.py'], 'b.py')).to.include(
      '<open-file format="code" lang="Python">b.py, cursor line 2</open-file>'
    )
  })

  it('leaves a LaTeX project as it was', function () {
    const text = envelope(['main.tex'], 'main.tex')
    expect(text).to.include('<files tex="1" bib="0" other="0">')
    expect(text).to.include('<open-file>main.tex, cursor line 2</open-file>')
  })

  it('renders Typst packages and Markdown child documents', function () {
    expect(
      getPackagesTool.render!({
        documentClass: null,
        compiler: 'pdflatex',
        packages: [{ name: 'cetz', version: '0.2.0', path: 'a.typ', line: 1 }],
      })
    ).to.equal('cetz 0.2.0  (a.typ:1)')
    expect(
      getOutlineTool.render!({
        documentClass: null,
        sections: [{ path: 'a.Rmd', line: 1, level: 1, title: 'A' }],
        includes: [{ from: 'a.Rmd', line: 3, to: 'b.Rmd', resolved: true }],
        notes: [],
      })
    ).to.equal('    a.Rmd:1 A\nchild a.Rmd:3 -> b.Rmd')
  })
})
