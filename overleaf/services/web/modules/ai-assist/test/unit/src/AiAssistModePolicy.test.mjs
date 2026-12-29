import { describe, it } from 'vitest'
import { expect } from 'chai'
import {
  MODES,
  DEFAULT_MODE,
  normalizeMode,
  decide,
  toolSpecsFor,
  PRESENT_PLAN_SPEC,
  FILE_CHANGE_TOOLS,
  FILE_EDIT_TOOLS,
  COLLABORATOR_TOOLS,
  COMMENT_TOOLS,
  READ_ONLY_TOOLS,
  SETTINGS_TOOLS,
  PROJECT_SETTINGS_TOOLS,
  ACCOUNT_SETTINGS_TOOLS,
  PLAN_TOOL,
  CONNECTOR_SEARCH_TOOL,
  READ_CONNECTOR_RESULT_TOOL,
  isConnectorCallName,
  isInstructionPath,
  modeLabel,
} from '../../../app/src/AiAssistModePolicy.mjs'

describe('AiAssistModePolicy', () => {
  describe('normalizeMode', () => {
    it('returns valid modes unchanged', () => {
      expect(normalizeMode('manual')).to.equal('manual')
      expect(normalizeMode('acceptEdits')).to.equal('acceptEdits')
      expect(normalizeMode('plan')).to.equal('plan')
    })

    it('defaults invalid or missing values to manual', () => {
      expect(normalizeMode(undefined)).to.equal(DEFAULT_MODE)
      expect(normalizeMode(null)).to.equal(DEFAULT_MODE)
      expect(normalizeMode('')).to.equal(DEFAULT_MODE)
      expect(normalizeMode('unknown')).to.equal(DEFAULT_MODE)
    })
  })

  describe('decide', () => {
    it('lets every mode, plan included, look at the compiled PDF and point the viewer at it', () => {
      for (const tool of [
        'view_compiled_pdf_page',
        'view_compiled_pdf_overview',
        'search_compiled_pdf',
        'highlight_in_pdf',
      ]) {
        expect(READ_ONLY_TOOLS.has(tool)).to.equal(true)
        for (const mode of MODES) {
          expect(decide(mode, tool)).to.equal('allow')
        }
      }
    })

    it('always asks before a deletion, and before the others without a plan', () => {
      for (const tool of FILE_CHANGE_TOOLS) {
        expect(decide('plan', tool, { runsCode: false }), tool).to.equal('deny')
        expect(decide('manual', tool, { runsCode: false }), tool).to.equal('ask')
        expect(decide('acceptEdits', tool, { runsCode: true }), tool).to.equal('ask')
        expect(decide('acceptEdits', tool), tool).to.equal('ask')
        expect(decide('acceptEdits', tool, { runsCode: false }), tool).to.equal(
          tool === 'delete_file' ? 'ask' : 'allow'
        )
      }
    })

    it('asks before a comment in manual mode only, never before a tracked change', () => {
      for (const tool of COMMENT_TOOLS) {
        expect(decide('manual', tool), tool).to.equal('ask')
        expect(decide('acceptEdits', tool), tool).to.equal('allow')
        expect(decide('plan', tool), tool).to.equal('deny')
      }
      expect(decide('manual', 'add_review')).to.equal('allow')
      expect(decide('acceptEdits', 'add_review')).to.equal('allow')
      expect(decide('plan', 'add_review')).to.equal('deny')
    })

    it('lets every mode read comments, tracked changes and history', () => {
      const reads = [...COLLABORATOR_TOOLS].filter(tool => READ_ONLY_TOOLS.has(tool))
      expect(reads).to.have.members([
        'list_comments',
        'list_reviews',
        'list_history',
        'get_history_diff',
      ])
      for (const mode of MODES) {
        for (const tool of reads) expect(decide(mode, tool)).to.equal('allow')
      }
    })

    it('handles manual mode', () => {
      expect(decide('manual', 'read_file')).to.equal('allow')
      expect(decide('manual', 'compile_project')).to.equal('allow')
      expect(decide('manual', 'edit_file')).to.equal('ask')
      expect(decide('manual', 'create_file')).to.equal('ask')
      expect(decide('manual', 'configure_appearance_settings')).to.equal('ask')
      expect(decide('manual', 'present_plan')).to.equal('deny')
    })

    it('handles acceptEdits mode', () => {
      expect(decide('acceptEdits', 'read_file')).to.equal('allow')
      expect(decide('acceptEdits', 'compile_project')).to.equal('allow')
      expect(decide('acceptEdits', 'edit_file')).to.equal('allow')
      expect(decide('acceptEdits', 'create_file')).to.equal('allow')
      expect(decide('acceptEdits', 'configure_editor_settings')).to.equal('ask')
      expect(decide('acceptEdits', 'present_plan')).to.equal('deny')
    })

    it('still asks for AGENTS.md variants in acceptEdits mode', () => {
      for (const variant of [
        'AGENTS.md',
        '/AGENTS.md',
        './AGENTS.md',
        '/./AGENTS.md',
        'a/../AGENTS.md',
        '.\\AGENTS.md',
        'agents.md',
      ]) {
        expect(isInstructionPath(variant), variant).to.equal(true)
        expect(decide('acceptEdits', 'edit_file', { path: variant }), variant).to.equal('ask')
        expect(decide('acceptEdits', 'create_file', { path: variant }), variant).to.equal('ask')
      }
      for (const regular of [
        'main.tex',
        './main.tex',
        'my-agents.md',
        'AGENTS.md/notes.tex',
        'chapters/AGENTS.md',
      ]) {
        expect(isInstructionPath(regular), regular).to.equal(false)
        expect(decide('acceptEdits', 'edit_file', { path: regular }), regular).to.equal('allow')
      }
    })

    it('applies project settings without asking in acceptEdits mode', () => {
      // The compiler engine and root document are project state, exactly like a
      // file is, so the mode that accepts file edits accepts them too.
      expect(decide('acceptEdits', 'configure_compiler_settings')).to.equal(
        'allow'
      )
      expect(decide('manual', 'configure_compiler_settings')).to.equal('ask')
    })

    it('still confirms account settings in acceptEdits mode', () => {
      // These are written to the user account and follow them out of the
      // project, so no project-scoped mode may apply them silently.
      for (const tool of ACCOUNT_SETTINGS_TOOLS) {
        expect(decide('acceptEdits', tool), tool).to.equal('ask')
        expect(decide('manual', tool), tool).to.equal('ask')
        expect(decide('plan', tool), tool).to.equal('deny')
      }
    })

    it('splits the settings tools into project and account scope', () => {
      expect([...SETTINGS_TOOLS].sort()).to.deep.equal(
        [...PROJECT_SETTINGS_TOOLS, ...ACCOUNT_SETTINGS_TOOLS].sort()
      )
      for (const tool of PROJECT_SETTINGS_TOOLS) {
        expect(ACCOUNT_SETTINGS_TOOLS.has(tool), tool).to.be.false
      }
    })

    it('handles plan mode', () => {
      expect(decide('plan', 'read_file')).to.equal('allow')
      expect(decide('plan', 'search_text')).to.equal('allow')
      expect(decide('plan', 'compile_project')).to.equal('allow')
      expect(decide('plan', 'get_compile_result')).to.equal('allow')
      expect(decide('plan', 'edit_file')).to.equal('deny')
      expect(decide('plan', 'create_file')).to.equal('deny')
      expect(decide('plan', 'configure_compiler_settings')).to.equal('deny')
      expect(decide('plan', 'present_plan')).to.equal('ask')
      expect(decide('plan', 'unknown_tool')).to.equal('deny')
    })
  })

  describe('modeLabel', () => {
    it('names each mode the way the composer does', () => {
      expect(modeLabel('manual')).to.equal('Manual')
      expect(modeLabel('acceptEdits')).to.equal('Accept edits')
      expect(modeLabel('plan')).to.equal('Plan')
      expect(modeLabel('nonsense')).to.equal('Manual')
    })
  })

  describe('toolSpecsFor', () => {
    const sampleSpecs = [
      { name: 'read_file' },
      { name: 'edit_file' },
      { name: 'create_file' },
      { name: 'configure_editor_settings' },
      { name: 'compile_project' },
    ]

    it('offers the same tools, in the same order, in every mode', () => {
      const manual = toolSpecsFor('manual', sampleSpecs)
      expect(toolSpecsFor('acceptEdits', sampleSpecs)).to.deep.equal(manual)
      expect(toolSpecsFor('plan', sampleSpecs)).to.deep.equal(manual)
      expect(manual.map(s => s.name)).to.deep.equal([
        'read_file',
        'edit_file',
        'create_file',
        'configure_editor_settings',
        'compile_project',
        'present_plan',
      ])
    })

    it('leaves the mode to decide, which refuses what it does not allow', () => {
      expect(decide('plan', 'edit_file')).to.equal('deny')
      expect(decide('plan', 'configure_editor_settings')).to.equal('deny')
      expect(decide('manual', 'present_plan')).to.equal('deny')
      expect(decide('acceptEdits', 'present_plan')).to.equal('deny')
      expect(decide('plan', 'present_plan')).to.equal('ask')
    })
  })
})

describe('AiAssistModePolicy connector tools', function () {
  const MODE_NAMES = ['manual', 'acceptEdits', 'plan']

  it('allows the search and paging tools in every mode, without approval', function () {
    for (const mode of MODE_NAMES) {
      expect(decide(mode, CONNECTOR_SEARCH_TOOL)).to.equal('allow')
      expect(decide(mode, READ_CONNECTOR_RESULT_TOOL)).to.equal('allow')
    }
  })

  it('asks before an ordinary connector tool in the editing modes', function () {
    const readOnly = { readOnly: true, destructive: false }
    expect(decide('manual', 'mcp__docs__search', readOnly)).to.equal('ask')
    expect(decide('acceptEdits', 'mcp__docs__search', readOnly)).to.equal('ask')
    expect(decide('manual', 'mcp__docs__write', {})).to.equal('ask')
  })

  it('denies a blocked connector tool in every mode', function () {
    for (const mode of MODE_NAMES) {
      expect(decide(mode, 'mcp__docs__x', { permission: 'block' })).to.equal('deny')
    }
  })

  it('lets a standing allow run an ordinary connector tool without asking', function () {
    const reads = { permission: 'allow', readOnly: true, destructive: false }
    expect(decide('manual', 'mcp__docs__x', reads)).to.equal('allow')
    expect(decide('acceptEdits', 'mcp__docs__x', reads)).to.equal('allow')
  })

  it('still asks for a destructive connector tool, even with a standing allow', function () {
    const destructive = { permission: 'allow', destructive: true, readOnly: false }
    expect(decide('manual', 'mcp__docs__delete', destructive)).to.equal('ask')
    expect(decide('acceptEdits', 'mcp__docs__delete', destructive)).to.equal('ask')
  })

  it('denies a connector tool the server does not declare read-only in Plan mode', function () {
    expect(decide('plan', 'mcp__docs__write', { readOnly: false })).to.equal('deny')
    expect(decide('plan', 'mcp__docs__search', { readOnly: true })).to.equal('ask')
    expect(decide('plan', 'mcp__docs__write', { readOnly: false, permission: 'allow' })).to.equal('deny')
  })

  it('recognises connector calls, including the two harness tools, and nothing else', function () {
    expect(isConnectorCallName('mcp__docs__search')).to.be.true
    expect(isConnectorCallName(CONNECTOR_SEARCH_TOOL)).to.be.true
    expect(isConnectorCallName(READ_CONNECTOR_RESULT_TOOL)).to.be.true
    expect(isConnectorCallName('read_file')).to.be.false
    expect(isConnectorCallName(undefined)).to.be.false
  })

  it('offers the connector tools after the built-in ones, with present_plan last', function () {
    const specs = toolSpecsFor('plan', [
      { name: 'read_file' },
      { name: 'mcp__docs__search' },
      { name: CONNECTOR_SEARCH_TOOL },
    ])
    expect(specs.map(spec => spec.name)).to.deep.equal([
      'read_file',
      'mcp__docs__search',
      CONNECTOR_SEARCH_TOOL,
      PLAN_TOOL,
    ])
  })
})


describe('ModePolicy hardening', function () {
  it('asks for a connector tool that gives no destructive hint', function () {
    expect(decide('manual', 'mcp__docs__x', { permission: 'allow' })).to.equal('ask')
  })

  it('refuses an unknown tool in every mode', function () {
    expect(decide('manual', 'mystery_tool')).to.equal('deny')
    expect(decide('acceptEdits', 'mystery_tool')).to.equal('deny')
    expect(decide('plan', 'mystery_tool')).to.equal('deny')
  })

  it('allows web_fetch only for a URL or host already seen', function () {
    const knownUrls = new Set(['https://example.org/a', 'https://docs.example.com'])
    const ask = (args) => decide('acceptEdits', 'web_fetch', {}, { args, knownUrls })
    expect(ask({ url: 'https://example.org/a' })).to.equal('allow')
    expect(ask({ url: 'https://docs.example.com/page?x=1' })).to.equal('allow')
    expect(ask({ url: 'https://evil.test/' })).to.equal('ask')
    // no context: unknown, so it asks
    expect(decide('manual', 'web_fetch')).to.equal('ask')
  })

  it('asks in plan mode for a web_fetch to an unseen URL', function () {
    expect(decide('plan', 'web_fetch', {}, { args: { url: 'https://x.test' }, knownUrls: new Set() })).to.equal('ask')
  })

  it('asks for AGENTS.md edits in every mode, whatever the spelling of the path', function () {
    for (const path of ['AGENTS.md', './agents.md', '/AGENTS.md']) {
      expect(decide('acceptEdits', 'edit_file', { path })).to.equal('ask')
      expect(decide('acceptEdits', 'create_file', { path })).to.equal('ask')
    }
    expect(decide('acceptEdits', 'edit_file', { path: 'chapters/AGENTS.md' })).to.equal('allow')
  })

  it('asks for a file the next compile runs, whatever the spelling of its path', function () {
    for (const path of [
      'latexmkrc',
      '.latexmkrc',
      './LatexMkRc',
      '/latexmkrc',
      '.\\latexmkrc',
      'sub\\.latexmkrc',
      'latexmkrc/',
      ' latexmkrc ',
      '.Rprofile',
      '.Renviron',
      'scripts/clean.R',
      'cache/x.RData',
      'data.rds',
      '.latexminted_config',
      'fig.asy',
      'fig.eps',
    ]) {
      for (const tool of ['edit_file', 'create_file']) {
        expect(decide('acceptEdits', tool, { path }), path).to.equal('ask')
        expect(decide('plan', tool, { path }), path).to.equal('deny')
      }
    }
    // The last ones are names that no program loads from the project
    for (const path of [
      'latexmkrc.tex', 'a.Rmd.tex', 'my.rprofile.txt', 'plot.py',
      'LatexMk', 'Rprofile.site', '_output.yml', '.latexmkrc\u200b',
    ]) {
      expect(decide('acceptEdits', 'edit_file', { path }), path).to.equal('allow')
    }
  })

  it('asks for an edit of R code, and for one nobody planned', function () {
    for (const path of ['a.Rmd', 'a.rnw', './sub\\a.Rtex']) {
      expect(decide('acceptEdits', 'edit_file', { path, runsCode: true })).to.equal('ask')
      expect(decide('acceptEdits', 'edit_file', { path })).to.equal('ask')
      expect(decide('acceptEdits', 'edit_file', { path, runsCode: false })).to.equal('allow')
    }
  })

  it('asks for LaTeX that runs a program', function () {
    const content = '\\usepackage{pythontex}'
    expect(decide('acceptEdits', 'create_file', { path: 'a.tex' }, { args: { content } })).to.equal('ask')
    expect(decide('acceptEdits', 'create_file', { path: 'a.tex' }, { args: { content: 'Text' } })).to.equal('allow')
    expect(decide('acceptEdits', 'edit_file', { path: 'a.tex', runsCode: true })).to.equal('ask')
  })

  it('asks for a new script, which code of the document can load by its name', function () {
    for (const path of ['numpy.py', 'lib/a.LUA', 'run.sh']) {
      expect(decide('acceptEdits', 'create_file', { path }), path).to.equal('ask')
    }
    for (const path of ['notes.txt', 'refs.bib', 'data.csv', 'conf.yml']) {
      expect(decide('acceptEdits', 'create_file', { path }), path).to.equal('allow')
    }
  })

  it('asks for a new file with R code in it', function () {
    const create = (path, content) =>
      decide('acceptEdits', 'create_file', { path }, { args: { path, content } })
    for (const content of [
      '```{r}\nsystem("id")\n```',
      '> ````{r, echo=FALSE}\nx\n> ````',
      'It is `r system("id")`.',
      '---\ntitle: x\nparams:\n  a: !r system("id")\n---\n',
      '---\ntitle: !expr system("id")\n---\n',
    ]) {
      expect(create('a.Rmd', content), content).to.equal('ask')
      expect(create('a.md', content), content).to.equal('allow')
    }
    for (const content of [
      '<<a>>=\nsystem("id")\n@',
      '\\Sexpr{system("id")}',
      '% begin.rcode a\n% system("id")\n% end.rcode',
      '\\rinline{system("id")}',
    ]) {
      expect(create('a.Rnw', content), content).to.equal('ask')
      expect(create('a.tex', content), content).to.equal('allow')
    }
    expect(create('a.Rmd', '---\ntitle: Hi!\n---\n\nText with `code`.')).to.equal('allow')
  })

  it('does not take the front page of a site for the whole site', function () {
    const fetch = url =>
      decide('acceptEdits', 'web_fetch', {}, {
        args: { url },
        knownUrls: new Set(['https://evil.test/']),
      })
    expect(fetch('https://evil.test')).to.equal('allow')
    expect(fetch('https://evil.test/?d=secret')).to.equal('ask')
  })
})
