import { expect } from 'chai'
import {
  ParsedRewrite,
  parseRewrite,
  parseSynonyms,
} from '../../../../frontend/js/features/ai-assist/writing-tools/parse-output'

function textOf(parsed: ParsedRewrite): string {
  if (parsed.kind !== 'rewrite') throw new Error(`got ${parsed.kind}`)
  return parsed.text
}

describe('writing tools: parseRewrite', function () {
  it('reads a complete rewrite block', function () {
    expect(parseRewrite('<rewrite>\nNew text.\n</rewrite>', true)).to.deep.equal(
      { kind: 'rewrite', text: 'New text.', complete: true }
    )
  })

  it('shows the body while streaming and hides a partial closing tag', function () {
    expect(parseRewrite('<rewrite>New te', false)).to.deep.equal({
      kind: 'rewrite',
      text: 'New te',
      complete: false,
    })
    expect(textOf(parseRewrite('<rewrite>New text.</rew', false))).to.equal(
      'New text.'
    )
  })

  it('shows nothing while the opening tag is still arriving', function () {
    expect(parseRewrite('<rew', false)).to.deep.equal({
      kind: 'rewrite',
      text: '',
      complete: false,
    })
    expect(textOf(parseRewrite('', false))).to.equal('')
  })

  it('reads a cannot block', function () {
    expect(
      parseRewrite('<cannot>The selection holds no prose.</cannot>', true)
    ).to.deep.equal({
      kind: 'cannot',
      reason: 'The selection holds no prose.',
      complete: true,
    })
  })

  it('takes an untagged reply as the rewrite, without code fences', function () {
    expect(parseRewrite('```latex\nNew \\emph{text}.\n```', true)).to.deep.equal(
      { kind: 'rewrite', text: 'New \\emph{text}.', complete: true }
    )
    expect(textOf(parseRewrite('Plain reply', true))).to.equal('Plain reply')
  })

  it('drops reasoning a model writes into the reply', function () {
    expect(
      textOf(parseRewrite('<think>plan it</think>\n<rewrite>Done.</rewrite>', true))
    ).to.equal('Done.')
    expect(textOf(parseRewrite('<think>still planning', false))).to.equal('')
    expect(textOf(parseRewrite('<think>a</think>Untagged.', true))).to.equal(
      'Untagged.'
    )
  })

  it('drops code fences and echoed tags inside the block', function () {
    expect(
      textOf(parseRewrite('<rewrite>```latex\nNew.\n```</rewrite>', true))
    ).to.equal('New.')
    expect(
      textOf(parseRewrite('<rewrite><selection>New.</selection></rewrite>', true))
    ).to.equal('New.')
  })

  it('drops a chatty preface from an untagged reply only', function () {
    expect(
      textOf(parseRewrite("Sure! Here's the revised text:\n\nNew text.", true))
    ).to.equal('New text.')
    expect(
      textOf(parseRewrite('Here are the main results:\n\\begin{itemize}', true))
    ).to.equal('Here are the main results:\n\\begin{itemize}')
  })

  it('ignores anything after the closing tag', function () {
    expect(
      textOf(parseRewrite('<rewrite>Kept.</rewrite>\nI changed the tone.', true))
    ).to.equal('Kept.')
  })
})

describe('writing tools: parseSynonyms', function () {
  it('reads the options in order, deduplicated', function () {
    expect(
      parseSynonyms(
        '<synonyms><s>rapid</s><s>swift</s><s>Rapid</s></synonyms>',
        true
      )
    ).to.deep.equal({
      kind: 'synonyms',
      options: ['rapid', 'swift'],
      complete: true,
    })
  })

  it('falls back to one option per line', function () {
    expect(parseSynonyms('1. rapid\n2. swift\n- speedy', true)).to.deep.equal({
      kind: 'synonyms',
      options: ['rapid', 'swift', 'speedy'],
      complete: true,
    })
  })

  it('strips quotes and a closing full stop from options', function () {
    expect(
      parseSynonyms('<synonyms><s>"rapid"</s><s>swift.</s><s>e.g.</s></synonyms>', true)
    ).to.deep.equal({
      kind: 'synonyms',
      options: ['rapid', 'swift', 'e.g.'],
      complete: true,
    })
  })

  it('rejects explanations, measured against the selection', function () {
    const options = (reply: string) => {
      const parsed = parseSynonyms(reply, true, 'system')
      return parsed.kind === 'synonyms' && parsed.options
    }
    expect(
      options('Sure, a system is a group of parts that work together.')
    ).to.deep.equal([])
    expect(
      options('Here are some words for it, in context:\nframework, setup.')
    ).to.deep.equal(['framework', 'setup'])
    expect(
      options(
        '<synonyms><s>set of rules</s><s>a word that means a group of parts</s></synonyms>'
      )
    ).to.deep.equal(['set of rules'])
  })

  it('passes a cannot reply through', function () {
    expect(parseSynonyms('<cannot>No word selected.</cannot>', true).kind).to.equal(
      'cannot'
    )
  })
})

describe('writing tools: the reply markup never reaches the result', function () {
  const options = (reply: string, selection: string, done = true) => {
    const parsed = parseSynonyms(reply, done, selection)
    return parsed.kind === 'synonyms' && parsed.options
  }

  it('reads synonym replies wrapped in rewrite tags', function () {
    expect(options('<rewrite>Rain</rewrite>', 'Rain')).to.deep.equal([])
    expect(options('<REWRITE>Rainfall</REWRITE>', 'Rain')).to.deep.equal([
      'Rainfall',
    ])
    expect(
      options(
        '<synonyms><s><rewrite>Rain</rewrite></s><s><s>shower</s></s><s>Shower</s></synonyms>',
        'Rain'
      )
    ).to.deep.equal(['Shower'])
    expect(options('```xml\n<rewrite>drizzle</rewrite>\n```', 'rain')).to.deep.equal(
      ['drizzle']
    )
    expect(options('<rewr', 'rain')).to.deep.equal([])
  })

  it('cleans unclosed, nested, upper-case and cut-off tags', function () {
    const text = (reply: string, done = true) =>
      textOf(parseRewrite(reply, done))
    expect(text('<Rewrite>New text.</REWRITE>')).to.equal('New text.')
    expect(text('<rewrite><rewrite>New.</rewrite></rewrite>')).to.equal('New.')
    expect(text('<rewrite>New text.</rew')).to.equal('New text.')
    expect(text('<rewr')).to.equal('')
    expect(text('<selection>New.</selection>')).to.equal('New.')
    expect(text('<selection>\n```\nNew.\n```\n</selection>')).to.equal('New.')
    expect(text('Sure, here is the text:\n<rew', false)).to.equal('')
    expect(text('<rewrite>a <rew', false)).to.equal('a ')
    // A bare "<" is the author's own once the reply is finished
    expect(text('<rewrite>x <</rewrite>')).to.equal('x <')
  })

  it('keeps the tags the selected text holds itself', function () {
    const own = 'The <rewrite> and </rewrite> tags.'
    expect(
      textOf(
        parseRewrite(
          '<rewrite>Both <rewrite> and </rewrite> tags.</rewrite>',
          true,
          false,
          false,
          own
        )
      )
    ).to.equal('Both <rewrite> and </rewrite> tags.')
  })

  it('gives a synonym the capitals of the selected word', function () {
    const reply = '<synonyms><s>precipitation</s></synonyms>'
    expect(options(reply, 'Rainfall')).to.deep.equal(['Precipitation'])
    expect(options(reply, 'RAINFALL')).to.deep.equal(['PRECIPITATION'])
    expect(options(reply, 'rainfall')).to.deep.equal(['precipitation'])
    // One capital letter is not "all caps"
    expect(options('<synonyms><s>one</s></synonyms>', 'A')).to.deep.equal([
      'One',
    ])
    expect(options('<synonyms><s>đáng kể</s></synonyms>', 'Lớn')).to.deep.equal([
      'Đáng kể',
    ])
    expect(options('<synonyms><s>Straße</s></synonyms>', 'WEG')).to.deep.equal([
      'STRASSE',
    ])
    expect(options('<synonyms><s>iPhone</s></synonyms>', 'Phone')).to.deep.equal([
      'iPhone',
    ])
    expect(options('<synonyms><s>LaTeX</s></synonyms>', 'tex')).to.deep.equal([
      'LaTeX',
    ])
  })
})
