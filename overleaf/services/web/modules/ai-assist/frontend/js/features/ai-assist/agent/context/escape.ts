/**
 * Escapes user-controlled strings interpolated into pseudo-XML attribute
 * values (paths, the root doc). Attributes have no legitimate use for `&`,
 * `<`, `>` or `"`, so escaping them here is unambiguous and safe.
 */
export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const ENVELOPE_CLOSING_TAGS = [
  'project-context',
  'files',
  'compile',
  'open-file',
  'selection',
  'pdf-selection',
  'outline',
  'attachments',
  'file',
  'compile-error',
  'compile-log-index',
  'raw',
  'prior-fix-run',
  'handoff',
  'step',
  'args',
  'result',
  'said',
  'note',
  // A slash command's block and the context it gathers from file text.
  'command',
  'instructions',
  'params',
  'gathered',
  'compile-log',
  'compile-errors',
  'layout-warnings',
  'macros',
  'preamble',
  'source',
  'labels',
  'bib-keys',
  'packages',
  'section',
]

const CLOSING_TAG_PATTERN = new RegExp(
  `</(${ENVELOPE_CLOSING_TAGS.join('|')})>`,
  'g'
)

/**
 * Neutralises this renderer's own closing tags inside body text (selection
 * and attachment content).
 *
 * Bodies are LaTeX, where `&`, `<` and `>` are ordinary characters the model
 * needs verbatim to reason about the document, so XML-escaping them the way
 * we escape attributes would mangle the very source the model is meant to
 * read. Left completely raw, though, a selection or attachment containing
 * e.g. `</project-context>` could forge the envelope's boundary and make
 * project content address the model as if it were the harness. So only the
 * tag names this renderer itself emits are neutralised here, which keeps the
 * text readable while breaking the forgery.
 */
export function neutraliseClosingTags(value: string): string {
  return value.replace(CLOSING_TAG_PATTERN, '<\\/$1>')
}

const XML_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
}

/**
 * Undoes the escaping a model copied from its context, once. For text that is
 * still to be rendered and sanitized, never for HTML.
 */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, name: string) => XML_ENTITIES[name]
  )
}
