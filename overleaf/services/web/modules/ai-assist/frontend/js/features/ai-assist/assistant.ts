import { ServerProviderClient } from './providers/server-client'
import { ProviderModel, ProviderSettings } from './providers/types'
import {
  readChatProviderSettings,
  resolveChatModel,
  readReasoningEffort,
} from './provider-store'

/**
 * The assistant as seen from the page. Provider requests are relayed by the
 * Overleaf server, which can reach providers on the internal network that a
 * browser on a public domain cannot.
 */
export class AiAssistant {
  readonly settings: ProviderSettings
  readonly client: ServerProviderClient

  constructor(settings: ProviderSettings, chatModel?: 'fast' | 'advanced') {
    this.settings = settings
    // The user watches this run, so its retries are shown, not hidden
    this.client = new ServerProviderClient(settings, {
      retryPolicy: 'interactive', chatModel,
    })
  }

  /** Builds an assistant from the provider saved in this browser, if any. */
  static fromStoredSettings(
    chatModel?: 'fast' | 'advanced'
  ): AiAssistant | null {
    const settings = readChatProviderSettings(chatModel)
    if (!settings?.type || !settings.model) return null
    const reasoningEffort = readReasoningEffort(settings.type)
    return new AiAssistant({
      ...settings,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    }, resolveChatModel(chatModel) === 'fast' ? 'fast' : undefined)
  }

  listModels(options?: { signal?: AbortSignal }): Promise<ProviderModel[]> {
    return this.client.listModels(options)
  }

  /**
   * Sends one token to prove the key, endpoint and model all work together.
   */
  test(): Promise<{ latencyMs: number }> {
    return this.client.test()
  }
}
