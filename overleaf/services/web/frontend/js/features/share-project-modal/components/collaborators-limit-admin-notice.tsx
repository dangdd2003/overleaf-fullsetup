import { useTranslation } from 'react-i18next'
import Notification, {
  NotificationType,
} from '@/shared/components/notification'
import { useProjectContext } from '@/shared/context/project-context'

// Shown instead of an upgrade prompt when a site admin set the owner's limit
export default function CollaboratorsLimitAdminNotice({
  className,
  type,
  title,
}: {
  className: string
  type: NotificationType
  title?: string
}) {
  const { t } = useTranslation()
  const { features } = useProjectContext()

  return (
    <div className={className}>
      <Notification
        type={type}
        title={title}
        content={
          <p>
            {t('collaborator_limit_set_by_admin', {
              count: features.collaborators,
            })}
          </p>
        }
      />
    </div>
  )
}
