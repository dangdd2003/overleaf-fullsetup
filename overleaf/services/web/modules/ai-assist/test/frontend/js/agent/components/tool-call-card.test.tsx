import { expect } from 'chai'
import { render, screen } from '@testing-library/react'
import i18next from 'i18next'
import vi from '../../../../../../../locales/vi.json'
import {
  ToolCallCard,
  summarise,
} from '../../../../../frontend/js/features/ai-assist/components/agent/tool-call-card'

describe('ToolCallCard activity summaries', function () {
  it('uses interpolated English defaults when resources are missing', function () {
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
    const summary = (name: string, args: any, result: any) =>
      summarise({ id: '1', name, args, result } as any, i18n.t.bind(i18n))

    expect(summary('get_outline', { section: 'Intro' }, {}).target)
      .to.equal('section "Intro"')
    expect(summary('list_files', { glob: '*.tex' }, {}).target)
      .to.equal('glob *.tex')
    expect(summary('read_connector_result', { id: 'abc', page: 2 }, {}).target)
      .to.equal('abc · page 2')
    expect(summary('search_project', { query: '__count__' }, { hits: [{}] }).target)
      .to.equal('"__count__" — 1 hit')
  })

  it('localizes section, glob, connector page and PDF region labels', function () {
    const i18n = i18next.createInstance()
    i18n.init({
      lng: 'vi',
      resources: { vi: { translation: vi } },
      initImmediate: false,
      compatibilityJSON: 'v3',
      interpolation: { prefix: '__', suffix: '__' },
    })
    const summary = (name: string, args: any, result?: any) =>
      summarise({ id: '1', name, args, result } as any, i18n.t.bind(i18n))

    expect(summary('get_outline', { section: 'Introduction' }, {}).target)
      .to.equal('mục “Introduction”')
    expect(summary('list_files', { glob: '*.tex' }, {}).target)
      .to.equal('mẫu *.tex')
    expect(summary('search_project', { query: '__count__' }, { hits: [{}] }).target)
      .to.equal('"__count__" — 1 kết quả')
    expect(summary('read_connector_result', { id: 'abc', page: 2 }, {}).target)
      .to.equal('abc · trang 2')
    expect(summary('view_compiled_pdf_page', { page: 3, region: 'top' }, {}).target)
      .to.equal('3 (phía trên)')
    expect(summary('view_compiled_pdf_page', { page: 3, region: 'middle' }, {}).target)
      .to.equal('3 (giữa)')
    expect(summary('view_compiled_pdf_page', { page: 3, region: 'full' }, {}).target)
      .to.equal('3')
    expect(
      summarise(
        {
          id: '2',
          name: 'view_compiled_pdf_page',
          args: { page: 3, region: 'bottom' },
        } as any,
        i18n.t.bind(i18n)
      ).target
    ).to.equal('3 (phía dưới)')
  })
})

describe('ToolCallCard failed settings change', function () {
  it('shows a change that returned an error as failed', function () {
    const call = {
      id: 'c1',
      name: 'configure_editor_settings',
      args: { editorTheme: 'monokai' },
      result: { error: 'User not found' },
    }
    const { container } = render(<ToolCallCard call={call as any} />)
    expect(container.textContent).to.match(/failed/i)
  })
})
