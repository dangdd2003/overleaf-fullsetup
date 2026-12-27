import classNames from 'classnames'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { FileOperation } from '../../services/types/file-operation'
import OLTag from '@/shared/components/ol/ol-tag'

type FileTreeItemProps = {
  name: string
  operation?: FileOperation
  icons: ReactNode
}

export default function HistoryFileTreeItem({
  name,
  operation,
  icons,
}: FileTreeItemProps) {
  const { t } = useTranslation()
  const operationLabels: Record<FileOperation, string> = {
    added: t('file_action_created'),
    edited: t('file_action_edited'),
    renamed: t('file_action_renamed'),
    removed: t('file_action_deleted'),
  }

  return (
    <div className="history-file-tree-item" role="presentation">
      {icons}
      <div className="history-file-tree-item-name-wrapper">
        <div
          className={classNames('history-file-tree-item-name', {
            strikethrough: operation === 'removed',
          })}
        >
          {name}
        </div>
        {operation && (
          <OLTag className="history-file-tree-item-badge">
            {operationLabels[operation]}
          </OLTag>
        )}
      </div>
    </div>
  )
}
