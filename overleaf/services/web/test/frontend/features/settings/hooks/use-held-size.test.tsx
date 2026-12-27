import { render, screen } from '@testing-library/react'
import { expect } from 'chai'
import { useHeldSize } from '@/features/settings/hooks/use-held-size'

const KEY = 'settings.size.row'

function Row({ loading }: { loading: boolean }) {
  return <div data-testid="row" ref={useHeldSize('row', loading)} />
}

function hold(viewport: number) {
  localStorage.setItem(
    KEY,
    JSON.stringify({ viewport, width: 300, height: 120 })
  )
}

describe('useHeldSize', function () {
  afterEach(function () {
    localStorage.removeItem(KEY)
  })

  it('holds the last size only while loading', function () {
    hold(window.innerWidth)
    const { rerender } = render(<Row loading />)
    const { style } = screen.getByTestId('row')
    expect(style.minHeight).to.equal('120px')
    expect(style.minWidth).to.equal('300px')
    rerender(<Row loading={false} />)
    expect(style.minHeight).to.equal('')
    expect(style.minWidth).to.equal('')
  })

  it('ignores a size from another window width, and a first visit', function () {
    hold(window.innerWidth + 1)
    const { unmount } = render(<Row loading />)
    expect(screen.getByTestId('row').style.minHeight).to.equal('')
    unmount()
    localStorage.removeItem(KEY)
    render(<Row loading />)
    expect(screen.getByTestId('row').style.minHeight).to.equal('')
  })
})
