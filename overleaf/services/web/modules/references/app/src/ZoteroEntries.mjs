import { parseBibtex } from './BibtexCodec.mjs'

const citationKeyOf = data =>
  data?.citationKey ||
  /^Citation Key:\s*(\S+)\s*$/im.exec(data?.extra ?? '')?.[1] ||
  ''

/**
 * Zotero's own BibLaTeX of an item, key included: the citation key set in
 * Zotero, else the one its export makes ("lecun_deep_2015").
 */
export function zoteroItemToEntry({ biblatex }) {
  const [entry] = parseBibtex(biblatex ?? '')
  return entry ?? null
}

const NOT_REFERENCES = ['attachment', 'note', 'annotation']

const personOf = ({ name, firstName, lastName }) =>
  // Braces keep an organisation from being split into names
  name ? `{${name}}` : [lastName, firstName].filter(Boolean).join(', ')

/** What a search result shows, from the item's JSON. Null for a note or file. */
export function zoteroItemToResult({ data, meta }) {
  if (!data || NOT_REFERENCES.includes(data.itemType)) return null
  const creators = data.creators ?? []
  const authors = creators.filter(
    ({ creatorType }) => creatorType === 'author'
  )
  const title =
    data.title || data.caseName || data.nameOfAct || data.subject || ''
  return {
    key: citationKeyOf(data),
    fields: {
      // Titles can have markup such as <i>
      title: title.replace(/<\/?(i|b|sub|sup|span)\b[^>]*>/gi, ''),
      author: (authors.length > 0 ? authors : creators)
        .map(personOf)
        .join(' and '),
      journal: data.publicationTitle || data.proceedingsTitle || '',
      year: /\b\d{4}\b/.exec(meta?.parsedDate || data.date || '')?.[0] ?? '',
      doi: data.DOI ?? '',
    },
  }
}
