import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorView } from '@codemirror/view'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import LoadingSpinner from '@/shared/components/loading-spinner'
import { MatchedHitHighlight } from '@modules/full-project-search/frontend/js/components/matched-hit-highlight'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import { getJSON } from '@/infrastructure/fetch-json'
import { signalWithTimeout } from '@/utils/abort-signal'
import { debugConsole } from '@/utils/debugging'
import type { Name, Place, Usages } from '../types'
import FileList from './file-list'

export default function UsagesDialog({
  view,
  projectId,
  docId,
  target: { type, name, module },
  onOpen,
  onClose,
}: {
  view: EditorView
  projectId: string
  /** The open document, when the name depends on it. */
  docId?: string
  target: Name
  onOpen: (place: Place) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const themed = useFeatureFlag('themed-modals')
  const { openDocs } = useEditorManagerContext()
  const [usages, setUsages] = useState<Usages | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const query = new URLSearchParams({ type, name })
    if (docId) query.set('doc_id', docId)
    if (module !== undefined) query.set('module', module)
    const load = async () => {
      // The server reads the documents, so they must have our latest edits
      await openDocs.awaitBufferedOps(signalWithTimeout(signal, 5000))
      const found = await getJSON<Usages>(
        `/project/${projectId}/cross-references/usages?${query}`,
        { signal, swallowAbortError: false }
      )
      if (!signal.aborted) setUsages(found)
    }
    load().catch(error => {
      if (signal.aborted) return
      debugConsole.warn(error)
      setFailed(true)
    })
    return () => controller.abort()
  }, [openDocs, projectId, type, name, docId, module])

  const close = useCallback(() => {
    onClose()
    // The dialog keeps the focus until it has gone
    window.setTimeout(() => view.focus(), 0)
  }, [onClose, view])

  const shown = usages?.files.reduce((sum, file) => sum + file.usages.length, 0)

  return (
    <OLModal
      show
      onHide={close}
      size="lg"
      themed={themed}
      restoreFocus={false}
      returnFocusOnDeactivate={false}
    >
      <OLModalHeader>
        <OLModalTitle>{t('usages_of_name', { name })}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {failed && (
          <Notification
            type="error"
            content={t('generic_something_went_wrong')}
          />
        )}
        {!usages && !failed && <LoadingSpinner />}
        {usages && (
          <p>
            {usages.total === 0
              ? t('no_results_found')
              : [
                  t('project_search_result_count', { count: usages.total }),
                  t('project_search_file_count', {
                    count: usages.fileCount,
                  }),
                ].join(' ')}
            {usages.total > shown! && (
              <>
                <br />
                {t('usages_first_shown', { shown })}
              </>
            )}
          </p>
        )}
        {usages && usages.total > 0 && (
          <FileList
            files={usages.files.map(file => ({
              path: file.path,
              count: file.usages.length,
              content: file.usages.map(
                ({ line, column, text, offset, isDefinition }) => (
                  <button
                    type="button"
                    className="list-group-item matched-file-hit"
                    key={`${line}:${column}`}
                    onClick={() => {
                      close()
                      onOpen({ path: file.path, line, column })
                    }}
                  >
                    <span className="matched-line-number">{line}</span>
                    {isDefinition && (
                      <OLBadge
                        bg="light"
                        text="dark"
                        className="me-2 align-middle"
                      >
                        {t('usages_definition')}
                      </OLBadge>
                    )}
                    <MatchedHitHighlight
                      text={text}
                      hit={{
                        lineIndex: line - 1,
                        matchIndex: offset,
                        // A macro can write a part of the name itself
                        length: text.startsWith(name, offset) ? name.length : 0,
                      }}
                    />
                  </button>
                )
              ),
            }))}
          />
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={close}>
          {t('close')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
