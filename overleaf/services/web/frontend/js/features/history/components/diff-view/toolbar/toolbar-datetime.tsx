import { Trans } from 'react-i18next'
import { formatHistoryDateTime } from '@/features/history/utils/format-history-date'
import type { HistoryContextValue } from '../../../context/types/history-context-value'

type ToolbarDatetimeProps = {
  selection: HistoryContextValue['selection']
}

export default function ToolbarDatetime({ selection }: ToolbarDatetimeProps) {
  return (
    <div className="history-react-toolbar-datetime">
      {selection.comparing ? (
        <Trans
          i18nKey="comparing_from_x_to_y"
          // eslint-disable-next-line react/jsx-key
          components={[<time className="history-react-toolbar-time" />]}
          values={{
            startTime: formatHistoryDateTime(
              selection.updateRange?.fromVTimestamp,
              'Do MMMM · h:mm a'
            ),
            endTime: formatHistoryDateTime(
              selection.updateRange?.toVTimestamp,
              'Do MMMM · h:mm a'
            ),
          }}
          shouldUnescape
          tOptions={{ interpolation: { escapeValue: true } }}
        />
      ) : (
        <Trans
          i18nKey="viewing_x"
          // eslint-disable-next-line react/jsx-key
          components={[<time className="history-react-toolbar-time" />]}
          values={{
            endTime: formatHistoryDateTime(
              selection.updateRange?.toVTimestamp,
              'Do MMMM · h:mm a'
            ),
          }}
          shouldUnescape
          tOptions={{ interpolation: { escapeValue: true } }}
        />
      )}
    </div>
  )
}
