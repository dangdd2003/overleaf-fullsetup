import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { usePythonExecutionContext } from '../../../context/python-execution-context'
import { usePythonTools } from '../../../use-python-tools'

export default function PythonOutputPane({ docId }: { docId: string }) {
  const { t } = useTranslation()
  const { write, trackedWrite } = usePermissionsContext()
  const { getPythonRunner } = usePythonExecutionContext()
  const pythonRunner = useMemo(
    () => getPythonRunner(docId),
    [docId, getPythonRunner]
  )
  const { status, output, accessDenied } = useSyncExternalStore(
    pythonRunner.subscribe,
    pythonRunner.getState
  )
  const { format, formatFailed } = usePythonTools(docId)
  const outputRef = useRef<HTMLDivElement>(null)

  const followOutput = useRef(true)

  useEffect(() => {
    followOutput.current = true
  }, [docId])

  useEffect(() => {
    if (!output.length) followOutput.current = true
    if (followOutput.current && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight
    }
  }, [docId, output])

  return (
    <div className="python-output-pane">
      <div className="python-output-toolbar">
        {status !== 'idle' ? (
          <OLButton
            variant="danger"
            size="sm"
            leadingIcon="stop"
            aria-label={t('stop_python_execution')}
            onClick={() => pythonRunner.interrupt()}
          >
            {t('stop')}
          </OLButton>
        ) : (
          <OLButton
            variant="primary"
            size="sm"
            leadingIcon="play_arrow"
            aria-label={t('run_python_code')}
            onClick={() => pythonRunner.run()}
          >
            {t('run')}
          </OLButton>
        )}
        {format && (write || trackedWrite) && (
          <OLButton variant="secondary" size="sm" onClick={format}>
            {t('format_code')}
          </OLButton>
        )}
      </div>
      <div
        className="python-output"
        role="log"
        ref={outputRef}
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget
          followOutput.current = scrollHeight - scrollTop - clientHeight <= 2
        }}
      >
        {accessDenied && (
          <div className="python-output-info">
            {t('python_runner_unavailable_for_account')}
          </div>
        )}
        {output.map(({ stream, text }, index) => (
          <div key={index} className={`python-output-${stream}`}>
            {text}
          </div>
        ))}
        {formatFailed && (
          <div className="python-output-stderr">{t('format_code_failed')}</div>
        )}
        {status === 'waiting' && (
          <div className="python-output-info">
            {t('python_waiting_for_run')}
          </div>
        )}
        {status === 'loading' && (
          <div className="python-output-info">
            {t('loading_python_runtime')}
          </div>
        )}
        {status === 'idle' && !accessDenied && output.length === 0 && (
          <div className="python-output-info">
            {t('run_current_script_to_see_output')}
          </div>
        )}
      </div>
    </div>
  )
}
