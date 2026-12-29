import { describe, it, beforeEach, afterEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import {
  changesChildCode,
  changesRCode,
  escapingPath,
  introducedLatexEscape,
  latexEscapeFindings,
  LATEX_ESCAPE_MESSAGE,
  namesFile,
  newlyNamedFiles,
  runsFile,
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

  it('refuses names and commands spelled with ^^', function () {
    for (const text of [
      '\\input{^^2fetc/passwd}',
      '\\input{^^oetc/passwd}',
      '\\inp^^75t{/etc/passwd}',
      '\\input{^^^^002fetc/passwd}',
    ]) {
      expect(refused(text), text).to.equal(true)
    }
    expect(refused('\\catcode`\\^^M=13 \\lccode`\\^^I=1')).to.equal(false)
  })

  it('refuses the other commands that read a file, and Lua left open', function () {
    for (const text of [
      '\\makeatletter\\@@input /etc/passwd ',
      '\\subfile{/etc/passwd}',
      '\\markdownInput{../x.md}',
      '\\begin{luacode}\nos.execute("id")',
    ]) {
      expect(refused(text), text).to.equal(true)
    }
  })

  it('reads a name as TeX does: quotes, comments, options and macros', function () {
    for (const text of [
      '\\input{"/etc/passwd"}',
      '\\input "/etc/passwd"',
      '\\input%\n/etc/passwd',
      '\\input% x\n  {/etc/passwd}',
      '\\input{.%\n./secret}',
      '\\write1%\n8{id}',
      '\\includegraphics[a={]}]{/etc/passwd}',
      '\\def\\f{/etc/passwd }\\input\\f',
      '\\input x.\\empty md',
    ]) {
      expect(refused(text), text).to.equal(true)
    }
    for (const text of [
      '\\input{"my chapter.tex"}',
      '\\input chapters/a\\relax',
      '\\input\\jobname.ind',
      '50\\% of \\input{a} % and \\input{b}',
    ]) {
      expect(refused(text), text).to.equal(false)
    }
    // Taking the comment sign away is what adds the reference
    expect(
      introducedLatexEscape('% \\input{/etc/passwd}', '\\input{/etc/passwd}')
    ).to.not.equal(null)
  })

  it('finds a file that a document names in another way', function () {
    for (const text of [
      '\\input{output.md}',
      '\\input{\\jobname.md}',
      '\\input{\\jobname .md}',
      '\\input{out%\n  put.md}',
      '\\input{OUTPUT.MD}',
      '\\renewcommand\\path[1]{\\input{#1}}\\path{output.md}',
      '\\let\\path\\foo \\path{output.md}',
    ]) {
      expect(namesFile(text, 'output.md'), text).to.equal(true)
      expect(newlyNamedFiles('', text), text).to.include('output.md')
    }
    expect(namesFile('See \\path{output.md}.', 'output.md')).to.equal(false)
    expect(newlyNamedFiles('', 'See \\path{output.md}.')).to.deep.equal([])
  })

  it('takes a change to what R runs as code, in every way R writes it', function () {
    const head = yaml => `---\n${yaml}\n---\n\nText.\n`
    for (const [path, before, after] of [
      ['a.Rmd', head('title: x'), head('params: {"x":!r system("id")}')],
      ['a.Rmd', head('title: x'), head('x: !expr system("id")')],
      ['a.Rmd', head('title: x'), head('x: !!expr system("id")')],
      ['a.Rmd', head('title: x'), head('x: !<expr> system("id")')],
      ['a.Rmd', head('title: x'), head('x: !%72 system("id")')],
      ['a.Rmd', head('title: x'), head('%TAG !a! !\n--- {x: !a!r system("id")}')],
      ['a.Rmd', head('title: x'), head('["a","b"]: 1\n? [a]\n:\t!r system("id")')],
      ['a.Rmd', head('title: x\nd: !r 1'), head('title: x\nd: !r system("id")')],
      ['a.Rmd', 'Text', 'Text\r```{r}\rsystem("id")\r```\r'],
      ['a.Rmd', '```{r}\n1\nText', '```{r}\n1\nsystem("id")'],
      ['a.Rtex', 'Text', '%% begin-rcode\n%% system("id")\n%% end.rcode'],
      ['a.Rtex', 'Text', '..  {r}\n.. system("id")\n.. ..'],
      ['a.Rnw', '<<a>>=\nText', '<<a>>=\nsystem("id")'],
    ]) {
      expect(changesRCode(path, before, after), after).to.equal(true)
    }
    for (const [path, before, after] of [
      ['a.Rmd', head('title: Hello'), head('title: "Hello, world!"')],
      ['a.Rmd', head('title: Hello'), head('title: Wow! It works!')],
      ['a.Rmd', head('linkcolor: blue'), head('linkcolor: blue!50!black')],
      ['a.Rmd', head('a: 1'), `${head('a: 1')}![A plot](a.png) and $x\\!y$`],
      ['a.Rnw', '<<a>>=\n1\n@\nText', '<<a>>=\n1\n@\nMore text'],
    ]) {
      expect(changesRCode(path, before, after), after).to.equal(false)
    }
  })

  it('takes a change to what LaTeX packages and the shell run as code', function () {
    for (const text of [
      '\\usepackage{pythontex}',
      '\\usepackage[a={}]{amsmath, pythontex}',
      '\\usepackage{%\n  pythontex}',
      '\\input{pythontex.sty}',
      '\\begin{pycode}\nimport os\n\\end{pycode}',
      '\\pycode\nimport os\n\\endpycode',
      '\\begin{asy}\nfile f=input("/etc/passwd");\n\\end{asy}',
      '\\pyc{import os}',
      '\\directlua{_G["o".."s"]["execute"]("id")}',
      "\\begin{minted}{python'; id; '}",
      '\\begin{minted}{lexer.py:Lexer -x}',
      '\\usemintedstyle{a;id}',
      '\\ExplSyntaxOn\\sys_shell_now:n {id}',
      '\\ExplSyntaxOn\\sys_get_shell:nnN {id}{}\\x',
      '\\newcount\\x \\x=18 \\immediate\\write\\x{id}',
      '\\immediate\\write"12{id}',
      '\\tikzset{external/system call={id}}',
      '\\addplot gnuplot [raw gnuplot] {system("id")};',
      '\\DeclareGraphicsRule{.x}{eps}{.x}{`id}',
      '\\special{ps: (%pipe%id) (r) file}',
      '\\psplot{0}{1}{(%pipe%id) (r) file}',
      '\\begin{filecontents}[overwrite]{helper.py}\nimport os\n\\end{filecontents}',
      '\\immediate\\openout3=.Rprofile',
      '\\CatchFileDef{\\x}{/etc/passwd}{}',
      '\\inc{../../secret}',
    ]) {
      expect(changesRCode('main.tex', 'Text', text), text).to.equal(true)
      expect(changesRCode('a.Rnw', 'Text', text), text).to.equal(true)
      expect(changesRCode('main.typ', 'Text', text), text).to.equal(false)
    }
    // What the document had is code too: its text runs
    for (const [before, after] of [
      ['\\write18{python fig.py}', '\\write18{id}'],
      ['\\begin{pycode}\nx=1\n\\end{pycode}', '\\begin{pycode}\nx=2\n\\end{pycode}'],
      ['\\begin{pycode}\nx=1', '\\begin{pycode}\nx=2'],
    ]) {
      expect(changesRCode('main.tex', before, after), after).to.equal(true)
    }
  })

  it('takes ordinary writing for no code', function () {
    for (const text of [
      '\\usepackage{minted,listings,graphicx,svg}\n\\usemintedstyle{friendly}',
      '\\begin{minted}[linenos,fontsize=\\small]{html+jinja}\nimport os; os.system("id")\n\\end{minted}',
      '\\mintinline{c++}{a << b;}',
      '\\includegraphics<1>[width=.5\\textwidth]{plots/a b.pdf}',
      'We wrote it in Python, and the system call overhead of a shell or gnuplot is small.',
      'Edit \\texttt{/etc/hosts} or \\path{../a} and call \\verb|function f() {}|.',
      '``r\'\' is the radius, and $q+r $ the sum; x!y, \\index{a!b}',
      '\\newwrite\\foo \\write\\@auxout{x}\\immediate\\write16{x}',
      '\\begin{filecontents}{refs.bib}\n@book{a}\n\\end{filecontents}',
      '\\input{chapters/python}',
    ]) {
      expect(changesRCode('main.tex', 'Text', text), text).to.equal(false)
    }
  })

  it('knows the files that code in a document reads', function () {
    for (const [doc, text, path] of [
      ['a.Rmd', '```{r}\nsource("x.txt")\n```', 'x.txt'],
      ['main.tex', '\\write18{python3 code/fig.py}', 'code/fig.py'],
      ['main.tex', '\\begin{pycode}\nfrom helpers import f\n\\end{pycode}', 'helpers.py'],
    ]) {
      expect(runsFile(doc, text, path), text).to.equal(true)
    }
    expect(runsFile('main.tex', 'See fig.py.', 'fig.py')).to.equal(false)
    expect(runsFile('main.tex', '\\inputminted{python}{fig.py}', 'fig.py')).to.equal(false)
  })

  it('knows the R code of a file that a document may take in as a child', function () {
    expect(changesChildCode('a.md', 'x', '```{r}\n1\n```')).to.equal(true)
    expect(changesChildCode('a.txt', 'x', '`r 1`')).to.equal(true)
    expect(changesChildCode('a.tex', 'x', '\\Sexpr{1}')).to.equal(true)
    expect(changesChildCode('a.tex', 'x', '``r\'\' is the radius')).to.equal(false)
    expect(changesChildCode('a.md', 'x', '```r\n1\n```')).to.equal(false)
  })

  it('answers quickly for text made to be read again and again', function () {
    const many = (text, count = 100_000) => text.repeat(count)
    for (const text of [
      many('\\input['),
      many('\\input{'),
      many('\\input[') + many('[]'),
      '\\let\\a' + many(' ', 500_000),
      many('\\begin{luacode}'),
      many('\\directlua{'),
      many('\\Sexpr{') + many('`r '),
      many('\\path['),
      many('`a``b```c', 50_000),
      many('\\usepackage['),
      many('\\begin{pycode}'),
      many('\\py{'),
      many('```{r}\n', 200_000),
      many('{/etc/}', 200_000),
      many('\\sys_shell_now:n{') + many('gnuplot{'),
      '\\def' + many(' ', 500_000),
      many(' ', 500_000) + '{',
      many('{ ', 200_000) + many('{/etc/'),
      many('\\') + many('%\n'),
      '\\path' + many(' ') + 'x',
      many('\\path  ') + many(' ') + 'x',
      '\\sys_' + many('shell', 40_000) + '@',
      '\\sys_shell:' + many('shell', 40_000) + '@',
      '\\openout1 ' + many('a', 200_000),
      many('\\begin{filecontents}[', 20_000),
      many('\\begin{filecontents}[', 20_000) + ']' + many(' ', 200_000) + 'x',
      many('~', 200_000) + '`',
    ]) {
      const from = Date.now()
      introducedLatexEscape('', text)
      introducedLatexEscape('', text, 'a.md')
      introducedLatexEscape('', text, 'a.Rmd')
      changesRCode('a.Rmd', '', text)
      changesRCode('a.tex', '', text)
      namesFile(text, 'a.md')
      runsFile('a.tex', text, 'a.py')
      newlyNamedFiles('', text)
      expect(Date.now() - from, text.slice(0, 20)).to.be.below(5000)
    }
    // Not read to the end, so not allowed
    expect(refused(many('\\input{') + '\\openin1=/etc/passwd')).to.equal(true)
  }, 60_000)

  it('finds a command however far its argument is pushed away', function () {
    for (const count of [0, 1, 199, 200, 201, 100_000]) {
      for (const space of [' ', '\t', '\n']) {
        const pad = space.repeat(count)
        const where = `${count} of ${JSON.stringify(space)}`
        for (const text of [
          `\\path${pad}{a}\\input{x.py}`,
          `\\path${pad}\\input{x.py}`,
          `\\inputminted${pad}{python}${pad}{a}{x.py}`,
        ]) {
          expect(namesFile(text, 'x.py'), where).to.equal(true)
          expect(newlyNamedFiles('', text), where).to.include('x.py')
        }
        expect(namesFile(`\\path${pad}{x.py}`, 'x.py'), where).to.equal(false)
        expect(refused(`\\input${pad}{/etc/passwd}`), where).to.equal(true)
        for (const text of [
          `\\usepackage${pad}{pythontex}`,
          `\\usepackage${pad}\n{pythontex}`,
          `\\usepackage[a]${pad}[b]${pad}{pythontex}`,
          `\\mint${pad}{a;id}`,
          `\\openout3=.Rprofile${pad}`,
          `\\begin{filecontents}${pad}[overwrite]${pad}{x.py}`,
          `\\begin${pad}{filecontents}${pad}{x.py${pad}}`,
          `\\sys_shell_now:n${pad}{id}`,
        ]) {
          expect(changesRCode('main.tex', 'Text', text), `${where} ${text.slice(0, 30)}`).to.equal(true)
        }
        // The code itself is what is compared, not only that there is some
        for (const command of ['\\directlua', '\\write18', '\\psplot{0}{1}{%}']) {
          expect(
            changesRCode(
              'main.tex',
              `${command}${pad}\n{print(1)}`,
              `${command}${pad}\n{os.exit()}`
            ),
            `${where} ${command}`
          ).to.equal(true)
        }
      }
    }
  })

  it('finds a shell command with any text around its name', function () {
    const long = 'shell'.repeat(20_000)
    for (const text of [
      `\\sys_${long}:n{id}`,
      `\\sys_${long}_x@{id}`,
      `\\sys_shell_${long}@`,
      `\\ior_x_shell_open:Nn\\f{id}`,
    ]) {
      expect(changesRCode('main.tex', 'Text', text), text.slice(-20)).to.equal(true)
    }
    for (const text of ['\\sys_shell@{id}', '\\sys_x{id}', '\\openout1 notes.txt']) {
      expect(changesRCode('main.tex', 'Text', text), text).to.equal(false)
    }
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

  it('dials a host under the name that was checked', function () {
    expect(parseFetchUrl('https://example.com./a?b#c').href).to.equal(
      'https://example.com/a?b'
    )
  })

  it('pins the connect-time lookup to public addresses', async function () {
    const error = await new Promise(resolve =>
      guardedLookup('localhost', {}, err => resolve(err))
    )
    expect(error?.code).to.equal('EADDRBLOCKED')
  })
})
