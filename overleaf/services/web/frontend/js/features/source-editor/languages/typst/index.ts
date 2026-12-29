import {
  HighlightStyle,
  LanguageSupport,
  syntaxHighlighting,
} from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { Prec } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { figureModalPasteHandler } from '../../extensions/figure-modal'
import { metadata } from '../latex/metadata'
import { closeBrackets } from './close-brackets'
import { toggleBold, toggleItalic } from './commands'
import { completionSources } from './completions'
import { openCompletion } from './completions/open-completion'
import { folding } from './folding'
import { linting } from './linting'
import { TypstLanguage } from './typst-language'

const shortcuts = Prec.high(
  keymap.of([
    { key: 'Ctrl-b', mac: 'Mod-b', preventDefault: true, run: toggleBold },
    { key: 'Ctrl-i', mac: 'Mod-i', preventDefault: true, run: toggleItalic },
  ])
)

// a label, what other files can import, or a line of its arguments
const metadataRe =
  /<[\p{L}\p{N}_\-.:]+>|^#let\s|^\s*[\p{L}_][\p{L}\p{N}_-]*\s*(:.*)?,\s*$/u

export const typst = () => {
  return new LanguageSupport(TypstLanguage, [
    syntaxHighlighting(typstHighlightStyle),
    shortcuts,
    metadata(line => metadataRe.test(line)),
    folding(),
    linting(),
    ...completionSources.map(completionSource =>
      TypstLanguage.data.of({ autocomplete: completionSource })
    ),
    openCompletion(),
    TypstLanguage.data.of({ closeBrackets }),
    figureModalPasteHandler(),
  ])
}

// the same as for Markdown
const typstHighlightStyle = HighlightStyle.define([
  { tag: tags.link, textDecoration: 'underline' },
  { tag: tags.heading, textDecoration: 'underline', fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
])
