import { PartialFlatOutline } from '@/features/ide-react/context/outline-context'
import { walkTypst } from './walk-typst'

// The headings of the whole document
export const typstOutline = (doc: string): PartialFlatOutline => {
  const items: PartialFlatOutline = []
  let line = 1
  let depth = 0

  walkTypst(doc, {
    token: ({ style, value, stack }) => {
      const item = items[items.length - 1]
      if (item?.line !== line) {
        if (style === 'heading' && value.startsWith('=')) {
          items.push({ level: value.length, title: '', line })
          depth = stack.length
        }
      } else if (stack.length < depth) {
        // the `]` of the content block the heading is in
        depth = Infinity
      } else if (style !== 'comment') {
        item.title += value
      }
    },
    newline: () => line++,
  })

  // without the trailing <label>
  return items.map(item => ({
    ...item,
    title: item.title.replace(/<[^<>\s]+>\s*$/, '').trim(),
  }))
}
