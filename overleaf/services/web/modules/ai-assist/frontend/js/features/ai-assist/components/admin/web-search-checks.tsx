import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { AdminBadge } from '@/shared/components/admin-panel'
import type {
  KeyHealthCheck,
  ProviderHealthReport,
} from '../../providers/server-client'
import {
  ProviderError,
  type WebSearchProviderType,
} from '../../providers/types'
import { WEB_SEARCH_CREDENTIALS } from '../web-search-settings'

/** A test that could not run counts as failed, for the reason it gives. */
export function failedReport(
  t: TFunction,
  provider: WebSearchProviderType,
  error?: unknown
): ProviderHealthReport {
  return {
    provider,
    searchable: false,
    latencyMs: 0,
    keys: [],
    error:
      error instanceof ProviderError && error.message
        ? error.message
        : t('ai_assist_ws_test_failed', 'The search test failed.'),
  }
}

function failureReason(
  t: TFunction,
  provider: WebSearchProviderType,
  { httpStatus, noAnswer, resultCount, missingTool, blocked }: KeyHealthCheck
) {
  const withStatus = (reason: string) => `${reason} (HTTP ${httpStatus})`
  if (resultCount === 0) {
    return t('ai_assist_ws_check_no_results', 'No results')
  }
  if (blocked) {
    return t(
      'ai_assist_ws_error_url_restricted',
      'This server is not allowed to connect to this address.'
    )
  }
  if (missingTool !== undefined) {
    return missingTool
      ? t(
          'ai_assist_ws_check_tool_missing',
          'The server has no usable tool named “__name__”',
          { name: missingTool, interpolation: { escapeValue: false } }
        )
      : t('ai_assist_ws_check_no_search_tool', 'The server has no search tool')
  }
  if (noAnswer) {
    return t('ai_assist_ws_check_no_answer', 'No answer')
  }
  switch (httpStatus) {
    case undefined:
      return t('ai_assist_ws_check_unexpected', 'Unexpected answer')
    case 401:
    case 403:
      return withStatus(
        provider === 'searxng' && httpStatus === 403
          ? t('ai_assist_ws_check_json_off', 'JSON output is not allowed')
          : t('ai_assist_ws_check_refused', 'Access denied')
      )
    case 402:
    case 432:
    case 433:
      return withStatus(t('ai_assist_ws_check_no_credits', 'Out of credits'))
    case 429:
      return withStatus(t('ai_assist_ws_check_rate_limit', 'Too many requests'))
    default:
      return `HTTP ${httpStatus}`
  }
}

/** Whether a provider answers searches, and why any of its keys does not. */
export function CheckResult({ report }: { report: ProviderHealthReport }) {
  const { t } = useTranslation()
  const { provider, keys } = report
  const failed = keys.filter(key => key.status === 'dead')
  const keyName = (index: number) =>
    WEB_SEARCH_CREDENTIALS[provider].list === 'apiKeys'
      ? t('ai_assist_ws_probe_key_n', 'Key __index__', { index })
      : `URL ${index}`

  return (
    <span className="ai-admin-web-check">
      <AdminBadge variant={report.searchable ? 'positive' : 'danger'}>
        {report.searchable
          ? t('ai_assist_ws_check_works_ms', 'Working (__ms__ ms)', {
              ms: report.latencyMs,
            })
          : t('ai_assist_ws_check_dead', 'Failed')}
      </AdminBadge>
      {keys.length === 0 && <span>{report.error}</span>}
      {failed.map(key => (
        <span key={key.index}>
          {keys.length > 1 && `${keyName(key.index)}: `}
          {failureReason(t, provider, key)}
        </span>
      ))}
    </span>
  )
}
