import { screen, render } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import userEvent from '@testing-library/user-event'
import { SettingsModalProvider } from '@/features/ide-settings/context/settings-modal-context'
import {
  EditorProviders,
  projectDefaults,
} from '../../../helpers/editor-providers'
import TypstVersionSetting from '@/features/ide-settings/components/compiler-settings/typst-version-setting'

describe('<TypstVersionSetting />', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex', 'typst'])
    window.metaAttributesCache.set('ol-typstVersions', ['0.15.1', '0.12.0'])
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-safeCompilers')
    window.metaAttributesCache.delete('ol-typstVersions')
  })

  const renderSetting = (compiler: 'typst' | 'pdflatex') =>
    render(
      <EditorProviders compiler={compiler}>
        <SettingsModalProvider>
          <TypstVersionSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )

  it('is not there for LaTeX', function () {
    renderSetting('pdflatex')
    expect(screen.queryByLabelText('Typst version')).to.not.exist
  })

  it('shows the newest first and saves another one', async function () {
    renderSetting('typst')
    const save = fetchMock.post('express:/project/:projectId/settings', 200)
    const select = screen.getByLabelText<HTMLSelectElement>('Typst version')
    expect(select.value).to.equal('0.15.1')
    expect([...select.options].map(option => option.text)).to.deep.equal([
      '0.15.1',
      '0.12.0',
    ])
    await userEvent.selectOptions(select, '0.12.0')
    expect(
      save.callHistory.called(`/project/${projectDefaults._id}/settings`, {
        body: { typstVersion: '0.12.0' },
      })
    ).to.be.true
  })
})
