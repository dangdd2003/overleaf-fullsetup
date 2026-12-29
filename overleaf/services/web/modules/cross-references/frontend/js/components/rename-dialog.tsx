import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorView } from '@codemirror/view'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import Notification from '@/shared/components/notification'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import { postJSON } from '@/infrastructure/fetch-json'
import { signalWithTimeout } from '@/utils/abort-signal'
import { debugConsole } from '@/utils/debugging'
import type { Name, Preview, RenameResult } from '../types'
import FileList from './file-list'
import RenameDiff from './rename-diff'

type Failure = { error?: string; path?: string }

export default function RenameDialog({
  view,
  projectId,
  docId,
  target: { type, name, module },
  onClose,
}: {
  view: EditorView
  projectId: string
  /** The open document, when the name depends on it: only in Typst. */
  docId?: string
  target: Name
  onClose: () => void
}) {
  const { t } = useTranslation()
  const themed = useFeatureFlag('themed-modals')
  const { openDocs } = useEditorManagerContext()
  const [newName, setNewName] = useState(name)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [skipped, setSkipped] = useState<RenameResult['skipped'] | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const controller = useRef(new AbortController())

  useEffect(() => {
    // Made again when React runs the effect twice
    controller.current = new AbortController()
    inputRef.current?.select()
    return () => controller.current.abort()
  }, [])

  const close = useCallback(() => {
    onClose()
    // The dialog keeps the focus until it has gone
    window.setTimeout(() => view.focus(), 0)
  }, [onClose, view])

  // The name is selected at first, so typing a new one drops a macro's backslash
  const isLatexMacro = type === 'macro' && !docId
  const to = isLatexMacro
    ? newName.trim().replace(/^(?=[^\\])/, '\\')
    : newName.trim()
  const canSubmit = !busy && to !== '' && to !== name

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    const { signal } = controller.current
    const url = `/project/${projectId}/cross-references/rename`
    const body = { type, from: name, to, doc_id: docId, module }
    setBusy(true)
    setFailure(null)
    try {
      // The server reads the documents, so they must have our latest edits
      await openDocs.awaitBufferedOps(signalWithTimeout(signal, 5000))
      if (signal.aborted) return
      if (preview) {
        const files = preview.files.map(({ docId, version }) => ({
          docId,
          version,
        }))
        const result = await postJSON<RenameResult>(url, {
          body: { ...body, files },
        })
        if (signal.aborted) return
        if (result.skipped.length === 0) return close()
        setSkipped(result.skipped)
        setPreview(null)
      } else {
        setPreview(await postJSON<Preview>(`${url}/preview`, { body, signal }))
        setSkipped(null)
      }
    } catch (error: any) {
      if (signal.aborted) return
      debugConsole.warn(error)
      setFailure({ error: error?.data?.error, path: error?.data?.path })
      setSkipped(null)
    }
    setBusy(false)
  }

  const titles = {
    label: t('rename_label', 'Rename label'),
    citation: t('rename_citation_key', 'Rename citation key'),
    macro: docId ? t('rename') : t('rename_macro', 'Rename macro'),
  }
  const errors: Record<string, string> = {
    invalid_name: t(
      'rename_invalid_name',
      "This name has characters that can't be used."
    ),
    not_found: t('rename_nothing_found', 'Nothing to rename was found.'),
    name_taken: t(
      'rename_name_taken',
      'This name is already used in the project.'
    ),
    built_by_macro: failure?.path?.toLowerCase().endsWith('.typ')
      ? t('rename_unresolved_uses')
      : t('rename_built_by_macro'),
    read_only_file: t(
      'rename_read_only_file',
      "This key is in an uploaded or linked .bib file, which can't be edited here."
    ),
  }

  // A rename that has started can't be stopped, and its result is shown
  const renaming = busy && preview !== null
  const reason = failure?.error && errors[failure.error]

  return (
    <OLModal
      show
      onHide={renaming ? () => {} : close}
      size="lg"
      themed={themed}
      // The hover card that opened this is gone: go back to the editor
      restoreFocus={false}
      returnFocusOnDeactivate={false}
    >
      <OLModalHeader>
        <OLModalTitle>{titles[type]}</OLModalTitle>
      </OLModalHeader>
      <OLForm onSubmit={submit}>
        <OLModalBody>
          {skipped ? (
            <>
              <div className="notification-list">
                <Notification
                  type="warning"
                  content={t(
                    'rename_skipped_files',
                    'These files changed in the meantime and were not renamed:'
                  )}
                />
              </div>
              <ul>
                {skipped.map(({ path }) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              {failure && !reason && (
                <div className="notification-list">
                  <Notification
                    type="error"
                    content={t(
                      'generic_something_went_wrong',
                      'Sorry, something went wrong'
                    )}
                  />
                </div>
              )}
              <OLFormGroup controlId="cross-references-new-name">
                <OLFormLabel>{t('new_name', 'New name')}</OLFormLabel>
                <OLFormControl
                  ref={inputRef}
                  type="text"
                  // eslint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={200}
                  value={newName}
                  readOnly={busy}
                  isInvalid={Boolean(reason)}
                  onChange={event => {
                    setNewName(event.target.value)
                    setPreview(null)
                    setFailure(null)
                  }}
                />
                {reason && (
                  <OLFormText type="error" role="alert">
                    {reason}
                    {failure?.path && ` (${failure.path})`}
                  </OLFormText>
                )}
              </OLFormGroup>
              {preview && (
                <>
                  <p>
                    {t(
                      'rename_change_summary',
                      'Changes: __changes__, files: __files__',
                      { changes: preview.total, files: preview.files.length }
                    )}
                  </p>
                  {isLatexMacro && (
                    <OLFormText type="info">
                      {t(
                        'rename_macro_built_names',
                        'Names that are built inside a macro are not renamed.'
                      )}
                    </OLFormText>
                  )}
                  <FileList
                    files={preview.files.map(({ path, count, edits }) => ({
                      path,
                      count,
                      content: <RenameDiff edits={edits} />,
                    }))}
                  />
                </>
              )}
            </>
          )}
        </OLModalBody>
        <OLModalFooter>
          {skipped ? (
            <>
              <OLButton variant="secondary" onClick={close} disabled={busy}>
                {t('close', 'Close')}
              </OLButton>
              <OLButton type="submit" variant="primary" isLoading={busy}>
                {t('rename_show_changes', 'Show changes')}
              </OLButton>
            </>
          ) : (
            <>
              <OLButton variant="secondary" onClick={close} disabled={renaming}>
                {t('cancel', 'Cancel')}
              </OLButton>
              <OLButton
                type="submit"
                variant="primary"
                disabled={!canSubmit}
                isLoading={busy}
                loadingLabel={preview ? t('renaming') : undefined}
              >
                {preview
                  ? t('rename', 'Rename')
                  : t('rename_show_changes', 'Show changes')}
              </OLButton>
            </>
          )}
        </OLModalFooter>
      </OLForm>
    </OLModal>
  )
}
