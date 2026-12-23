import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import { FixCheck } from '../agent/fix-context'

/** What the build after a fix says about it. */
export default function FixCheckNotice({ check }: { check: FixCheck }) {
  const { t } = useTranslation()
  const { targetResolved, newErrors, newErrorCount, remainingErrors } = check
  const verified = check.compiled && targetResolved !== null

  const outcome = !verified
    ? t(
        'ai_assist_fix_check_unverified',
        'The build after this fix could not confirm that the problem is gone.'
      )
    : targetResolved
      ? t(
          'ai_assist_fix_check_fixed',
          'The project was recompiled and this problem is gone.'
        )
      : t(
          'ai_assist_fix_check_remaining',
          'The project was recompiled, but this problem is still there.'
        )

  return (
    <Notification
      type={verified && targetResolved && !newErrorCount ? 'success' : 'warning'}
      ariaLive="polite"
      content={
        <>
          <div>{outcome}</div>
          {newErrorCount ? (
            <>
              <div>
                {t(
                  'ai_assist_fix_check_new_errors',
                  'New errors after the fix: __count__',
                  { count: newErrorCount }
                )}
              </div>
              <ul>
                {newErrors?.map(({ file, line, message }, i) => (
                  <li key={i}>
                    {file ? `${file}${line != null ? `:${line}` : ''} ` : ''}
                    {message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {newErrorCount === null && remainingErrors ? (
            <div>
              {t(
                'ai_assist_fix_check_no_baseline',
                'It is not known which of the remaining errors are new.'
              )}
            </div>
          ) : null}
        </>
      }
    />
  )
}
