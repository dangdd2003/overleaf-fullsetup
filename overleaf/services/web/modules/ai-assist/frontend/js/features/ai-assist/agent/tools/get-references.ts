import { unusedReferences } from '../../../../../../shared/markdown-scan.mjs'
import { AgentTool } from './registry'

// The result is sent again on every later step
const MAX_UNUSED_ROWS = 300

/** An "@name" reads as one word, any other use as "command key". */
function useText({ command, key }: { command: string; key: string }) {
  if (command === '\\@ref') return `\\@ref(${key})`
  return command === '@' ? `@${key}` : `${command} ${key}`
}

export const getReferencesTool: AgentTool = {
  suspends: false,
  mutates: false,
  spec: {
    name: 'get_references',
    description:
      'Every \\label, \\ref and \\cite in the project, in .typ files every <label>, @key, #ref and #cite, and in Markdown every {#id}, @key and \\@ref, with its file, line and whether it resolves, plus any duplicated labels, the bibliography keys nothing cites (uncitedBibKeys) and the labels nothing refers to (unusedLabels). Pass kind to narrow, or unresolvedOnly to see just what is broken.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['labels', 'refs', 'citations', 'all'],
          description: 'Which kind to return. Defaults to all.',
        },
        unresolvedOnly: {
          type: 'boolean',
          description: 'Return only refs and citations that do not resolve',
        },
      },
      required: [],
    },
  },

  async execute(
    {
      kind = 'all',
      unresolvedOnly = false,
    }: {
      kind?: 'labels' | 'refs' | 'citations' | 'all'
      unresolvedOnly?: boolean
    } = {},
    handle
  ) {
    const index = await handle.index()
    const unused = unusedReferences(index.references)
    const refs = {
      ...index.references,
      uncitedBibKeys: unused.uncitedBibKeys.slice(0, MAX_UNUSED_ROWS),
      unusedLabels: unused.unusedLabels.slice(0, MAX_UNUSED_ROWS),
    }
    const pick = {
      labels: {
        labels: refs.labels,
        duplicateLabels: refs.duplicateLabels,
        unusedLabels: refs.unusedLabels,
      },
      refs: { refs: refs.refs },
      citations: {
        citations: refs.citations,
        bibKeys: refs.bibKeys,
        duplicateBibKeys: refs.duplicateBibKeys,
        incompleteBibEntries: refs.incompleteBibEntries,
        uncitedBibKeys: refs.uncitedBibKeys,
      },
      all: refs,
    }[kind] ?? refs

    if (!unresolvedOnly) return pick

    const filterUnresolved = (uses: any[]) =>
      uses.filter(use => !use.resolved)
    return {
      ...('refs' in pick ? { refs: filterUnresolved(pick.refs as any[]) } : {}),
      ...('citations' in pick
        ? {
            citations: filterUnresolved(pick.citations as any[]),
            duplicateBibKeys: pick.duplicateBibKeys,
            incompleteBibEntries: pick.incompleteBibEntries,
          }
        : {}),
      ...('labels' in pick
        ? { labels: pick.labels, duplicateLabels: pick.duplicateLabels }
        : {}),
      ...('bibKeys' in pick ? { bibKeys: pick.bibKeys } : {}),
    }
  },

  render(result: any) {
    if (result?.error) return JSON.stringify(result)

    const lines: string[] = []
    if (result.labels) {
      lines.push(...result.labels.map((l: any) => `label ${l.key}  ${l.path}:${l.line}`))
      lines.push(...(result.duplicateLabels ?? []).map((k: string) => `DUPLICATE label ${k}`))
    }
    if (result.refs) {
      lines.push(
        ...result.refs.map(
          (r: any) => `${useText(r)}  ${r.path}:${r.line}  ${r.resolved ? 'ok' : 'UNRESOLVED'}`
        )
      )
    }
    if (result.citations) {
      lines.push(
        ...result.citations.map(
          (c: any) => `${useText(c)}  ${c.path}:${c.line}  ${c.resolved ? 'ok' : 'MISSING'}`
        )
      )
    }
    if (result.bibKeys) {
      lines.push(...result.bibKeys.map((b: any) => `bib ${b.key}  ${b.path}:${b.line}`))
    }
    if (Array.isArray(result.duplicateBibKeys)) {
      lines.push(
        ...result.duplicateBibKeys.map((k: string) => `DUPLICATE bib key ${k}`)
      )
    }
    if (Array.isArray(result.incompleteBibEntries)) {
      lines.push(
        ...result.incompleteBibEntries.map(
          (e: any) =>
            `INCOMPLETE bib @${e.key} (${e.type})  ${e.path}:${e.line}  missing: ${e.missing.join(', ')}`
        )
      )
    }
    lines.push(
      ...(result.uncitedBibKeys ?? []).map((k: string) => `UNCITED bib key ${k}`),
      ...(result.unusedLabels ?? []).map((k: string) => `UNUSED label ${k}`)
    )
    return lines.length > 0
      ? lines.join('\n')
      : '(no labels, references, or citations found in project)'
  },
}
