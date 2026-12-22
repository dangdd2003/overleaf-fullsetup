import { useContext } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import MaterialIcon from '@/shared/components/material-icon'
import { SplitTestContext } from '@/shared/context/split-test-context'
import { plainMasked } from '../../language-suggestions/masked-text'
import {
  blockKey,
  unblockSuggestion,
} from '../../language-suggestions/preferences'
import type { UnitSuggestions } from '../../language-suggestions/state'
import { SuggestionCard } from './suggestion-card'
import { useLanguageSuggestionsPreferences } from './use-language-suggestions-preferences'

const PREVIEW_TEXT =
  'Ultimately, geography helps us understand global issues, from climate change to resource management and urban plans, fostering a holistic view of our interconnected planet.'
const PREVIEW_AT = PREVIEW_TEXT.indexOf('plans,')

/** The example card of the empty list (upstream image): blurred, inert. */
const PREVIEW_UNIT: UnitSuggestions = {
  hash: 'preview',
  from: 0,
  to: PREVIEW_TEXT.length,
  masked: plainMasked(PREVIEW_TEXT),
  edits: [
    { from: PREVIEW_AT, to: PREVIEW_AT + 6, original: 'plans,', insert: 'planning,' },
  ],
}

const noop = () => {}

export function useThemedModals(): boolean {
  const context = useContext(SplitTestContext)
  return context?.splitTestVariants?.['themed-modals'] === 'enabled'
}

export function BlockedSuggestionsModal({
  show,
  onHide,
}: {
  show: boolean
  onHide: () => void
}) {
  const { t } = useTranslation()
  const themed = useThemedModals()
  const [preferences] = useLanguageSuggestionsPreferences()

  return (
    <OLModal show={show} onHide={onHide} themed={themed} className="ai-blocked-suggestions-modal">
      <OLModalHeader>
        <OLModalTitle>
          {t(
            'ai_assist_blocked_suggestions_title',
            'Blocked Language Suggestions'
          )}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <div className="ai-blocked-suggestions">
          {preferences.blocked.length === 0 ? (
            <>
              <p>
                <Trans
                  i18nKey="ai_assist_blocked_suggestions_empty_desc"
                  defaults="You can block a suggestion from appearing again by using the <0 /> icon on a language suggestion when viewing it in the editor. Once you block a suggestion you can view it here. If you block a suggestion and then change your mind, you can remove it from your blocked language suggestion list."
                  components={[
                    <span
                      className="ai-blocked-suggestion-inline-icon"
                      key="icon"
                    >
                      <MaterialIcon type="block" />
                    </span>,
                  ]}
                  shouldUnescape
                  tOptions={{ interpolation: { escapeValue: true } }}
                />
              </p>
              <SuggestionCard
                preview
                unit={PREVIEW_UNIT}
                active={0}
                onAccept={noop}
                onReject={noop}
                onBlock={noop}
                onClose={noop}
              />
            </>
          ) : (
            <>
              <p>
                <Trans
                  i18nKey="ai_assist_blocked_suggestions_list_desc"
                  defaults="These are your blocked language suggestions. We will not suggest any of the suggestions on the list below. You can block a suggestion from appearing again by using the <0 /> icon on a language suggestion when viewing it in the editor. If you want to start seeing a suggestion again you can remove it from the list below."
                  components={[
                    <span
                      className="ai-blocked-suggestion-inline-icon"
                      key="icon"
                    >
                      <MaterialIcon type="block" />
                    </span>,
                  ]}
                  shouldUnescape
                  tOptions={{ interpolation: { escapeValue: true } }}
                />
              </p>
              <div className="ai-blocked-suggestions-table">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">
                        {t(
                          'ai_assist_blocked_suggest_changing',
                          'Suggest changing'
                        )}
                      </th>
                      <th scope="col">{t('ai_assist_blocked_to', 'To')}</th>
                      <th scope="col">
                        <span className="visually-hidden">
                          {t('actions', 'Actions')}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {preferences.blocked.map(entry => (
                      <tr
                        key={blockKey(entry.from, entry.to)}
                        className="ai-blocked-suggestion"
                      >
                        <td>
                          {entry.from || (
                            <em className="text-muted">
                              {t('ai_assist_blocked_nothing', '(nothing)')}
                            </em>
                          )}
                        </td>
                        <td>
                          {entry.to || (
                            <em className="text-muted">
                              {t('ai_assist_blocked_nothing', '(nothing)')}
                            </em>
                          )}
                        </td>
                        <td className="text-end">
                          <OLButton
                            variant="danger"
                            size="sm"
                            className="ai-blocked-suggestion-delete"
                            aria-label={t(
                              'ai_assist_blocked_remove_aria',
                              'Remove "__from__" → "__to__" from blocked list',
                              { from: entry.from, to: entry.to }
                            )}
                            onClick={() => unblockSuggestion(entry.from, entry.to)}
                          >
                            {t('delete', 'Delete')}
                          </OLButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </OLModalBody>
    </OLModal>
  )
}
