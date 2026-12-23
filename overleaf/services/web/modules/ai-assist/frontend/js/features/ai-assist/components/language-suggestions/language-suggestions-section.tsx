import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import AiConsentNotice from '../ai-consent-notice'
import { Select } from '@/shared/components/select'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import Setting from '@/features/ide-settings/components/setting'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import ButtonSetting from '@/features/ide-settings/components/button-setting'
import type { SettingsSection } from '@/features/ide-settings/context/types'
import {
  hasConsented,
  LANGUAGE_SUGGESTIONS_CHANGED_EVENT,
  recordConsent,
} from '../../provider-store'
import { isLanguageSuggestionsAvailable } from '../../language-suggestions/availability'
import {
  effectiveSlot,
  isSlotAvailable,
  resolveModel,
} from '../../language-suggestions/model-choice'
import {
  EnglishVariant,
  LanguageSuggestionsPreferences,
  ModelSlot,
  OPEN_BLOCKED_SUGGESTIONS_EVENT,
  readLanguageSuggestionsPreferences,
  SuggestionTypes,
} from '../../language-suggestions/preferences'
import { useLanguageSuggestionsPreferences } from './use-language-suggestions-preferences'
import '../../../../../stylesheets/ai-assist.scss'

export const NO_PROVIDER_TEXT =
  'AI is currently unavailable. Please contact your administrator.'

type SelectItem<T> = {
  value: T
  title: string
  description?: string
  disabled?: boolean
}

type TranslateFn = ReturnType<typeof useTranslation>['t']

const variantItems = (t: TranslateFn): Array<SelectItem<EnglishVariant>> => [
  { value: 'en-US', title: t('english_american') },
  { value: 'en-GB', title: t('english_british') },
]

/** All, then corrections, then rewording: the order the card shows them in. */
const typeItems = (t: TranslateFn): Array<SelectItem<SuggestionTypes>> => [
  {
    value: 'all',
    title: t('all'),
    description: t('ai_language_suggestions_type_all_description'),
  },
  {
    value: 'grammar',
    title: t('ai_language_suggestions_type_grammar'),
    description: t('ai_language_suggestions_type_grammar_description'),
  },
  {
    value: 'style',
    title: t('ai_language_suggestions_type_style'),
    description: t('ai_language_suggestions_type_style_description'),
  },
]

/** A settings row with upstream's dropdown: title, description, check. */
function SelectSetting<T>({
  id,
  label,
  items,
  value,
  onChange,
  disabled,
  unavailableReason,
}: {
  id: string
  label: string
  items: Array<SelectItem<T>>
  value: T | null
  onChange: (value: T) => void
  disabled?: boolean
  unavailableReason?: string
}) {
  const selected = items.find(item => item.value === value) ?? null
  const control = (
    <div className="ai-language-suggestions-select-wide">
      <Select<SelectItem<T>>
        id={id}
        items={items}
        itemToKey={item => String(item.value)}
        itemToString={item => item?.title ?? ''}
        itemToSubtitle={item => item?.description ?? ''}
        itemToTitle={item => item?.disabled ? item.description : undefined}
        itemToDisabled={item => Boolean(item?.disabled)}
        selected={selected}
        defaultItem={selected}
        onSelectedItemChanged={item => item && onChange(item.value)}
        disabled={disabled}
        size="sm"
        selectedIcon
        portal
      />
    </div>
  )
  return (
    <Setting controlId={id} label={label} description={undefined}>
      {unavailableReason ? (
        <OLTooltip id={`${id}-advanced`} description={unavailableReason}>
          {control}
        </OLTooltip>
      ) : control}
    </Setting>
  )
}

function EnabledSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useLanguageSuggestionsPreferences()
  const [askingConsent, setAskingConsent] = useState(false)
  const model = resolveModel(preferences.model)

  const onChange = useCallback(
    (checked: boolean) => {
      if (checked && !hasConsented()) {
        setAskingConsent(true)
        return
      }
      setAskingConsent(false)
      update({ enabled: checked })
    },
    [update]
  )

  const allow = useCallback(() => {
    recordConsent()
    setAskingConsent(false)
    update({ enabled: true })
  }, [update])

  // Only when it cannot be turned on yet: no provider
  const description: ReactNode = !model
    ? t('ai_assist_error_no_provider', NO_PROVIDER_TEXT)
    : undefined

  return (
    <>
      <ToggleSetting
        id="aiLanguageSuggestions"
        label={t('ai_language_suggestions', 'AI language suggestions')}
        description={description}
        checked={Boolean(model) && preferences.enabled}
        onChange={onChange}
        disabled={!model}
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

function SuggestionTypesSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useLanguageSuggestionsPreferences()
  const items = useMemo(() => typeItems(t), [t])
  return (
    <SelectSetting<SuggestionTypes>
      id="aiLanguageSuggestionsTypes"
      label={t('ai_language_suggestions_types')}
      items={items}
      value={preferences.types}
      onChange={types => update({ types })}
    />
  )
}

function EnglishVariantSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useLanguageSuggestionsPreferences()
  const items = useMemo(() => variantItems(t), [t])
  return (
    <SelectSetting<EnglishVariant>
      id="aiLanguageSuggestionsEnglish"
      label={t('english__preference_for_ai_suggestion')}
      items={items}
      value={preferences.englishVariant}
      onChange={englishVariant => update({ englishVariant })}
    />
  )
}

function ModelSetting() {
  const { t } = useTranslation()
  const [preferences, update] = useLanguageSuggestionsPreferences()
  const mainAvailable = isSlotAvailable('main')
  const fastAvailable = isSlotAvailable('fast')
  const unavailableReason = !mainAvailable
    ? t('ai_assist_advanced_unavailable', 'Advanced model is not available now.')
    : undefined
  const items = useMemo<Array<SelectItem<ModelSlot>>>(
    () => [
      {
        value: 'main',
        title: t('ai_assist_model_advanced', 'Advanced'),
        description: unavailableReason ?? t(
          'ai_assist_model_advanced_suggestions_desc',
          'More thorough checks for complex writing'
        ),
        disabled: !mainAvailable,
      },
      {
        value: 'fast',
        title: t('ai_assist_model_fast', 'Fast'),
        description: t(
          'ai_assist_model_fast_suggestions_desc',
          'Quick checks for everyday writing'
        ),
        disabled: !fastAvailable,
      },
    ],
    [t, unavailableReason, mainAvailable, fastAvailable]
  )
  return (
    <SelectSetting<ModelSlot>
      id="aiLanguageSuggestionsModel"
      unavailableReason={unavailableReason}
      label={t('ai_assist_model', 'Model')}
      items={items}
      value={effectiveSlot(preferences.model)}
      onChange={model => update({ model })}
    />
  )
}

function BlockedSetting() {
  const { t } = useTranslation()
  const onClick = useCallback(() => {
    // As the Dictionary row does: close the settings, open the list
    window.dispatchEvent(new CustomEvent('ui.toggle-settings', { detail: false }))
    window.dispatchEvent(new CustomEvent(OPEN_BLOCKED_SUGGESTIONS_EVENT))
  }, [])
  return (
    <ButtonSetting
      id="aiLanguageSuggestionsBlocked"
      label={t('blocked_language_suggestions', 'Blocked language suggestions')}
      buttonText={t('edit', 'Edit')}
      onClick={onClick}
    />
  )
}

export function subscribeLanguageSuggestions(onChange: () => void): () => void {
  const events = [
    LANGUAGE_SUGGESTIONS_CHANGED_EVENT,
    'aiAssist:providerChanged',
    'aiAssist:fastProviderChanged',
  ]
  events.forEach(event => window.addEventListener(event, onChange))
  return () => events.forEach(event => window.removeEventListener(event, onChange))
}

export function buildLanguageSuggestionsSection(
  t: (key: string, defaultValue: string) => string,
  preferences: LanguageSuggestionsPreferences = readLanguageSuggestionsPreferences()
): SettingsSection | null {
  if (!isLanguageSuggestionsAvailable()) return null
  // The rest of the section only applies while the toggle is on
  const on = preferences.enabled && Boolean(resolveModel(preferences.model))
  return {
    key: 'language-suggestions',
    title: t('language_suggestions', 'Language suggestions'),
    settings: [
      { key: 'aiLanguageSuggestions', component: <EnabledSetting /> },
      ...(on
        ? [
            { key: 'aiLanguageSuggestionsTypes', component: <SuggestionTypesSetting /> },
            { key: 'aiLanguageSuggestionsEnglish', component: <EnglishVariantSetting /> },
            { key: 'aiLanguageSuggestionsModel', component: <ModelSetting /> },
            { key: 'aiLanguageSuggestionsBlocked', component: <BlockedSetting /> },
          ]
        : []),
    ],
  }
}

/** Registered in `settingsModalSpellcheckSections`: the Language suggestions section. */
export default function useLanguageSuggestionsSection(): SettingsSection | null {
  const { t } = useTranslation()
  const enabled = isLanguageSuggestionsAvailable()
  const [preferences] = useLanguageSuggestionsPreferences(enabled)
  const [, setProviderRevision] = useState(0)
  useEffect(() => {
    if (!enabled) return
    return subscribeLanguageSuggestions(() => setProviderRevision(value => value + 1))
  }, [enabled])
  return buildLanguageSuggestionsSection(t, preferences)
}
