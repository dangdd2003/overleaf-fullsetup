import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import { MathProblems, renderMath } from '../../equation/math-render'

type PreviewState =
  | { status: 'rendering' }
  | { status: 'ready'; problems: MathProblems }
  | { status: 'unavailable' }

/** The math as it will look, typeset by the editor's own MathJax. */
export function MathPreview({
  tex,
  display,
  definitions,
  typst = false,
  onFailed,
}: {
  tex: string
  display: boolean
  definitions: string
  /** The math was written in Typst. */
  typst?: boolean
  /** The `tex` that could not be typeset, or null once it was. */
  onFailed?: (tex: string | null) => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<PreviewState>({ status: 'rendering' })

  useEffect(() => {
    const element = ref.current
    if (!element) return
    let cancelled = false
    setState({ status: 'rendering' })
    renderMath(element, tex, display, definitions).then(
      problems => {
        if (cancelled) return
        setState({ status: 'ready', problems })
        onFailed?.(problems.errors.length > 0 ? tex : null)
      },
      () => {
        if (cancelled) return
        setState({ status: 'unavailable' })
        onFailed?.(tex)
      }
    )
    return () => {
      cancelled = true
    }
  }, [tex, display, definitions, onFailed])

  return (
    <div className={classNames('ai-equation-preview', { 'is-inline': !display })}>
      <div ref={ref} className="ai-equation-preview-math" role="img" aria-label={tex} />
      {state.status === 'unavailable' && (
        <p className="ai-equation-preview-note">
          {typst
            ? t(
                'ai_assist_equation_preview_unavailable_typst',
                'The preview is unavailable. Check the Typst below.'
              )
            : t(
                'ai_assist_equation_preview_unavailable',
                'The preview is unavailable. Check the LaTeX below.'
              )}
        </p>
      )}
      {state.status === 'ready' &&
        state.problems.errors.map(error => (
          <p key={error} className="ai-equation-preview-error">
            {error}
          </p>
        ))}
    </div>
  )
}
