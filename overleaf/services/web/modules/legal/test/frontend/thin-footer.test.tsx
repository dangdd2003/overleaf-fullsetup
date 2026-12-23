import { expect } from 'chai'
import { render, screen } from '@testing-library/react'
import ThinFooter from '@/shared/components/footer/thin-footer'
import type { FooterMetadata } from '@/shared/components/types/footer-metadata'

const footer: FooterMetadata = {
  showThinFooter: true,
  showPoweredBy: true,
  translatedLanguages: { en: 'English' },
  leftItems: [],
  rightItems: [],
}

describe('<ThinFooter /> legal link', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      ...window.metaAttributesCache.get('ol-ExposedSettings'),
      env: 'server-ce',
    })
  })

  it('shows the link next to the CE copyright notice when enabled', function () {
    render(<ThinFooter {...footer} showLegal />)
    const link = screen.getByRole('link', { name: 'Privacy and Terms' })
    expect(link.getAttribute('href')).to.equal('/legal')
    screen.getByText(/Overleaf Community Edition™ is a free/)
  })

  it('hides the link when disabled', function () {
    render(<ThinFooter {...footer} showLegal={false} />)
    expect(screen.queryByRole('link', { name: 'Privacy and Terms' })).to.be.null
  })

  it('does not repeat a /legal link set in the footer settings', function () {
    render(
      <ThinFooter
        {...footer}
        showLegal
        leftItems={[{ text: 'Our terms', url: '/legal' }]}
      />
    )
    screen.getByRole('link', { name: 'Our terms' })
    expect(screen.queryByRole('link', { name: 'Privacy and Terms' })).to.be.null
  })
})
