import { expect } from 'chai'
import i18next from 'i18next'
import Uppy from '@uppy/core'
import en from '../../../../locales/en.json'
import vi from '../../../../locales/vi.json'
import { getUppyLocale } from '@/shared/utils/uppy-locale'

describe('getUppyLocale', function () {
  function uppyIn(language: string, strings: Record<string, string>) {
    const i18n = i18next.createInstance()
    i18n.init({
      lng: language,
      initImmediate: false,
      compatibilityJSON: 'v3',
      interpolation: { prefix: '__', suffix: '__' },
      resources: { [language]: { translation: strings } },
    })
    // Uppy's types leave out the i18n method its plugins call
    return new Uppy({ locale: getUppyLocale(i18n.t) }) as unknown as {
      i18n: (key: string, options?: Record<string, unknown>) => string
    }
  }

  it('gives Uppy the page language and keeps its placeholders', function () {
    const uppy = uppyIn('vi', vi)
    expect(uppy.i18n('youCanOnlyUploadFileTypes', { types: '.zip' })).to.equal(
      'Bạn chỉ có thể tải lên: .zip'
    )
    expect(uppy.i18n('uploadFailed')).to.equal(vi.upload_failed)
  })

  it('keeps the singular and plural forms', function () {
    const uppy = uppyIn('en', en)
    expect(uppy.i18n('xFilesSelected', { smart_count: 1 })).to.equal(
      '1 file selected'
    )
    expect(uppy.i18n('xFilesSelected', { smart_count: 3 })).to.equal(
      '3 files selected'
    )
  })
})
