import { parseBibtexItems } from '../../../../shared/bibtex/parser/bibtex-stream-parser.mts'

/**
 * Field values are kept as raw BibTeX content without the outer delimiters.
 * @string macros are expanded, so a stored value is always one literal.
 */

// Predefined in every BibTeX style, so they must stay undelimited
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const MONTH = new RegExp(`^(${MONTHS.join('|')})$`, 'i')

/** Splits a value on top-level '#' signs, keeping braced parts whole. */
function splitConcatenation(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '{') depth++
    else if (char === '}') depth--
    else if (char === '#' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

function literalInside(part) {
  if (part.startsWith('{') && part.endsWith('}')) {
    let depth = 0
    for (let i = 0; i < part.length; i++) {
      if (part[i] === '{') depth++
      else if (part[i] === '}') depth--
      if (depth === 0 && i < part.length - 1) return null
    }
    return part.slice(1, -1)
  }
  if (part.startsWith('"') && part.endsWith('"') && part.length >= 2) {
    return part.slice(1, -1)
  }
  return null
}

/** Resolves a value's concatenation to one literal, using known @strings. */
function resolveValue(expression, strings) {
  let out = ''
  for (const part of splitConcatenation(expression)) {
    const literal = literalInside(part)
    if (literal !== null) {
      out += literal
    } else if (/^\d+$/.test(part)) {
      out += part
    } else if (strings.has(part.toLowerCase())) {
      out += strings.get(part.toLowerCase())
    } else {
      // An unknown macro, or a month name such as jan
      out += part
    }
  }
  return out
}

/** @returns {{type: string, key: string, fields: {name: string, value: string}[]}[]} */
export function parseBibtex(text) {
  const items = parseBibtexItems(String(text ?? ''))
  const strings = new Map()
  const entries = []
  for (const item of items) {
    if (item.kind === 'namedString') {
      strings.set(
        item.name.toLowerCase(),
        resolveValue(item.value.toString(), strings)
      )
    } else if (item.kind === 'entry') {
      const { entry } = item
      const fields = []
      for (const [name, value] of entry.fields) {
        fields.push({
          name: name.toLowerCase(),
          value: resolveValue(value.toString(), strings),
        })
      }
      entries.push({
        type: entry.type.toLowerCase(),
        key: entry.key,
        fields,
      })
    }
  }
  return entries
}

/** @param {{type: string, key: string, fields: ({name: string, value: string}[] | Record<string, string>)}} entry */
export function toBibtex({ type, key, fields }) {
  const list = Array.isArray(fields)
    ? fields
    : Object.entries(fields ?? {}).map(([name, value]) => ({ name, value }))
  const lines = list
    .filter(({ value }) => value !== undefined && value !== '')
    .map(({ name, value }) => {
      const text = String(value)
      const bare =
        /^\d+$/.test(text) ||
        (name.toLowerCase() === 'month' && MONTH.test(text))
      return `  ${name.toLowerCase()} = ${bare ? text : `{${text}}`}`
    })
  const body = lines.length ? `,\n${lines.join(',\n')}\n` : ',\n'
  return `@${type}{${key}${body}}\n`
}

// BibLaTeX field names that BibTeX styles do not know. BibLaTeX reads the
// BibTeX name of each one too.
const BIBTEX_NAMES = { journaltitle: 'journal', location: 'address' }
const THESIS_TYPES = { phdthesis: 'phdthesis', mathesis: 'mastersthesis' }

/**
 * An entry with BibLaTeX fields, such as Zotero's, in the names that both
 * BibTeX and BibLaTeX read. Each value is in one field only, as BibLaTeX warns
 * about a year next to a date.
 * @param {{type: string, key: string, fields: {name: string, value: string}[]}} entry
 */
export function toSharedFields({ type, key, fields }) {
  const valueOf = name => fields.find(field => field.name === name)?.value
  const has = name => Boolean(valueOf(name))
  const thesis =
    type === 'thesis' ? THESIS_TYPES[valueOf('type') ?? 'phdthesis'] : undefined
  const names = {
    ...BIBTEX_NAMES,
    ...(thesis && { institution: 'school' }),
    ...(type === 'inproceedings' && { eventtitle: 'booktitle' }),
  }
  return {
    type: thesis ?? (type === 'report' ? 'techreport' : type),
    key,
    fields: fields.flatMap(({ name, value }) => {
      if (name === 'date' && !has('year')) {
        const [, year, month] = /^(\d{4})(?:-(\d{2}))?/.exec(value) ?? []
        if (!year) return [{ name, value }]
        const macro = MONTHS[Number(month) - 1]
        return [
          { name: 'year', value: year },
          ...(macro && !has('month') ? [{ name: 'month', value: macro }] : []),
        ]
      }
      if (thesis && name === 'type') return []
      const shared = names[name]
      return [{ name: shared && !has(shared) ? shared : name, value }]
    }),
  }
}
