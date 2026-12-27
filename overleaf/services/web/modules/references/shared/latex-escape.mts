// Fields that LaTeX and BibTeX read as they are written, not as text
const VERBATIM_FIELDS = new Set(
  (
    'bibsource biburl crossref date doi ee eprint eprintclass eprinttype ' +
    'archiveprefix primaryclass entryset file ids key keywords link local-url ' +
    'month options pdf related url urldate urlraw verba verbb verbc xdata ' +
    'xref year'
  ).split(' ')
)

// One level of braces inside an argument, as in {\url{a_{b}}}
const ARGUMENT = String.raw`\{(?:[^{}\\]|\\[\s\S]|\{(?:[^{}\\]|\\[\s\S])*\})*\}`

/**
 * What is LaTeX already and stays as it is: arguments that are not text, math,
 * and any command or escaped character. Then the characters that break a
 * compile when they stand alone in text. A "$" opens math only when another
 * one closes it that is not followed by a digit, so prices are not math.
 */
const TOKEN = new RegExp(
  [
    String.raw`\\(?:url|path|nolinkurl|href|label|ref|includegraphics|cite[a-z]*)\*?\s*(?:\[[^\]]*\])?\s*${ARGUMENT}`,
    String.raw`\\verb\*?([^a-zA-Z\s*])[\s\S]*?\1`,
    String.raw`\\ensuremath\s*${ARGUMENT}`,
    String.raw`\\\([\s\S]*?\\\)`,
    String.raw`\\\[[\s\S]*?\\\]`,
    String.raw`\$\$[\s\S]*?\$\$`,
    String.raw`\$(?:\\[\s\S]|[^$\\])+\$(?!\d)`,
    String.raw`\\[\s\S]`,
    String.raw`[&%#_^$]`,
  ].join('|'),
  'g'
)

const isText = (name: string) => !VERBATIM_FIELDS.has(name.toLowerCase())

/** A field's value with its lone special characters escaped, once only. */
export function escapeLatexValue(name: string, value: string): string {
  if (!isText(name)) return value
  return value.replace(TOKEN, token => {
    if (token.length > 1) return token
    if (token === '^') return '\\^{}'
    return '&%#_^$'.includes(token) ? `\\${token}` : token
  })
}

/**
 * The reverse, for a value read from BibTeX. Only the escapes that writing it
 * again puts back are removed, so a round trip changes nothing.
 */
export function unescapeLatexValue(name: string, value: string): string {
  if (!isText(name)) return value
  return value.replace(TOKEN, token =>
    /^\\[&%#_]$/.test(token) ? token[1] : token
  )
}
