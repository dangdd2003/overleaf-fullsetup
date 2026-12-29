import {
  markdownFrontMatter,
  maskInline,
} from '../language-suggestions/markdown-prose'
import { MaskedBuilder } from '../language-suggestions/masked-text'
import { findingText, Reader } from '../utils/finding-text'
import type { LatexWarning } from './latex-check'

/** What a rewrite of Markdown must keep. */
function markdownParts(text: string) {
  const fences: string[] = []
  const prose: string[] = []
  let block: string[] | null = null
  let mark = ''
  for (const line of text.split('\n')) {
    const fence = /^[ \t>]*(`{3,}|~{3,})/.exec(line)?.[1]
    if (block) {
      block.push(line)
      if (fence?.startsWith(mark)) {
        fences.push(block.join('\n'))
        block = null
      }
    } else if (fence) {
      mark = fence
      block = [line]
    } else {
      prose.push(line)
    }
  }
  if (block) fences.push(block.join('\n'))

  const rest = prose.join('\n')
  const builder = new MaskedBuilder()
  maskInline(
    builder,
    rest,
    Array.from({ length: rest.length }, (_, i) => i),
    true
  )
  const keys: string[] = []
  const math: string[] = []
  for (const { kind, source } of builder.build().placeholders) {
    if (kind === 'M') math.push(source.replace(/\s+/g, ' '))
    // A citation's words may be translated; its keys stay
    else if (kind === 'C') {
      keys.push(...(source.match(/@[\p{L}\p{N}_:./-]+/gu) ?? [source]))
    // An image's alternative text may be rewritten too
    } else keys.push(source.replace(/^!\[[\s\S]*(?=\]\(|\]\[)/, '!['))
  }
  for (const [name] of markdownFrontMatter(text)?.text.matchAll(/^[\w-]+:/gm) ??
    []) {
    keys.push(name)
  }
  return { fences, keys, math }
}

/** How many of `items` are not in `others`, counting repeats. */
function missingFrom(items: string[], others: string[]): string[] {
  const left = new Map<string, number>()
  for (const item of others) left.set(item, (left.get(item) ?? 0) + 1)
  return items.filter(item => {
    const count = left.get(item) ?? 0
    left.set(item, count - 1)
    return count <= 0
  })
}

/** `checkLatex` for Markdown: the same findings, in the same words. */
export function checkMarkdown(
  original: string,
  result: string,
  reader: Reader = 'author'
): LatexWarning[] {
  const say = findingText(reader)
  const before = markdownParts(original)
  const after = markdownParts(result)
  const dropped = (kind: 'droppedKey' | 'environment', command: string) => ({
    kind,
    message: say('ai_assist_latex_key_dropped', '__command__ was dropped', {
      command,
    }),
  })
  const warnings: LatexWarning[] = [
    ...missingFrom(before.fences, after.fences).map(block =>
      dropped('environment', block.split('\n')[0].trim())
    ),
    ...missingFrom(before.keys, after.keys).map(key =>
      dropped('droppedKey', key)
    ),
    ...missingFrom(after.keys, before.keys).map(command => ({
      kind: 'addedKey' as const,
      message: say('ai_assist_latex_key_added', '__command__ was added', {
        command,
      }),
    })),
  ]
  const changed = Math.max(
    missingFrom(before.math, after.math).length,
    missingFrom(after.math, before.math).length
  )
  if (changed > 0) {
    warnings.push({
      kind: 'math',
      message:
        changed === 1
          ? say('ai_assist_latex_math_changed', 'A math expression was changed')
          : say(
              'ai_assist_latex_math_changed_many',
              '__number__ math expressions were changed',
              { number: changed }
            ),
    })
  }
  return warnings
}
