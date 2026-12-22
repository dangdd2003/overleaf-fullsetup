import ZoteroLogo from '@/shared/svgs/zotero-logo'
import MendeleyLogo from '@/shared/svgs/mendeley-logo'
import type { ReferencesProvider } from '../../../types'

export const PROVIDERS: ReferencesProvider[] = ['zotero', 'mendeley']

export const PROVIDER_NAMES: Record<ReferencesProvider, string> = {
  zotero: 'Zotero',
  mendeley: 'Mendeley',
}

export const PROVIDER_LOGOS: Record<ReferencesProvider, typeof ZoteroLogo> = {
  zotero: ZoteroLogo,
  mendeley: MendeleyLogo,
}
