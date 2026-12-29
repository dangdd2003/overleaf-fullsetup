import { describe, it } from 'vitest'
import { expect } from 'chai'
import { parseTypstLog } from '../../../shared/typst-log.mjs'

const LOG = `warning: unknown font family: no such font
  ┌─ main.typ:1:12
  │
1 │ #text(font: "No Such Font")[a]
  │             ^^^^^^^^^^^^^^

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

error: input file not found (searched at nofile.typ)
`

describe('parseTypstLog', function () {
  it('reads messages, positions and the source excerpt', function () {
    const { errors, warnings } = parseTypstLog(LOG)

    expect(warnings).to.deep.equal([
      {
        file: 'main.typ',
        line: 1,
        message: 'unknown font family: no such font',
      },
    ])
    expect(errors.map(e => [e.file, e.line, e.message])).to.deep.equal([
      ['my dir/hint.typ', 3, 'unknown variable: x-y'],
      ['multi.typ', 1, 'panicked with: "first second"'],
      [null, null, 'input file not found (searched at nofile.typ)'],
    ])
    expect(errors[0].excerpt).to.include('= hint: if you meant')
    expect(errors[2]).to.not.have.property('excerpt')
  })

  it('reads the position after a message with a blank line', function () {
    const { errors } = parseTypstLog(`error: panicked with: "boom

second"
  ┌─ sub/panic.typ:1:16
`)
    expect(errors).to.deep.equal([
      {
        file: 'sub/panic.typ',
        line: 1,
        message: 'panicked with: "boom second"',
      },
    ])
  })

  it('reports an error in a package where the project calls it', function () {
    const source = `  ┌─ @preview/cetz:0.3.1/src/coordinate.typ:9:4
  │
9 │     panic("no")
`
    const calls = [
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
    ]
    for (const trace of calls) {
      const { errors } = parseTypstLog(`error: no\n${source}${trace}`)
      expect(errors[0]).to.include({ file: 'sub/pk.typ', line: 3 })
      expect(errors[0].excerpt).to.include('coordinate.typ:9:4')
    }
  })

  it('ends a message without a position at the hint or help after it', function () {
    expect(
      parseTypstLog(`error: oops
help: error occurred while importing this module
  ┌─ main.typ:4:8
`).errors[0]
    ).to.include({ file: 'main.typ', line: 4, message: 'oops' })
    expect(parseTypstLog('error: oops\n  = hint: try b\n').errors[0]).to.include({
      message: 'oops',
      line: null,
    })
  })

  it('reads a crafted log in linear time', function () {
    const start = Date.now()
    for (const line of [
      '┌─ '.repeat(50_000) + ':1'.repeat(100_000) + 'x',
      '  while ' + 'x at '.repeat(50_000) + ':1'.repeat(100_000) + 'x',
    ]) {
      parseTypstLog(
        `error: x\n${line}\n  ┌─ @preview/a:1.0.0/a.typ:1:1\n${line}\n`
      )
    }
    expect(Date.now() - start).to.be.below(2000)
  })

  it('leaves a TeX log to the LaTeX parser', function () {
    expect(parseTypstLog('This is pdfTeX\nerror: x\n').errors).to.deep.equal([])
  })

  it('reads the errors after the progress of package downloads', function () {
    const { errors } = parseTypstLog(`downloading @preview/cetz:0.3.1

  0 B /  72.5 KiB (  0 %), 724.9 KiB/s, ETA: 0 s
 72.5 KiB /  72.5 KiB (100 %), 724.9 KiB/s, ETA: 0 s
error: unknown variable: nosuch
  ┌─ main.typ:4:1
`)
    expect(errors).to.deep.equal([
      { file: 'main.typ', line: 4, message: 'unknown variable: nosuch' },
    ])
  })
})
