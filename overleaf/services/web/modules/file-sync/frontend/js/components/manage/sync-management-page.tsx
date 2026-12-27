import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLCard from '@/shared/components/ol/ol-card'
import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import {
  FlashNotification,
  type Flash,
} from '@modules/template-gallery/frontend/js/components/shared/flash'
import SyncedProjects from './synced-projects'

// /user/sync
export default function SyncManagementPage() {
  const { t } = useTranslation()
  const [flash, setFlash] = useState<Flash | null>(null)
  useAutoDismiss(Boolean(flash), () => setFlash(null), ACTION_NOTICE_MS, flash)

  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('sync_management_title')}</h1>
          </div>
          {flash ? (
            <FlashNotification flash={flash} onDismiss={() => setFlash(null)} />
          ) : null}
          <SyncedProjects onFlash={setFlash} />
        </OLCard>
      </div>
    </div>
  )
}
