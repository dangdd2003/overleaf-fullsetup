import ConnectorService from './ConnectorService.mjs'
import { connectorRefusal } from './ConnectorAccess.mjs'
import { clientMetadataUrl, redirectUri, siteUrl } from './McpOAuth.mjs'
import { createConnectorIconHandler } from './ConnectorIcons.mjs'

const connectorIcon = createConnectorIconHandler({
  loadConnector: (id, userId) => ConnectorService.iconSource(id, userId),
})

function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
}

/** JSON safe inside a <script>: no `</script>` or `<!--` can close it early. */
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/** Answers with the handler's result, or its error with the status it names. */
function respond(handler) {
  return async (req, res) => {
    try {
      res.json(await handler(req))
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message, code: err.code })
    }
  }
}

export const ConnectorController = {
  async list(req, res, next) {
    try {
      const data = await ConnectorService.list(req.user._id)
      res.json(data)
    } catch (err) {
      next(err)
    }
  },

  async probe(req, res, next) {
    try {
      const result = await ConnectorService.probe(req.body)
      res.json(result)
    } catch (err) {
      next(err)
    }
  },

  create: respond(req => ConnectorService.create(req.user._id, req.body)),

  import: respond(req =>
    ConnectorService.import(req.user._id, req.body?.config)
  ),

  update: respond(req =>
    ConnectorService.update(req.params.id, req.user._id, req.body)
  ),

  remove: respond(req => ConnectorService.remove(req.params.id, req.user._id)),

  authorize: respond(req =>
    ConnectorService.authorize(req.params.id, req.user._id, {
      scope: req.body?.scope,
    })
  ),

  refresh: respond(req => ConnectorService.refresh(req.params.id, req.user._id)),

  disconnect: respond(req =>
    ConnectorService.disconnect(req.params.id, req.user._id)
  ),

  async oauthCallback(req, res, _next) {
    const t = (key, defaultValue) => {
      const translated = req.i18n?.translate?.(key, { defaultValue })
      return !translated || translated === key ? defaultValue : translated
    }
    const { code, state, iss, error, error_description } = req.query
    // Read before the callback consumes the sign-in, so failures name it too
    let connectorId = ''
    try {
      connectorId = await ConnectorService.pendingConnectorId({
        state,
        userId: req.user?._id,
      })
    } catch {}
    let outcome = {
      type: 'ai-assist:connector-oauth',
      connectorId,
      status: 'error',
      error: t(
        'ai_assist_connector_oauth_unknown_error',
        'Unknown authorization error'
      ),
    }

    try {
      const refusal = await connectorRefusal(req.user?._id)
      if (refusal) {
        throw new Error(
          t(
            'ai_assist_connectors_unavailable_for_account',
            'Connectors are not available for this account.'
          )
        )
      }
      const result = await ConnectorService.handleCallback({
        code,
        state,
        iss,
        error,
        errorDescription: error_description,
        userId: req.user?._id,
      })
      if (result.next === 'connected') {
        outcome = {
          type: 'ai-assist:connector-oauth',
          connectorId: result.connector?.id || connectorId,
          status: 'connected',
        }
      } else {
        outcome = {
          type: 'ai-assist:connector-oauth',
          connectorId: result.connector?.id || connectorId,
          status: 'error',
          error:
            result.connector?.lastError?.message ||
            (result.next === 'authorize'
              ? t(
                  'ai_assist_connector_oauth_still_asks_sign_in',
                  'Signed in, but the server still asks for sign-in. Try again, or check the connector in settings.'
                )
              : t(
                  'ai_assist_connector_oauth_failed_after_sign_in',
                  'The connection failed after sign-in.'
                )),
        }
      }
    } catch (err) {
      outcome = {
        type: 'ai-assist:connector-oauth',
        connectorId,
        status: 'error',
        error:
          err.message ||
          t(
            'ai_assist_connector_oauth_authorization_failed',
            'Authorization failed'
          ),
      }
    }

    const nonce = res.locals?.scriptNonce || res.locals?.nonce || ''
    const nonceAttr = nonce ? ` nonce="${nonce}"` : ''
    const isSuccess = outcome.status === 'connected'

    const html = `<!DOCTYPE html>
<html lang="${escapeHtml(req.language || 'en')}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(
    t('ai_assist_connector_oauth_page_title', 'MCP Server Authorization')
  )}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f1f5f9; color: #151c26; }
    .card { background: white; padding: 2rem; border-radius: 8px; box-shadow: 0 4px 12px rgba(21,28,38,0.1); text-align: center; max-width: 420px; margin: 1rem; }
    h2 { margin-top: 0; color: ${isSuccess ? '#1e6b94' : '#b52b2b'}; }
    a { color: #2c5ea8; text-decoration: none; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${escapeHtml(
      isSuccess
        ? t(
            'ai_assist_connector_oauth_complete_heading',
            'Authorization Complete'
          )
        : t('ai_assist_connector_oauth_failed_heading', 'Authorization Failed')
    )}</h2>
    <p>${
      isSuccess
        ? escapeHtml(
            t(
              'ai_assist_connector_oauth_complete_body',
              'Your MCP connector has been connected successfully. This window will close automatically.'
            )
          )
        : escapeHtml(
            outcome.error ||
              t(
                'ai_assist_connector_oauth_failed_body',
                'Failed to authorize MCP connector.'
              )
          )
    }</p>
    <p><a href="/user/settings#ai-connectors">${escapeHtml(
      t('ai_assist_connector_oauth_return_to_settings', 'Return to Settings')
    )}</a></p>
  </div>
  <script${nonceAttr}>
    const payload = ${scriptJson(outcome)};
    try {
      const bc = new BroadcastChannel('ai-assist-connectors');
      bc.postMessage(payload);
      bc.close();
    } catch (e) {}
    try {
      localStorage.setItem('ai-assist:connector-oauth', JSON.stringify(payload));
    } catch (e) {}
    try {
      if (window.opener) {
        window.opener.postMessage(payload, window.location.origin);
      }
    } catch (e) {}
    setTimeout(() => {
      try { window.close(); } catch (e) {}
    }, 1000);
  </script>
</body>
</html>`

    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.send(html)
  },

  icon: connectorIcon,

  clientMetadata(req, res) {
    res.json({
      client_id: clientMetadataUrl(),
      client_name: 'Overleaf AI Assist',
      client_uri: siteUrl(),
      redirect_uris: [redirectUri()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
  },
}

export default ConnectorController
