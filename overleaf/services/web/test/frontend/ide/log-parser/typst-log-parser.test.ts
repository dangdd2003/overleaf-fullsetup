import { expect } from 'chai'
import parseTypstLog, {
  isTypstLog,
} from '../../../../frontend/js/ide/log-parser/typst-log-parser'

const log = `downloading @preview/cetz:0.2.2

  0 B /  72.5 KiB (  0 %), 724.9 KiB/s, ETA: 0 s
 72.5 KiB /  72.5 KiB (100 %), 724.9 KiB/s, ETA: 0 s
warning: unknown font family: no such font
  ┌─ main.typ:1:12
  │
1 │ #text(font: "No Such Font")[a]
  │             ^^^^^^^^^^^^^^

error: cannot add integer and string
  ┌─ ch/bad.typ:2:12
  │
2 │ #let f(x) = x + "a"
  │             ^^^^^^^

help: error occurred in this call of function \`f\`
  ┌─ ch/bad.typ:3:1
  │
3 │ #f(1)
  │  ^^^^

error: unknown variable: x-y
  ┌─ my dir/hint.typ:3:1
  │
3 │ #x-y
  │  ^^^
  │
  = hint: if you meant to use subtraction, try adding spaces around the minus sign

error: panicked with: "first
second"
  ┌─ multi.typ:1:6
  │
1 │ #panic("first
second")
  │       ^^^^^^^^^^^^^^^^^
`

const traceLog = `error: cannot add integer and string
  ┌─ ch/bad.typ:2:12
  │
2 │ #let f(x) = x + "a"
  │             ^^^^^^^

  while calling \`f\` at ch/bad.typ:3:1
    f(1)
  while including \`ch/bad.typ\` at main.typ:2:1
    include "ch/bad.typ"
`

describe('Typst log parser', function () {
  it('takes the position of the help when the error has none', function () {
    const { errors } = parseTypstLog(`error: oops
help: error occurred while importing this module
  ┌─ main.typ:4:8
`)
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include({ file: 'main.typ', line: 4, message: 'oops' })
  })

  it('shows an error in a package where the project calls it', function () {
    const source = `error: no
  ┌─ @preview/cetz:0.3.1/src/coordinate.typ:9:4
`
    for (const trace of [
      // 2025 and later
      `
  while calling \`f\` at @preview/cetz:0.3.1/src/draw.typ:5:1
  while calling \`line\` at sub/pk.typ:3:2
  while including \`sub/pk.typ\` at main.typ:1:1
`,
      // before
      `
help: error occurred in this call of function \`f\`
  ┌─ @preview/cetz:0.3.1/src/draw.typ:5:1

help: error occurred in this call of function \`line\`
  ┌─ sub/pk.typ:3:2
`,
    ]) {
      const [error] = parseTypstLog(source + trace).errors
      expect(error).to.include({ file: 'sub/pk.typ', line: 3, column: 2 })
      expect(error.content).to.include('coordinate.typ:9:4')
    }
  })

  it('reads a crafted log in linear time', function () {
    const line = '  while ' + 'x at '.repeat(50_000) + ':1'.repeat(100_000)
    const start = Date.now()
    parseTypstLog(`error: x\n  ┌─ @preview/a:1.0.0/a.typ:1:1\n${line}x\n`)
    expect(Date.now() - start).to.be.below(2000)
  })

  it('parses errors and warnings', function () {
    const { errors, warnings, typesetting, all } = parseTypstLog(log)
    expect(
      all.map((e: any) => [e.level, e.file, e.line, e.column, e.message])
    ).to.deep.equal([
      ['warning', 'main.typ', 1, 12, 'unknown font family: no such font'],
      ['error', 'ch/bad.typ', 2, 12, 'cannot add integer and string'],
      ['error', 'my dir/hint.typ', 3, 1, 'unknown variable: x-y'],
      ['error', 'multi.typ', 1, 6, 'panicked with: "first\nsecond"'],
    ])
    expect(errors).to.have.length(3)
    expect(warnings).to.have.length(1)
    expect(typesetting).to.deep.equal([])
    expect(errors[0].content).to.contain('2 │ #let f(x)')
    expect(errors[0].content).to.contain('help: error occurred in this call')
    expect(errors[0].raw).to.contain('3 │ #f(1)')
    expect(errors[1].content).to.contain('= hint: if you meant')
    expect(errors[2].content).to.contain('second")')
  })

  it('keeps the trace lines with their error', function () {
    const { all } = parseTypstLog(traceLog)
    expect(all).to.have.length(1)
    expect(all[0].line).to.equal(2)
    expect(all[0].content).to.contain('while including `ch/bad.typ`')
  })

  it('parses errors without a position', function () {
    const { errors } = parseTypstLog(
      'error: input file not found (searched at nofile.typ)\n' +
        'error: this TeX Live version has no Typst, choose 2023 or newer\n'
    )
    expect(errors.map(e => [e.file, e.line, e.message])).to.deep.equal([
      [undefined, null, 'input file not found (searched at nofile.typ)'],
      [
        undefined,
        null,
        'this TeX Live version has no Typst, choose 2023 or newer',
      ],
    ])
  })

  it('tells Typst logs from LaTeX logs', function () {
    expect(isTypstLog(log)).to.be.true
    expect(isTypstLog(traceLog)).to.be.true
    expect(isTypstLog('')).to.be.false
    expect(isTypstLog('This is pdfTeX\nwarning: x\n')).to.be.false
    expect(isTypstLog('(./main.tex\nerror: x\n')).to.be.false
  })
})
