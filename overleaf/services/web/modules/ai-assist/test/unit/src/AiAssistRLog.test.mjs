import { describe, it } from 'vitest'
import { expect } from 'chai'
import { parseRLog } from '../../../shared/r-log.mjs'

// As LatexMk writes it: its header line, what R said, and "l.<line>"
const LATEXMK = `This is pdfTeX
/compile/ch/paper.Rmd:10: R error: there is no package called ‘nopkg’
processing file: paper.Rmd
Quitting from paper.Rmd:10-15 [setup]
Error in library(nopkg) : there is no package called ‘nopkg’
Calls: <Anonymous> ... library
Execution halted

l.10


`

describe('parseRLog', function () {
  it('reads the error LatexMk puts in the log once', function () {
    const { errors } = parseRLog(LATEXMK)
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include({
      file: '/compile/ch/paper.Rmd',
      line: 10,
      message: 'there is no package called ‘nopkg’',
    })
    expect(errors[0].excerpt).to.equal(
      'Quitting from paper.Rmd:10-15 [setup]\nError in library(nopkg) : there is no package called ‘nopkg’\nExecution halted'
    )
  })

  it('reads both forms of "Quitting from"', function () {
    for (const quitting of [
      'Quitting from lines 10-15 [chunk-label] (paper.Rmd)',
      'Quitting from lines 10-15 (paper.Rmd)',
      'Quitting from paper.Rmd:10-15 [chunk-label]',
    ]) {
      const { errors } = parseRLog(
        `${quitting}\nError in \`f()\`:\n! object 'x' not found\nExecution halted\n`
      )
      expect(errors, quitting).to.have.length(1)
      expect(errors[0]).to.include({
        file: 'paper.Rmd',
        line: 10,
        message: "object 'x' not found",
      })
    }
  })

  it('takes the message of a chunk error that knitr put in the document', function () {
    const { errors } = parseRLog(
      '\n/compile/x.Rnw:12: R error: the R code failed\nQuitting from x.Rnw:12-14\nboom\n\nl.12\n\n'
    )
    expect(errors[0]).to.include({ line: 12, message: 'boom' })
  })

  it('reads pandoc errors and concordance errors', function () {
    const { errors, warnings } = parseRLog(`[WARNING] Citeproc: citation x not found
Error at "paper.Rmd" (line 12, column 3):
unexpected "}"
Error: pandoc document conversion failed with error 64
! LaTeX Error: File missing. (from x.Rnw#12)
Execution halted
`)
    expect(errors.map(e => [e.file, e.line, e.message])).to.deep.equal([
      ['paper.Rmd', 12, 'unexpected "}"'],
      ['x.Rnw', 12, 'LaTeX Error: File missing.'],
      [null, null, 'pandoc document conversion failed with error 64'],
    ])
    expect(warnings).to.have.length(1)
  })

  it('finds nothing in a LaTeX log that only says Error', function () {
    const log = `This is pdfTeX
Error: this is text the document printed
! LaTeX Error: File \`x.sty' not found.
Package foo Warning: Error in bar: nothing
`
    expect(parseRLog(log)).to.deep.equal({ errors: [], warnings: [] })
  })

  it('stays quick on hostile lines', function () {
    const log =
      `${'Quitting from '.repeat(1)}${':1-1 ['.repeat(160)}\n`.repeat(2000) +
      `Error in ${'::a'.repeat(300)}\n`.repeat(2000) +
      `${':1: R error'.repeat(80)}\n`.repeat(2000) +
      'x'.repeat(1_000_000)
    const start = Date.now()
    parseRLog(log)
    expect(Date.now() - start).to.be.below(2000)
  })
})
