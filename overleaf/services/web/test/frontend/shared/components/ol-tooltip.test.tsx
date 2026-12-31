import { expect } from 'chai'
import sinon from 'sinon'
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import OLTooltip from '@/shared/components/ol/ol-tooltip'

function MenuButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <OLTooltip id="menu" description="Insert math" hidden={open}>
        <button type="button" onClick={() => setOpen(true)}>
          open
        </button>
      </OLTooltip>
      <button type="button" onClick={() => setOpen(false)}>
        close
      </button>
    </>
  )
}

describe('OLTooltip', function () {
  let clock: sinon.SinonFakeTimers

  beforeEach(function () {
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(function () {
    clock.restore()
  })

  it('stays away after a click that beat its show delay', function () {
    render(<MenuButton />)
    const button = screen.getByRole('button', { name: 'open' })
    fireEvent.mouseOver(button)
    act(() => {
      clock.tick(100)
    })
    fireEvent.click(button)
    act(() => {
      clock.tick(300)
    })
    fireEvent.mouseOut(button)
    act(() => {
      clock.tick(300)
    })
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    act(() => {
      clock.tick(300)
    })
    expect(screen.queryByRole('tooltip')).to.equal(null)
  })
})
