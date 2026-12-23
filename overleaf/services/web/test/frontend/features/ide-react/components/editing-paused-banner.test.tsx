import { expect } from 'chai'
import sinon from 'sinon'
import { render, screen } from '@testing-library/react'
import { EditingPausedBanner } from '@/features/ide-react/components/toolbar/editing-paused-banner'
import * as UnsavedDocs from '@/features/ide-react/context/unsaved-docs-context'
import * as IdeReact from '@/features/ide-react/context/ide-react-context'
import * as SplitTest from '@/shared/context/split-test-context'

describe('<EditingPausedBanner/>', function () {
  afterEach(function () {
    sinon.restore()
  })

  function renderBanner({
    locked,
    enabled = true,
  }: {
    locked: boolean
    enabled?: boolean
  }) {
    sinon.stub(SplitTest, 'useFeatureFlag').returns(enabled)
    sinon
      .stub(IdeReact, 'useIdeReactContext')
      .returns({ outOfSync: false } as never)
    sinon.stub(UnsavedDocs, 'useUnsavedDocsContext').returns({
      unsavedDocs: new Map(),
      isSavingStalled: false,
      isLocked: locked,
    })
    return render(<EditingPausedBanner />)
  }

  it('explains that editing is paused when locked', function () {
    renderBanner({ locked: true })
    screen.getByRole('alert')
    screen.getByText('Editing paused')
  })

  it('shows nothing while editing is allowed', function () {
    renderBanner({ locked: false })
    expect(screen.queryByRole('alert')).to.be.null
  })

  it('shows nothing when offline editing is off', function () {
    renderBanner({ locked: true, enabled: false })
    expect(screen.queryByRole('alert')).to.be.null
  })
})
