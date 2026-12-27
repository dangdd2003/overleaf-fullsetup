import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLCard from '@/shared/components/ol/ol-card'
import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { FlashNotification, type Flash } from '../shared/flash'
import MyTemplates from './my-templates'

// /user/templates. Admins have the same list as a tab of /admin/templates.
export default function TemplateManagementPage() {
  const { t } = useTranslation()
  const [flash, setFlash] = useState<Flash | null>(null)
  useAutoDismiss(Boolean(flash), () => setFlash(null), ACTION_NOTICE_MS, flash)

  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('template_gallery_admin_title')}</h1>
          </div>
          {flash ? (
            <FlashNotification flash={flash} onDismiss={() => setFlash(null)} />
          ) : null}
          <MyTemplates onFlash={setFlash} />
        </OLCard>
      </div>
    </div>
  )
}
