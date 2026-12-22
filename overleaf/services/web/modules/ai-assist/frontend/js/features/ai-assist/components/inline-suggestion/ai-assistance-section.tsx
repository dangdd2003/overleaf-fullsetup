import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import type { SettingsSection } from '@/features/ide-settings/context/types'
import { isWritingToolsAvailable } from '../../writing-tools/availability'
import {
  hasConsented,
  INLINE_SUGGESTIONS_CHANGED_EVENT,
  recordConsent,
} from '../../provider-store'
import AiConsentNotice from '../ai-consent-notice'
import {
  COMPLETION_DELAYS,
  CompletionMode,
  InlineSuggestionsPreferences,
  readInlineSuggestionsPreferences,
} from '../../inline-suggestion/preferences'
import { useInlineSuggestionsPreferences } from './use-inline-suggestions-preferences'

function EmptyLineShortcutSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useInlineSuggestionsPreferences()
  const [askingConsent, setAskingConsent] = useState(false)

  const handleChange = (checked: boolean) => {
    if (checked && !hasConsented()) {
      setAskingConsent(true)
      return
    }
    setAskingConsent(false)
    update({ emptyLineShortcut: checked })
  }

  const allow = () => {
    recordConsent()
    setAskingConsent(false)
    update({ emptyLineShortcut: true })
  }

  return (
    <>
      <ToggleSetting
        id="aiEmptyLineShortcut"
        label={t('ai_empty_line_shortcut', 'AI shortcut on empty lines')}
        description={t('ai_empty_line_shortcut_description', 'Press Space to open the AI assistant')}
        checked={preferences.emptyLineShortcut}
        onChange={handleChange}
      />
      {askingConsent && (
        <AiConsentNotice
          variant="info"
          onConsent={allow}
          onDismiss={() => setAskingConsent(false)}
        />
      )}
    </>
  )
}

function CompletionModeSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useInlineSuggestionsPreferences()
  const [pendingMode, setPendingMode] = useState<CompletionMode | null>(null)

  const handleChange = (completionMode: CompletionMode) => {
    if (completionMode !== 'disabled' && !hasConsented()) {
      setPendingMode(completionMode)
      return
    }
    setPendingMode(null)
    update({ completionMode })
  }

  const allow = () => {
    if (!pendingMode) return
    recordConsent()
    update({ completionMode: pendingMode })
    setPendingMode(null)
  }

  return (
    <>
      <DropdownSetting<CompletionMode>
        id="aiCompletionMode"
        label={t('ai_code_completion', 'AI code completion')}
        description={t('ai_code_completion_description', 'Ghost text at the cursor; Tab accepts, Shift+Space asks for a new one')}
        options={[
          { value: 'disabled', label: t('ai_code_completion_disabled', 'Disabled') },
          { value: 'manual', label: t('ai_code_completion_manual', 'Manual (Shift+Space)') },
          { value: 'automatic', label: t('ai_code_completion_automatic', 'Automatic (and Shift+Space)') },
        ]}
        value={preferences.completionMode}
        onChange={handleChange}
      />
      {pendingMode && (
        <AiConsentNotice
          variant="info"
          onConsent={allow}
          onDismiss={() => setPendingMode(null)}
        />
      )}
    </>
  )
}

function CompletionDelaySetting() {
  const { t } = useTranslation()
  const [preferences, update] = useInlineSuggestionsPreferences()
  return (
    <DropdownSetting<number>
      id="aiCompletionDelay"
      label={t('ai_code_completion_delay', 'Trigger delay')}
      description={t(
        'ai_code_completion_delay_description',
        'Pause in typing before a suggestion is requested'
      )}
      options={COMPLETION_DELAYS.map(ms => ({ value: ms, label: `${ms} ms` }))}
      value={preferences.completionDelayMs}
      onChange={completionDelayMs => update({ completionDelayMs })}
    />
  )
}

export function subscribeInlineSuggestions(onChange: () => void): () => void {
  window.addEventListener(INLINE_SUGGESTIONS_CHANGED_EVENT, onChange)
  return () =>
    window.removeEventListener(INLINE_SUGGESTIONS_CHANGED_EVENT, onChange)
}

export function buildAiAssistanceSection(
  t: (key: string, defaultValue: string) => string,
  preferences: InlineSuggestionsPreferences = readInlineSuggestionsPreferences()
): SettingsSection | null {
  if (!isWritingToolsAvailable()) return null
  return {
    key: 'ai-assistance',
    title: t('ai_assistance', 'AI assistance'),
    settings: [
      { key: 'aiEmptyLineShortcut', component: <EmptyLineShortcutSetting /> },
      { key: 'aiCompletionMode', component: <CompletionModeSetting /> },
      ...(preferences.completionMode === 'automatic'
        ? [{ key: 'aiCompletionDelay', component: <CompletionDelaySetting /> }]
        : []),
    ],
  }
}

/**
 * Registered in `settingsModalEditorTabSections`: upstream renders it in
 * the Editor tab, after Tools. The delay row exists only while Automatic
 * is chosen.
 */
export default function useAiAssistanceSection(): SettingsSection | null {
  const { t } = useTranslation()
  const enabled = isWritingToolsAvailable()
  const [preferences] = useInlineSuggestionsPreferences(enabled)
  return buildAiAssistanceSection(t, preferences)
}
