import { expect } from 'chai'
import { formatSettingValue } from '../../../../../frontend/js/features/ai-assist/components/agent/setting-labels'

const t: any = (_key: string, fallback: string) => fallback

describe('formatSettingValue', function () {
  it('words raw values the way the settings window does', function () {
    window.metaAttributesCache.set('ol-imageNames', [
      { imageName: 'registry/texlive-full:2024.1', imageDesc: 'TeX Live 2024' },
    ])
    const cases: [string, unknown, string][] = [
      ['overallTheme', 'system', 'System'],
      ['mode', 'none', 'None'],
      ['compiler', 'xelatex', 'XeLaTeX'],
      ['compiler', 'typst', 'Typst'],
      ['imageName', 'registry/texlive-full:2024.1', 'TeX Live 2024'],
      ['draft', false, 'Disabled'],
      ['fontSize', 14, '14px'],
    ]
    for (const [key, value, label] of cases) {
      expect(formatSettingValue(key, value, t), key).to.equal(label)
    }
  })
})
