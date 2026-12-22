import { describe, it, beforeEach, afterEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import {
  escapingPath,
  introducedLatexEscape,
  latexEscapeFindings,
  LATEX_ESCAPE_MESSAGE,
} from '../../../app/src/AiAssistLatexGuard.mjs'
import { normalizeProjectPath } from '../../../app/src/AiAssistProjectPath.mjs'
import { redactSystemDetail } from '../../../app/src/AiAssistRedact.mjs'
import { renderToolResult } from '../../../app/src/AiAssistToolRender.mjs'
import { LatexLogParser } from '../../../app/src/LatexLogParser.mjs'
import {
  fetchPublicUrl,
  guardedLookup,
  isInternalHost,
  parseFetchUrl,
} from '../../../app/src/web-fetch/transport.mjs'

const refused = text => introducedLatexEscape('', text) !== null

describe('AI agent LaTeX guard', function () {
  it('refuses file references outside the project', function () {
    for (const text of [
      '\\input{/etc/passwd}',
      '\\include{../../x}',
      '\\includegraphics{/home/u/secret.png}',
      '\\openin1=/etc/passwd',
      '\\openin\\myin=../secret',
      '\\openout1=/tmp/evil.tex',
      '\\immediate\\openout3=../../evil',
      '\\IfFileExists{/etc/passwd}{x}{y}',
      '\\InputIfFileExists{../a}{x}{y}',
      '\\lstinputlisting[language=sh]{/etc/hosts}',
      '\\verbatiminput{/etc/shadow}',
      '\\inputminted{sh}{/etc/passwd}',
      '\\bibliography{/home/u/refs}',
      '\\addbibresource{../refs.bib}',
      '\\usepackage{/home/u/evil}',
      '\\usepackage[utf8]{amsmath,../evil}',
      '\\documentclass{/abs/class}',
      '\\input /etc/passwd',
      '\\input ~/x',
      '\\input $HOME/x',
      '\\input C:/x',
      '\\input file:///etc/passwd',
    ]) {
      expect(refused(text), text).to.equal(true)
    }
  })

  it('refuses pipes and command execution', function () {
    for (const text of [
      '\\input|"ls /"',
      '\\openin1="|ls"',
      '\\immediate\\write18{rm -rf x}',
      '\\write18{id}',
      '\\write 18{id}',
      '\\csname write18\\endcsname',
      '\\csname write\\string18\\endcsname',
      '\\string\\write18',
      '\\directlua{os.execute("id")}',
      '\\directlua{io.popen("ls")}',
      '\\begin{luacode*}\nlocal f = io.open("/etc/passwd")\n\\end{luacode*}',
      '\\luaexec{require("lfs")}',
      '\\input{\\csname x\\endcsname}',
      '\\input{\\detokenize{/etc/passwd}}',
      '\\let\\myin\\input',
      '\\csname input\\endcsname{/etc/passwd}',
    ]) {
      expect(refused(text), text).to.equal(true)
    }
  })

  it('allows relative paths and ordinary packages', function () {
    for (const text of [
      '\\usepackage{amsmath}',
      '\\usepackage[utf8]{inputenc}',
      '\\input{chapters/intro}',
      '\\include{sections/a.tex}',
      '\\includegraphics[width=3cm]{figures/plot.pdf}',
      '\\input{\\jobname.aux}',
      '\\bibliography{refs,more}',
      '\\directlua{tex.print("hi")}',
      '\\openout1=main.aux',
      '\\immediate\\openout2=build/notes.txt',
      '\\documentclass[12pt]{article}',
      'Compile with -shell-escape, or enable shell escape in the editor.',
      '\\def\\inc#1{\\input{chapters/#1}}',
    ]) {
      expect(refused(text), text).to.equal(false)
    }
  })

  it('judges only what the edit introduces', function () {
    const before = 'Intro\n\\input{/etc/passwd}\n\\write18 old'
    // Editing around a pre-existing reference is allowed
    expect(
      introducedLatexEscape(before, before.replace('Intro', 'Introduction'))
    ).to.equal(null)
    // Adding a second copy is a new reference
    expect(
      introducedLatexEscape(before, before + '\n\\input{/etc/passwd}')
    ).to.not.equal(null)
    // A new reference in a document that had none
    expect(
      introducedLatexEscape('Hello', 'Hello\n\\write18{id}')
    ).to.include('shell:write18')
  })

  it('reports the same findings for a path with and without spacing', function () {
    expect(escapingPath('  ../a ')).to.equal('parent')
    expect(escapingPath('figures/a.pdf')).to.equal(null)
    expect(escapingPath('\\jobname.aux')).to.equal(null)
    expect(latexEscapeFindings('\\input{x}')).to.deep.equal([])
  })

  it('answers with a generic message', function () {
    expect(LATEX_ESCAPE_MESSAGE).to.not.match(/\/etc|\/home|\/var|write18/)
  })
})

describe('project path normalisation', function () {
  it('confines paths to the project tree', function () {
    for (const path of [
      '../a.tex',
      'chapters/../../a.tex',
      'a\\..\\..\\b',
      '%2e%2e/a.tex',
      'chapters/%2E%2E/%2e%2e/a.tex',
      '~/a.tex',
      'a\0.tex',
    ]) {
      expect(normalizeProjectPath(path), JSON.stringify(path)).to.equal(null)
    }
  })

  it('keeps project-relative paths and drops leading slashes', function () {
    expect(normalizeProjectPath('./chapters/./a.tex')).to.equal('chapters/a.tex')
    expect(normalizeProjectPath('/main.tex')).to.equal('main.tex')
    expect(normalizeProjectPath('a%20b.tex')).to.equal('a%20b.tex')
    expect(normalizeProjectPath('')).to.equal('')
  })
})

describe('server detail redaction', function () {
  it('makes compile directories project-relative', function () {
    expect(
      redactSystemDetail(
        '/var/lib/overleaf/data/compiles/5f3c0a1b2c3d4e5f6a7b8c9d-6a7b8c9d2c3d4e5f6a7b8c9e/chapters/a.tex:3: Boom'
      )
    ).to.equal('chapters/a.tex:3: Boom')
  })

  it('keeps TeX file names and drops TeX install directories', function () {
    expect(
      redactSystemDetail(
        '(/usr/local/texlive/2024/texmf-dist/tex/latex/base/article.cls'
      )
    ).to.equal('(article.cls')
  })

  it('replaces internal hosts, addresses and URLs', function () {
    expect(redactSystemDetail('clsi:3013 refused')).to.equal(
      '<internal address> refused'
    )
    expect(redactSystemDetail('connect ECONNREFUSED 127.0.0.1:27017')).to.equal(
      'connect ECONNREFUSED <internal address>'
    )
    expect(redactSystemDetail('http://filestore:3009/file/x')).to.equal(
      '<internal URL>'
    )
    expect(redactSystemDetail('http://169.254.169.254/latest')).to.equal(
      '<internal URL>'
    )
    expect(redactSystemDetail('see https://example.com/a')).to.equal(
      'see https://example.com/a'
    )
  })

  it('drops stack frames and credentials', function () {
    expect(redactSystemDetail('Error: boom\n    at run (/srv/x.js:1:2)\n')).to.equal(
      'Error: boom\n'
    )
    expect(redactSystemDetail('api_key=abc123')).to.equal('api_key=<redacted>')
    expect(redactSystemDetail('Bearer abc.def')).to.equal('Bearer <redacted>')
    expect(
      redactSystemDetail('Could not fetch https://www.googleapis.com/x?q=a&key=AIzaSECRET1')
    ).to.equal('Could not fetch https://www.googleapis.com/x?q=a&key=<redacted>')
  })

  it('stays linear on long text', function () {
    const big = 'x'.repeat(200_000) + ' /var/lib/x.log'
    const started = Date.now()
    expect(redactSystemDetail(big)).to.include('x.log')
    expect(Date.now() - started).to.be.below(1000)
  })
})

describe('tool results reaching the model', function () {
  it('renders with server detail removed, for the model and the run UI', function () {
    const result = {
      error: 'File not found: /var/lib/overleaf/data/compiles/5f3c0a1b2c3d4e5f6a7b8c9d-6a7b8c9d2c3d4e5f6a7b8c9e/main.tex at clsi:3013',
    }
    for (const forUi of [false, true]) {
      const text = renderToolResult('read_file', result, { forUi })
      expect(text).to.include('main.tex')
      expect(text).to.not.match(/\/var\/lib|compiles\/|clsi:3013/)
    }
  })
})

describe('project content reaching the model', function () {
  it('passes file text through unchanged, so oldText copied from it matches', function () {
    const text = [
      '  at the same time, the server listens on http://localhost:8080',
      '\\lstinputlisting{/usr/share/doc/example.txt} % password: shown',
    ].join('\n')
    const rendered = renderToolResult('read_file', { path: 'main.tex', content: text })
    expect(rendered).to.include('  at the same time, the server listens on http://localhost:8080')
    expect(rendered).to.include('/usr/share/doc/example.txt')
    expect(rendered).to.include('password: shown')
  })

  it('keeps indented prose that starts with "at"', function () {
    expect(redactSystemDetail('Results:\n    at low load the curve is flat\n')).to.equal(
      'Results:\n    at low load the curve is flat\n'
    )
  })

  it('still redacts compile output', function () {
    const rendered = renderToolResult('get_compile_result', {
      errors: [{ message: 'Boom', file: '/var/lib/overleaf/data/compiles/5f3c0a1b2c3d4e5f6a7b8c9d-6a7b8c9d2c3d4e5f6a7b8c9e/main.tex', line: 3 }],
    })
    expect(rendered).to.not.match(/\/var\/lib|compiles\//)
  })
})

describe('LaTeX log file names', function () {
  it('keeps the file name of a system file and the project path of a document', function () {
    const result = LatexLogParser.parse(
      '/usr/local/texlive/2024/texmf-dist/tex/latex/base/article.cls:2: Boom.\n./chapters/a.tex:3: Boom.'
    )
    expect(result.errors.map(e => e.file)).to.deep.equal(['article.cls', 'chapters/a.tex'])
  })
})

describe('web fetch addresses', function () {
  let savedSiteUrl
  let savedApis
  beforeEach(function () {
    savedSiteUrl = Settings.siteUrl
    savedApis = Settings.apis
    Settings.siteUrl = 'https://overleaf.test'
    Settings.apis = { web: { url: 'http://web:3000' } }
  })
  afterEach(function () {
    Settings.siteUrl = savedSiteUrl
    Settings.apis = savedApis
  })

  it('refuses internal and numeric forms of private addresses', function () {
    for (const url of [
      'http://2130706433/',
      'http://0x7f.1/',
      'http://0177.0.0.1/',
      'http://127.1/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[64:ff9b::7f00:1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://localhost:3000/',
      'http://api.localhost/',
      'http://printer.local/',
      'http://service.internal/',
      'http://mongo:27017/',
      'http://clsi/',
      'https://overleaf.test/project/1',
      'http://web:3000/',
    ]) {
      expect(() => parseFetchUrl(url), url).to.throw()
    }
  })

  it('allows public web addresses', function () {
    expect(parseFetchUrl('https://example.com/a').hostname).to.equal('example.com')
    expect(parseFetchUrl('https://8.8.8.8/').hostname).to.equal('8.8.8.8')
  })

  it('classifies the instance hosts as internal', function () {
    expect(isInternalHost('overleaf.test')).to.equal(true)
    expect(isInternalHost('web')).to.equal(true)
    expect(isInternalHost('example.com')).to.equal(false)
  })

  it('checks a redirect hop to a private address before it is followed', async function () {
    const requestOnceFn = sinon.stub().resolves({
      redirect: 'http://169.254.169.254/latest/meta-data/',
    })
    let error
    try {
      await fetchPublicUrl('https://example.com/start', { requestOnceFn })
    } catch (err) {
      error = err
    }
    expect(error).to.exist
    expect(requestOnceFn.callCount).to.equal(1)
  })

  it('pins the connect-time lookup to public addresses', async function () {
    const error = await new Promise(resolve =>
      guardedLookup('localhost', {}, err => resolve(err))
    )
    expect(error?.code).to.equal('EADDRBLOCKED')
  })
})
