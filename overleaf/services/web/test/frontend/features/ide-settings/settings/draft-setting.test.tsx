import { screen, within, render } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { SettingsModalProvider } from '@/features/ide-settings/context/settings-modal-context'
import {
  EditorProviders,
  projectDefaults,
} from '../../../helpers/editor-providers'
import userEvent from '@testing-library/user-event'
import DraftSetting from '@/features/ide-settings/components/compiler-settings/draft-setting'

describe('<DraftSetting />', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-splitTestVariants')
    window.metaAttributesCache.delete('ol-canUsePng2Pdf')
    window.metaAttributesCache.delete('ol-canUseCurrentPageCompile')
    localStorage.clear()
    fetchMock.removeRoutes().clearHistory()
  })

  it('each option is shown and can be selected', async function () {
    render(
      <EditorProviders>
        <SettingsModalProvider>
          <DraftSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )

    const select = screen.getByLabelText('Compile mode')

    const options = [
      { label: 'Normal', value: 'normal', draft: false },
      { label: 'Fast [draft]', value: 'fast_draft', draft: true },
    ]
    for (const option of options) {
      const optionElement = within(select).getByText(option.label)
      expect(optionElement.getAttribute('value')).to.equal(option.value)
      await userEvent.selectOptions(select, [optionElement])
      expect(!!localStorage.getItem(`draft:${projectDefaults._id}`)).to.equal(
        option.draft
      )
    }
  })

  describe('with Current page compile', function () {
    const saved = (key: string) =>
      localStorage.getItem(`${key}:${projectDefaults._id}`) === 'true'

    function renderSetting(
      project: Partial<Parameters<typeof EditorProviders>[0]> = {}
    ) {
      window.metaAttributesCache.set('ol-canUseCurrentPageCompile', true)
      render(
        <EditorProviders {...project}>
          <SettingsModalProvider>
            <DraftSetting />
          </SettingsModalProvider>
        </EditorProviders>
      )
      const select = screen.getByLabelText<HTMLSelectElement>('Compile mode')
      const labels = [...select.options].map(option => option.text)
      return { select, labels }
    }

    it('offers one of three modes', async function () {
      const { select, labels } = renderSetting()
      expect(labels).to.deep.equal(['Normal', 'Current page', 'Fast [draft]'])
      expect(select.options[1].disabled).to.be.false

      await userEvent.selectOptions(select, 'current_page')
      expect(select.value).to.equal('current_page')
      expect(saved('current_page_mode')).to.be.true
      screen.getByText('Faster. Compiles just the pages you’re viewing.')

      await userEvent.selectOptions(select, 'fast_draft')
      expect(select.value).to.equal('fast_draft')
      expect(saved('draft')).to.be.true
      expect(saved('current_page_mode')).to.be.false

      await userEvent.selectOptions(select, 'current_page')
      expect(saved('draft')).to.be.false
      await userEvent.selectOptions(select, 'normal')
      expect(select.value).to.equal('normal')
      expect(saved('current_page_mode')).to.be.false
    })

    for (const project of [
      { compiler: 'latex' as const },
      { imageName: 'texlive-full:2021.1' },
    ]) {
      it(`does not offer it with ${Object.values(project)}`, function () {
        const { labels } = renderSetting(project)
        expect(labels).to.deep.equal(['Normal', 'Fast [draft]'])
      })
    }
  })

  it('offers a Typst project draft mode, but not Current page', function () {
    window.metaAttributesCache.set('ol-safeCompilers', ['typst'])
    window.metaAttributesCache.set('ol-canUseCurrentPageCompile', true)
    render(
      <EditorProviders compiler="typst">
        <SettingsModalProvider>
          <DraftSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )
    const select = screen.getByLabelText<HTMLSelectElement>('Compile mode')
    expect([...select.options].map(option => option.text)).to.deep.equal([
      'Normal',
      'Fast [draft]',
    ])
    window.metaAttributesCache.delete('ol-safeCompilers')
  })

  it('does not persist a project setting when switching to draft mode', async function () {
    // Draft is a local-only setting; toggling it must not touch the shared
    // project-wide Optimise images (recommended) preference.
    window.metaAttributesCache.set('ol-canUsePng2Pdf', true)
    render(
      <EditorProviders>
        <SettingsModalProvider>
          <DraftSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )

    const saveSettingsMock = fetchMock.post(
      `express:/project/:projectId/settings`,
      { status: 200 },
      { delay: 0 }
    )

    const select = screen.getByLabelText('Compile mode')
    await userEvent.selectOptions(select, [
      within(select).getByText('Fast [draft]'),
    ])

    expect((select as HTMLSelectElement).value).to.equal('fast_draft')
    expect(localStorage.getItem(`draft:${projectDefaults._id}`)).to.equal(
      'true'
    )
    expect(
      saveSettingsMock.callHistory.called(
        `/project/${projectDefaults._id}/settings`
      )
    ).to.be.false
  })
})
