import { expect } from 'chai'
import {
  buildUnits,
  hashUnit,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/units'
import {
  scanMarkdownProse,
  scanTextProse,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/markdown-prose'
import {
  editsForRewrite,
  normaliseRewrite,
  sourceChange,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/edits'

const DOC = `---
title: A study of things
lang: en
---

# Results of the study #

The method is **fast** and [well documented](https://example.org/a_b) here,
as shown by [@doe2020] and @lee2021 for $x_1 + y$ in \`run_all()\`.

\`\`\`python
this is not prose at all
\`\`\`

    nor is this indented block

<!-- a hidden
comment -->

<div class="x">
Some words inside a block of HTML.
</div>

- First item of the list is here.
> A quoted line of the text is here.

| Name of thing | Value of thing |
|---------------|:--------------:|
| the first one | \\@ref(fig:a)  |

![A figure of things](img.png){#fig-a width=50%}

$$
E = mc^2
$$

[ref]: https://example.org
`

const paragraphs = (doc: string) =>
  scanMarkdownProse(doc).map(p => [p.container, p.masked.text])

describe('language suggestions: Markdown and plain text', function () {
  it('reads the prose of a Markdown file only', function () {
    expect(paragraphs(DOC)).to.deep.equal([
      ['heading', 'Results of the study'],
      [
        'text',
        'The method is fast and well documented[[R1]] here, as shown by [[C1]] and [[C2]] for [[M1]] in [[X1]].',
      ],
      ['text', 'Some words inside a block of HTML.'],
      ['item', 'First item of the list is here.'],
      ['text', 'A quoted line of the text is here.'],
      ['text', 'Name of thing'],
      ['text', 'Value of thing'],
      ['text', 'the first one'],
      ['text', '[[R1]]'],
      ['text', '[[X1]][[X2]]'],
    ])
  })

  it('switches checking off with HTML comments', function () {
    const doc = `These words here are checked.

<!-- ai-check-off -->

These words here are not checked.

<!-- ai-check-on -->
`
    expect(buildUnits(doc, 'markdown').map(u => u.masked.text)).to.deep.equal([
      'These words here are checked.',
    ])
  })

  it('reads plain text with % as an ordinary character', function () {
    const doc = 'We saw 50% more, see https://a.org/x. Mail me@a.org now.\n\n# not a heading'
    expect(scanTextProse(doc).map(p => p.masked.text)).to.deep.equal([
      'We saw 50% more, see [[X1]]. Mail [[X2]] now.',
      '# not a heading',
    ])
  })

  it('writes ordinary quotes and dashes, keeping the author’s', function () {
    expect(normaliseRewrite('“Fast” — and don’t', 'markdown', 'fast')).to.equal(
      '"Fast" - and don\'t'
    )
    expect(normaliseRewrite('"a" isn\'t—b', 'text', 'a “b” isn’t—c')).to.equal(
      '“a” isn’t—b'
    )
    expect(normaliseRewrite('a—b', 'markdown', 'x -- y')).to.equal('a -- b')
  })

  it('suggests without LaTeX quoting or escaping', function () {
    const [unit] = buildUnits('The results shows 50% of # cases.', 'text')
    const [edit] = editsForRewrite(unit.masked, 'The results show 50% of # cases.')!
    expect(sourceChange(unit.masked, edit).insert).to.equal('show')
  })

  it('refuses inserted text that would change the Markdown', function () {
    const [unit] = buildUnits('The results shows a clear gain.', 'markdown')
    for (const rewrite of [
      'The results show a *clear* gain.',
      'The results show a [clear] gain.',
      '- The results shows a clear gain.',
    ]) {
      const edits = editsForRewrite(unit.masked, rewrite)!
      expect(edits.filter(e => /[*[\]]|^-/.test(e.insert))).to.deep.equal([])
    }
  })

  it('does not share a sentence between LaTeX and Markdown or text', function () {
    const sentence = 'The results are very good.'
    const latex = hashUnit('text', sentence)
    expect(buildUnits(sentence)[0].hash).to.equal(latex)
    const hashes = [
      latex,
      buildUnits(sentence, 'markdown')[0].hash,
      buildUnits(sentence, 'text')[0].hash,
    ]
    expect(new Set(hashes).size).to.equal(3)
  })

  it('reads nothing from a .bib or code file', function () {
    expect(buildUnits('The results are very good.', 'code')).to.deep.equal([])
    expect(buildUnits('The results are very good.', 'bib')).to.deep.equal([])
  })

  it('stays fast on hostile input', function () {
    const size = 100_000
    const hostile = [
      '[', '](', '![', '{#', '`', '` ``', '$', '$$', '<a ', '<!--', '\\(', '\\x{',
      'a.', 'a@', 'www.', 'http://', '*', '_', '@', '#', '> ', '- ', '|',
      ' ', '\t', '    x\n\n', '```\n', 'x\n', '| a |\n|-|\n', '---\n', '.',
    ]
    const started = Date.now()
    for (const piece of hostile) {
      const doc = piece.repeat(Math.ceil(size / piece.length))
      scanMarkdownProse(doc)
      scanTextProse(doc)
      scanMarkdownProse(`# ${doc} #`)
    }
    expect(Date.now() - started).to.be.lessThan(8000)
  })
  const rewritten = (doc: string, from: string, to: string) => {
    const [unit] = buildUnits(doc, 'markdown')
    let result = doc
    const edits = editsForRewrite(
      unit.masked,
      unit.masked.text.replace(from, to),
      1
    )!
    for (const edit of [...edits].reverse()) {
      const change = sourceChange(unit.masked, edit)
      result =
        result.slice(0, change.from) + change.insert + result.slice(change.to)
    }
    return result
  }

  it('adds words at a line break before it, not before the markers', function () {
    expect(
      rewritten('> We went\n> store today.', 'went store', 'went to the store')
    ).to.equal('> We went to the\n> store today.')
    expect(
      rewritten('- We went\n  store today.', 'went store', 'went to the store')
    ).to.equal('- We went to the\n  store today.')
    expect(
      rewritten('> We went\n> **store** now.', 'went store', 'went to store')
    ).to.equal('> We went to\n> **store** now.')
  })

  it('keeps the quotation marks of the author', function () {
    expect(
      rewritten(
        'Er sagte „Das ist gut“ und gieng.',
        '„Das ist gut“ und gieng',
        '"Das ist gut" und ging'
      )
    ).to.equal('Er sagte „Das ist gut“ und ging.')
    expect(
      rewritten(
        'Han sa ”hej” till mig i går.',
        '”hej” till',
        '"hejsan" till'
      )
    ).to.equal('Han sa ”hejsan” till mig i går.')
  })

  it('reads a thematic break at the top as no front matter', function () {
    expect(paragraphs('---\n\nIntro here.\n\n---\n\nOutro.')).to.deep.equal([
      ['text', 'Intro here.'],
      ['text', 'Outro.'],
    ])
  })

  it('reads display math that starts inside a paragraph', function () {
    expect(paragraphs('Price is $$ math\nx=1\n$$ done.\n\nNext.')).to.deep.equal(
      [
        ['text', 'Price is [[M1]] done.'],
        ['text', 'Next.'],
      ]
    )
  })

  it('hides Quarto shortcodes', function () {
    expect(paragraphs('See {{< include x.qmd >}} here.')).to.deep.equal([
      ['text', 'See [[X1]] here.'],
    ])
  })

})
