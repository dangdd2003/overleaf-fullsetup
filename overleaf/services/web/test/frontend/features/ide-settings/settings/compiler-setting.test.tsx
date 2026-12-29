import { screen, within, render, act } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { SettingsModalProvider } from '@/features/ide-settings/context/settings-modal-context'
import {
  EditorProviders,
  projectDefaults,
} from '../../../helpers/editor-providers'
import CompilerSetting from '@/features/ide-settings/components/compiler-settings/compiler-setting'
import userEvent from '@testing-library/user-event'
import { useProjectContext } from '@/shared/context/project-context'

const OPTIONS = [
  {
    label: 'pdfLaTeX',
    value: 'pdflatex',
  },
  {
    label: 'LaTeX',
    value: 'latex',
  },
  {
    label: 'XeLaTeX',
    value: 'xelatex',
  },
  {
    label: 'LuaLaTeX',
    value: 'lualatex',
  },
]

describe('<CompilerSetting />', function () {
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-safeCompilers')
  })

  it('shows the default compiler when PhiTeX is off', function () {
    window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex', 'xelatex'])
    render(
      <EditorProviders compiler="phitex">
        <SettingsModalProvider>
          <CompilerSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )
    // what the server compiles with
    expect(screen.getByLabelText<HTMLSelectElement>('Compiler').value).to.equal(
      'pdflatex'
    )
  })

  it('shows PhiTeX only when the server has it', function () {
    const setting = (
      <EditorProviders>
        <SettingsModalProvider>
          <CompilerSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )
    const { unmount } = render(setting)
    expect(screen.queryByText('PhiTeX')).to.not.exist
    unmount()

    window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex', 'phitex'])
    render(setting)
    expect(
      within(screen.getByLabelText('Compiler'))
        .getByText('PhiTeX')
        .getAttribute('value')
    ).to.equal('phitex')
  })

  describe('Typst', function () {
    let updateProject: ReturnType<typeof useProjectContext>['updateProject']
    const Spy = () => {
      updateProject = useProjectContext().updateProject
      return null
    }

    function renderSetting(
      props: Omit<Parameters<typeof EditorProviders>[0], 'children'> = {}
    ) {
      render(
        <EditorProviders {...props}>
          <SettingsModalProvider>
            <CompilerSetting />
            <Spy />
          </SettingsModalProvider>
        </EditorProviders>
      )
      return screen.getByLabelText<HTMLSelectElement>('Compiler')
    }

    const values = (select: HTMLSelectElement) =>
      [...select.options].map(option => option.value)

    it('offers it where the server has it, for any TeX Live version', function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['typst'])
      const select = renderSetting({ imageName: 'texlive-full:2022.1' })
      expect(values(select)).to.include('typst')
    })

    it('does not call it a LaTeX engine', function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex', 'typst'])
      renderSetting({ compiler: 'typst' })
      expect(screen.queryByText(/LaTeX engine/)).to.not.exist
      act(() => updateProject({ compiler: 'pdflatex' }))
      screen.getByText('The LaTeX engine used for compiling')
    })

    it('shows the default compiler when the site no longer has it', function () {
      const select = renderSetting({ compiler: 'typst' })
      expect(values(select)).to.not.include('typst')
      expect(select.value).to.equal('pdflatex')
    })
  })

  it('each option is shown and can be selected', async function () {
    render(
      <EditorProviders>
        <SettingsModalProvider>
          <CompilerSetting />
        </SettingsModalProvider>
      </EditorProviders>
    )

    const saveSettingsMock = fetchMock.post(
      `express:/project/:projectId/settings`,
      {
        status: 200,
      },
      { delay: 0 }
    )

    const select = screen.getByLabelText('Compiler')

    // Reverse order so we test changing to each option
    for (const option of OPTIONS.reverse()) {
      const optionElement = within(select).getByText(option.label)
      expect(optionElement.getAttribute('value')).to.equal(option.value)
      await userEvent.selectOptions(select, [optionElement])

      expect(
        saveSettingsMock.callHistory.called(
          `/project/${projectDefaults._id}/settings`,
          {
            body: { compiler: option.value },
          }
        )
      ).to.be.true
    }
  })
})
