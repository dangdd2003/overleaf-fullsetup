// Describes what a label or citation key in Typst points to.
const MAX_SOURCE = 2000
const MAX_TEXT = 300
const MAX_MATH = 10_000
const MAX_ENTRY = 20_000

/** Typst markup as readable text. */
export function typstText(source) {
  const text = source
    .slice(0, MAX_SOURCE)
    .replace(/\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/|$)/g, ' ')
    .replace(/#?(?:footnote|cite|ref|label|h|v|index)\([^()]{0,500}\)/g, ' ')
    .replace(/#footnote\[[^[\]]{0,500}\]/g, ' ')
    .replace(/<[\p{L}\p{N}_\-.:]{1,200}>/gu, ' ')
    // #emph[text] and #text(red)[text]
    .replace(
      /#[\p{L}_][\p{L}\p{N}_\-.]{0,100}(?:\([^()]{0,500}\))?(?=\[)/gu,
      ''
    )
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (escape, hex) =>
      parseInt(hex, 16) < 0x110000
        ? String.fromCodePoint(parseInt(hex, 16))
        : ' '
    )
    // What is escaped is kept from the next steps
    .replace(/\\(\S)/g, (escape, char) =>
      '*_`$[]#'.includes(char)
        ? String.fromCharCode(0xe000 + char.charCodeAt(0))
        : char
    )
    .replace(/\\(?=\s|$)/g, ' ')
    .replace(/[*_`$[\]]|#(?=[({"])/g, '')
    .replace(/[\ue000-\ue07f]/g, char =>
      String.fromCharCode(char.charCodeAt(0) - 0xe000)
    )
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

/** What a label from `scanTypst` belongs to. */
export function describeTypstLabel(text, { element, start }) {
  const read = ({ start, end }) => typstText(text.slice(start, end))
  const other = extra => ({ kind: 'other', ...extra })
  if (!element) return other()
  switch (element.type) {
    case 'heading':
      return { kind: 'section', title: read(element) || undefined }
    case 'equation':
      return describeEquation(text, element)
    case 'call':
      return describeCall(text, element, read)
    case 'raw':
      return other({
        text:
          text
            .slice(element.start, element.end)
            .replace(/^`{3,}[\w-]*|`+/g, '')
            .trim()
            .slice(0, MAX_TEXT) || undefined,
      })
    case 'text':
      // The end of a long paragraph is what the label is on
      return other({
        text:
          typstText(
            text.slice(Math.max(element.start, start - MAX_TEXT), element.end)
          ) || undefined,
      })
    default:
      return other({ text: read(element) || undefined })
  }
}

function describeEquation(text, { start, end }) {
  const math = text
    .slice(start, end)
    .replace(/^\$|\$$/g, '')
    .trim()
  return {
    kind: 'equation',
    math: math.length <= MAX_MATH ? math : undefined,
    mathLanguage: 'typst',
  }
}

function describeCall(text, call, read) {
  const callee = call.callee?.replace(/^std\./, '')
  const named = (...names) =>
    call.items.find(({ key }) => names.includes(key?.name))?.value
  const contentOf = value =>
    value?.content?.slice(0, MAX_TEXT) ?? (value ? read(value) : '')
  const [first] = call.items.filter(({ key }) => !key).map(item => item.value)
  const body = named('body') ?? call.contents.at(-1) ?? first

  if (callee === 'math.equation' && body?.type === 'equation') {
    return describeEquation(text, body)
  }
  if (callee === 'heading') {
    return { kind: 'section', title: contentOf(body) || undefined }
  }
  const caption = named('caption')
  if (callee === 'figure' || caption) {
    const kind = named('kind')
    const inner = /^(std\.)?(table|image)$/.exec(first?.callee)?.[2]
    const shown = (kind ? kind.name : inner)?.replace(/^image$/, 'figure')
    const kinds = ['table', 'figure']
    // Without a caption, the picture or listing has no text to show
    const isListing = kind && !kinds.includes(shown)
    return {
      kind: kinds.includes(shown) ? shown : isListing ? 'other' : 'figure',
      title: contentOf(caption) || undefined,
    }
  }
  if (callee === 'table' || callee === 'image') {
    return { kind: callee === 'table' ? 'table' : 'figure' }
  }
  // A theorem or note of the project or of a package
  const content = call.contents.at(-1)
  const given = named('title', 'name') ?? (content ? first : undefined)
  const isTitle = given && ['string', 'content'].includes(given.type)
  const title = isTitle ? contentOf(given) : ''
  return {
    kind: 'other',
    title: title || undefined,
    text: contentOf(content ?? body ?? call) || undefined,
  }
}

const unquote = value => {
  const quoted = /^(["'])(.*)\1$/.exec(value)
  return quoted ? quoted[2].replace(/\\(.)/g, '$1') : value
}

/**
 * The author, title and year of an entry in Hayagriva's YAML, when it is
 * written in the usual way. The fields of a parent are further in.
 */
export function describeHayagriva(text, { entryStart }) {
  const source = text.slice(entryStart, entryStart + MAX_ENTRY)
  const [first, ...rest] = source.split('\n')
  const lines = []
  for (const line of rest) {
    if (/^[^\s#]/.test(line)) break
    if (!/^\s*(#|$)/.test(line)) lines.push(line)
  }
  const inline = /^[^{]*\{(.*)\}\s*$/.exec(first)
  if (inline) lines.push(...inline[1].split(/,(?=\s*\w+\s*:)/))
  const indentOf = line => line.length - line.trimStart().length
  const indent = inline ? undefined : lines.length ? indentOf(lines[0]) : 0
  const listOf = value =>
    value
      .slice(0, MAX_SOURCE)
      .replace(/^\[|\]$/g, '')
      .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
      .map(item => unquote(item.trim()))
      .filter(Boolean)

  const field = name => {
    const at = lines.findIndex(
      line =>
        (indent === undefined || indentOf(line) === indent) &&
        line.trimStart().startsWith(`${name}:`)
    )
    if (at < 0) return []
    const value = lines[at]
      .trim()
      .slice(name.length + 1)
      .trim()
    if (value) return value.startsWith('[') ? listOf(value) : [unquote(value)]
    const found = []
    for (const line of lines.slice(at + 1)) {
      const item = line.trim()
      if (indentOf(line) <= indent && !item.startsWith('-')) break
      const part = /^(?:-\s*(?:name:\s*)?|(?:value|name):\s*)(.+)$/.exec(item)
      if (part) found.push(unquote(part[1].trim()))
    }
    return found
  }
  const [title] = field('title')
  const authors = field('author')
  const [date] = field('date')
  return {
    author: authors.join('; ').slice(0, MAX_TEXT) || undefined,
    title: title?.slice(0, MAX_TEXT),
    year: /^\d{4}/.exec(date)?.[0],
  }
}
