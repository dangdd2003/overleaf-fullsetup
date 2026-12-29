import path from 'path-browserify'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import { WordCountData } from '@/features/word-count-modal/components/word-count-data'
import type { IncludedFile } from '@/features/source-editor/utils/walk-included-files'
import type { Context } from './count-words-in-file'

// #footnote[…], and arguments such as caption: […]
const contexts: Record<string, Context> = {
  footnote: 'footnote',
  caption: 'caption',
  abstract: 'abstract',
}

const isText = /^((heading|strong|emphasis)( |$))*$/

/** The text of a Typst file. Adds its headings and math to the counts. */
export const readTypstText = (
  data: WordCountData,
  { docPath, content }: Pick<IncludedFile, 'docPath' | 'content'>,
  recurse: (includePath: string) => void
): Partial<Record<Context, string>> => {
  const texts: Partial<Record<Context, string>> = {}
  // the context of each content block that is open, by its depth
  const blocks: Context[] = ['text']
  let context: Context = 'text'
  let name = ''

  const add = (text: string) => {
    texts[context] = (texts[context] ?? '') + text
  }

  walkTypst(content, {
    token: ({ to, value, stack, style }) => {
      // the blocks that have closed
      if (blocks.length > stack.length) blocks.length = stack.length
      const depth = stack.length - 1
      const { type } = stack[depth]
      const styles = style ?? ''

      if (styles === 'squareBracket' && value === '[') {
        const around = blocks.slice(0, depth).findLast(Boolean) ?? 'text'
        blocks.length = depth
        blocks[depth] = contexts[name] ?? around
      } else if (value === '$' && type === 'math') {
        if (/\s/.test(content.charAt(to))) data.mathDisplay++
        else data.mathInline++
      } else if (styles === 'string' && name === 'include' && value !== '"') {
        // from the folder of the file, or with a "/" from that of the project
        recurse(path.resolve(path.dirname(`/${docPath}`), value).slice(1))
      }

      const isHeading = styles.startsWith('heading')
      context = isHeading ? 'header' : (blocks[depth] ?? 'text')
      if (type !== 'markup' || !isText.test(styles)) {
        add(' ')
        if (/^(keyword|tagName|variableName)$/.test(styles)) {
          name = value.replace(/^#/, '')
        }
      } else if (isHeading && /^=+$/.test(value)) {
        data.headers++
      } else if (value !== '*' && value !== '_') {
        add(value)
        name = ''
      }
    },
    newline: () => add(' '),
  })

  return texts
}
