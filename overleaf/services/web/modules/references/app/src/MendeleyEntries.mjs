// Mendeley's BibTeX export carries no document ids, which folders and sync
// need, so documents are read as JSON and converted here.

const TYPES = {
  journal: 'article',
  magazine_article: 'article',
  newspaper_article: 'article',
  book: 'book',
  book_section: 'incollection',
  encyclopedia_article: 'incollection',
  conference_proceedings: 'inproceedings',
  report: 'techreport',
  working_paper: 'techreport',
  thesis: 'phdthesis',
  patent: 'patent',
  web_page: 'online',
  computer_program: 'software',
}

// Where the publication outlet goes
const SOURCE_FIELD = {
  article: 'journal',
  incollection: 'booktitle',
  inproceedings: 'booktitle',
}

const SPECIAL = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
}

export const escapeLatex = text =>
  String(text)
    .replace(/[\\{}~^&%$#_]/g, char => SPECIAL[char] ?? `\\${char}`)
    .replace(/\s+/g, ' ')
    .trim()

const people = list =>
  (list ?? [])
    .map(({ first_name: first, last_name: last }) =>
      // Braces keep an organisation from being split into names
      first
        ? `${escapeLatex(last)}, ${escapeLatex(first)}`
        : `{${escapeLatex(last)}}`
    )
    .join(' and ')

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')

/** What a search result shows, from a document without its bibliographic view. */
export const documentToResult = doc => ({
  key: '',
  fields: {
    title: escapeLatex(doc.title ?? ''),
    author: people(doc.authors),
    journal: escapeLatex(doc.source ?? ''),
    year: String(doc.year ?? ''),
    doi: doc.identifiers?.doi ?? '',
  },
})

/** @returns {{ type: string, key: string, fields: {name: string, value: string}[] }} */
export function documentToEntry(doc) {
  const type = TYPES[doc.type] ?? 'misc'
  const identifiers = doc.identifiers ?? {}
  const text = value => (value ? escapeLatex(value) : '')
  const fields = {
    author: people(doc.authors),
    title: text(doc.title),
    [SOURCE_FIELD[type] ?? 'howpublished']: text(doc.source),
    year: text(doc.year),
    month: MONTHS[doc.month - 1] ?? '',
    volume: text(doc.volume),
    number: text(type === 'techreport' ? doc.revision : doc.issue),
    pages: text(doc.pages).replace(/(\d)\s*[-–—]\s*(\d)/g, '$1--$2'),
    chapter: text(doc.chapter),
    edition: text(doc.edition),
    editor: people(doc.editors),
    translator: people(doc.translators),
    series: text(doc.series),
    publisher: text(doc.publisher),
    address: text(doc.city),
    [type === 'phdthesis' ? 'school' : 'institution']: text(doc.institution),
    language: text(doc.language),
    doi: identifiers.doi,
    isbn: identifiers.isbn,
    issn: identifiers.issn,
    pmid: identifiers.pmid,
    ...(identifiers.arxiv && {
      eprint: identifiers.arxiv.replace(/^arxiv:/i, ''),
      archiveprefix: 'arXiv',
    }),
    url: doc.websites?.[0]?.replace(
      /[{}\s\\]/g,
      char => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`
    ),
    urldate: doc.accessed?.slice(0, 10),
    abstract: text(doc.abstract),
    keywords: (doc.keywords ?? []).map(escapeLatex).join(', '),
  }
  return {
    type,
    key: (doc.citation_key ?? '').replace(/[\s"#%'(),={}\\]/g, ''),
    fields: Object.entries(fields)
      .filter(([, value]) => value)
      .map(([name, value]) => ({ name, value })),
  }
}
