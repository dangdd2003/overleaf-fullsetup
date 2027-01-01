# Gitea Sync Module (`gitea-sync`)

Connect an Overleaf project to a repository on a Gitea server. Disabled by
default.

The module uses the shared Git sync manager and account routes. API requests
use the guarded outbound client; Git remote configuration vets and pins the
server address for each remote operation.

## Setup

1. Set `GITEA_SYNC_ENABLED=true` in `variable.env`.
   `GITEA_TOKEN_ENCRYPTION_SECRET` is generated and persisted automatically
   when unset (`server-ce/init_scripts/100_generate_gitea_secret.sh`).
   Users can then link their own Gitea server with its address and an access
   token with scopes `write:user`, `write:organization` and `write:repository`
   (write includes read). Gitea needs `write:user` to create a personal
   repository and `write:organization` to create one in an organisation. The
   address must be public https on port 443 with a trusted certificate; a
   subpath is allowed.
2. To support gitea.com, create an OAuth2 application at
   <https://gitea.com/user/settings/applications> (Confidential Client) with the
   redirect URI `<OVERLEAF_SITE_URL>/auth/gitea/callback` and set
   `GITEA_CLIENT_ID` and `GITEA_CLIENT_SECRET`. gitea.com accounts are linked only
   by this sign-in, never with a token.

Access is granted per user: the site flag must be on, and a site admin can turn
it off for one account (admin override `giteaSync`).

## Provider notes

- OAuth: authorization code with PKCE S256 and `state`, with the same scopes as
  an access token. Access tokens last 1 hour and are refreshed; a refresh token
  lasts 30 days by default. Gitea has no endpoint to revoke a token, so
  unlinking only deletes the stored tokens; the user removes the app in their
  gitea.com settings.
- Token header: `Authorization: token <token>`. Git over HTTPS uses the
  username and the token as password.
- Every API call uses `<server>/api/v1`. The entered server address is the
  only base; `clone_url` and `html_url` in replies are never used.
- Changing the server address requires a new token.
- A conflict branch gets a pull request. Its address is built from the number in
  the reply. If it cannot be opened, the branch alone is enough to continue.
- A 401 response means reconnect; the stored token is not retried.
- Lists are read up to 50 per page, fewer if the server caps pages. The `Link`
  or `X-Total-Count` header says whether more follow. Search and the
  organisation list scan up to 10 pages; a search response includes `nextPage`
  and `scanTruncated` when more pages may remain.
- Owners and repository names are single path segments, validated before use.
