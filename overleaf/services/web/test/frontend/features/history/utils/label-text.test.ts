import { expect } from 'chai'
import type { TFunction } from 'i18next'
import { labelText } from '../../../../../frontend/js/features/history/utils/label'

describe('labelText', function () {
  const t = ((key: string) => key) as unknown as TFunction

  it('translates automatic labels and keeps the text of the others', function () {
    expect(
      labelText({ automatic: 'ai-edit', comment: 'Before AI edits' }, t)
    ).to.equal('history_label_before_ai_edits')
    expect(
      labelText({ automatic: 'ai-rewind', comment: 'Before AI rewind' }, t)
    ).to.equal('history_label_before_ai_rewind')
    expect(labelText({ comment: 'Before AI edits' }, t)).to.equal(
      'Before AI edits'
    )
  })
})
