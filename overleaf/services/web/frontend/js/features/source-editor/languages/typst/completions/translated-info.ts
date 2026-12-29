import i18n from 'i18next'
import descriptions from '../../../../../../../scripts/typst/completion-info.json'

// The generator reuses descriptions for aliases. Use the first Typst path for each.
const keys = new Map<string, string>()
for (const [path, text] of Object.entries(descriptions)) {
  if (!keys.has(text)) {
    keys.set(text, `typst_info_${path.replace(/[.-]/g, '_')}`)
  }
}

function translateDescription(text: string) {
  const html = /^The HTML (<\w+>) element\.$/.exec(text)
  if (html) {
    return i18n.t('typst_info_html_element', {
      tag: html[1],
      defaultValue: text,
    })
  }
  const operator = /^The operator (.+)\.$/.exec(text)
  if (operator) {
    return i18n.t('typst_info_math_operator', {
      name: operator[1],
      defaultValue: text,
    })
  }
  const key = keys.get(text)
  return key ? i18n.t(key, { defaultValue: text }) : text
}

// Static options are built before translations load. Resolve only the visible tip.
export function translatedInfo(info?: string) {
  if (!info) return undefined
  return () => {
    const since = / Since (\d+\.\d+)\.$/.exec(info)
    const text = translateDescription(info.slice(0, since?.index))
    const version = since
      ? i18n.t('typst_info_since_version', {
          version: since[1],
          defaultValue: since[0].trim(),
        })
      : ''
    return document.createTextNode(version ? `${text} ${version}` : text)
  }
}

export function translatedPackageInfo(name: string, info: string) {
  const key = `typst_info_package_${name.replace(/-/g, '_')}`
  return () => document.createTextNode(i18n.t(key, { defaultValue: info }))
}
