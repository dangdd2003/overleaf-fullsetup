import type { CSSProperties } from 'react'
import { diffWordsWithSpace } from 'diff'
import type { Preview } from '../types'

function Row({
  kind,
  line,
  before,
  after,
}: {
  kind: 'del' | 'ins'
  line: number
  before: string
  after: string
}) {
  const Tag = kind
  const other = kind === 'del' ? 'added' : 'removed'
  return (
    <Tag>
      <span className="cross-references-diff-line">{line}</span>
      <span className="cross-references-diff-sign" aria-hidden="true">
        {kind === 'del' ? '-' : '+'}
      </span>
      <span className="cross-references-diff-text">
        {diffWordsWithSpace(before, after)
          .filter(part => !part[other])
          .map((part, index) =>
            part.added || part.removed ? (
              <mark key={index}>{part.value}</mark>
            ) : (
              part.value
            )
          )}
      </span>
    </Tag>
  )
}

/** Looks like the diffs of the AI assistant, which can be missing. */
export default function RenameDiff({
  edits,
}: {
  edits: Preview['files'][number]['edits']
}) {
  return (
    <div
      className="cross-references-diff"
      translate="no"
      // Every row's number is as wide as the longest one, which is the last
      style={
        {
          '--diff-line-no-chars': String(edits.at(-1)?.line).length,
        } as CSSProperties
      }
    >
      {edits.map((edit, index) => (
        <div key={index}>
          <Row kind="del" {...edit} />
          <Row kind="ins" {...edit} />
        </div>
      ))}
    </div>
  )
}
