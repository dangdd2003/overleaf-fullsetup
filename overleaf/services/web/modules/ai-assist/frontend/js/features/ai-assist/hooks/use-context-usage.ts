import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { TranscriptEntry } from '../agent/agent-messages'
import type { ChatModel } from '../agent/chat-history-client'
import { computeContextUsage } from '../agent/context/context-usage'
import { initServerSettings, readChatProviderSettings, resolveChatModel } from '../provider-store'
import { resolveLimits } from '../providers/types'

function subscribe(onChange: () => void) {
  window.addEventListener('aiAssist:providerChanged', onChange)
  window.addEventListener('aiAssist:fastProviderChanged', onChange)
  return () => {
    window.removeEventListener('aiAssist:providerChanged', onChange)
    window.removeEventListener('aiAssist:fastProviderChanged', onChange)
  }
}

/** Forecast the next request, never the slot a previous run used. */
export function useContextUsage(transcript: TranscriptEntry[], chatModel?: ChatModel) {
  const settings = useSyncExternalStore(subscribe, () => readChatProviderSettings(chatModel))
  const modelRole = resolveChatModel(chatModel)
  const previousRole = useRef(modelRole)
  useEffect(() => {
    if (previousRole.current !== modelRole) {
      previousRole.current = modelRole
      void initServerSettings({ refresh: true })
    }
  }, [modelRole])
  return useMemo(() => settings?.model ? computeContextUsage({
    transcript,
    limits: resolveLimits(settings),
    model: settings.model,
    modelRole,
  }) : null, [transcript, settings, modelRole])
}
