import { useTranslation } from 'react-i18next'
import classnames from 'classnames'
import { BookBookmark } from '@phosphor-icons/react'
import getMeta from '@/utils/meta'

type DsNavLibraryLinkProps = {
  active?: boolean
  inLibrary?: boolean
}

export default function DsNavLibraryLink({ active = false }: DsNavLibraryLinkProps) {
  const { t } = useTranslation()
  if (!getMeta('ol-ExposedSettings')?.references?.library) {
    return null
  }
  return (
    <a
      href="/library"
      className={classnames('ds-nav-page-switcher-item', { active })}
      aria-current={active ? 'page' : undefined}
    >
      <BookBookmark size={20} />
      <span className="ds-nav-page-switcher-item-label">{t('library')}</span>
    </a>
  )
}
