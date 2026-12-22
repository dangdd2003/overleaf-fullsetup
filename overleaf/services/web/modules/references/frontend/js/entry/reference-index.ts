import { parseBibtexItems } from '@shared/bibtex/parser/bibtex-stream-parser.mts'
import { ReferenceIndex } from '@/features/ide-react/references/reference-index'
import type {
  AdvancedReferenceSearchResult,
  Bib2JsonEntry,
  Changes,
} from '@/features/ide-react/references/types'
import { matchesQuery } from '../citations/match'

/** Indexes what the reference search shows, searches and compares. */
export default class CitationReferenceIndex extends ReferenceIndex {
  private entriesByPath = new Map<string, Bib2JsonEntry[]>()

  updateIndex({ updates, deletes }: Changes): void {
    for (const path of deletes) {
      this.entriesByPath.delete(path)
    }
    for (const { path, content } of updates) {
      this.entriesByPath.set(path, this.parseEntries(content))
    }
    this.keys = new Set(this.allEntries().map(entry => entry.EntryKey))
  }

  // bib2json drops the accent commands that the search has to decode
  parseEntries(content: string): Bib2JsonEntry[] {
    // Nor would their names survive the conversion to plain text
    const source = content.replace(/\\((?:La|Bib)?TeX)\b(\{\})?/g, '$1')
    return parseBibtexItems(source).flatMap(item => {
      if (item.kind !== 'entry') return []
      const { entry } = item
      const text = (name: string) => entry.getField(name).toDisplayString()
      return [
        {
          EntryKey: entry.key,
          Fields: {
            author: text('author') || text('editor'),
            title: text('title'),
            journal: text('journal') || text('journaltitle'),
            date: text('date'),
            year: entry.getYear(),
            doi: text('doi'),
          },
        },
      ]
    })
  }

  async search(query: string): Promise<AdvancedReferenceSearchResult> {
    return {
      hits: this.allEntries()
        .filter(entry =>
          matchesQuery({ key: entry.EntryKey, fields: entry.Fields }, query)
        )
        .map(entry => ({ _source: entry })),
    }
  }

  private allEntries() {
    return [...this.entriesByPath.values()].flat()
  }
}
