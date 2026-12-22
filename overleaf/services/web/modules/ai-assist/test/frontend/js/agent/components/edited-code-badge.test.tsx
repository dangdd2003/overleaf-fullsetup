import { expect } from 'chai'
import { render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { EditedCodeBadge } from '../../../../../frontend/js/features/ai-assist/components/agent/edited-code-badge'

describe('EditedCodeBadge translations', function () {
  it('renders English defaults with file names and counts when resources are missing', function () {
    const i18n = i18next.createInstance()
    i18n.init({
      lng: 'en',
      resources: {},
      initImmediate: false,
      compatibilityJSON: 'v3',
      interpolation: {
        prefix: '__',
        suffix: '__',
        skipOnVariables: true,
        escapeValue: false,
      },
    })
    const entry = { role: 'assistant', content: '' } as any
    const calls = (paths: string[]) => paths.map((path, index) => ({
      id: String(index),
      name: 'edit_file',
      args: { path },
      result: { status: 'applied' },
    })) as any
    const badge = (paths: string[]) => (
      <I18nextProvider i18n={i18n}>
        <EditedCodeBadge entry={entry} toolCalls={calls(paths)} />
      </I18nextProvider>
    )
    const { rerender } = render(badge(['__total__.tex']))
    expect(screen.getByRole('button').getAttribute('aria-label'))
      .to.equal('View edited code in __total__.tex')
    expect(screen.getByText('in __total__.tex')).to.exist

    rerender(badge(['a.tex', 'b.tex', 'c.tex']))
    expect(screen.getByText('in 3 files')).to.exist

    rerender(badge(['']))
    expect(screen.getByRole('button').getAttribute('aria-label')).to.equal('Edited code')
  })
})
