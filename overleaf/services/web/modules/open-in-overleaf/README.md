# Open in Overleaf Module (`open-in-overleaf`)

Lets other websites open LaTeX content in a new project with a link or a form. A blog can add an "Open in Overleaf" button next to its code samples. The usage guide is at `/devs`.

## Upstream CE comparison

overleaf.com offers this API at `/docs`, but upstream Overleaf CE does not include it. This module accepts the same parameters, so buttons written for overleaf.com work after changing the host.

## Activation

Off by default. Set in `variable.env`:

```env
OPEN_IN_APP_API_ENABLED=true
```

Forms posted from another website also need that website in `ALLOWED_ORIGINS` when `BLOCK_CROSS_ORIGIN_REQUESTS=true`.

## Parameters

`GET /docs` (links) and `POST /docs` (forms) take:

| Parameter                    | Meaning                                                           |
| :--------------------------- | :---------------------------------------------------------------- |
| `snip`                       | Raw LaTeX source.                                                 |
| `encoded_snip`               | URL-encoded LaTeX source.                                         |
| `snip_uri`, `snip_uri[]`     | URL of a file, or a `data:` URL. Repeat to import several files.  |
| `snip_name`, `snip_name[]`   | File name for each `snip_uri[]`, in the same order.               |
| `zip_uri`                    | URL of a zipped project, or a `data:` URL.                        |
| `engine`                     | `latex_dvipdf`, `pdflatex`, `xelatex` or `lualatex`.              |
| `main_document`              | Main `.tex` file.                                                 |
| `name` (or `project_name`)   | Project name. Without it, a zip's `\title` names the project.     |

A snippet without `\documentclass` is wrapped in a standard article document.

## Consent and login

An authenticated `GET /docs` or an external form shows a confirmation page.
Preparing this page does not resolve URLs, download files or create a project.
`POST /docs/confirm` requires login, a valid CSRF token and the signed-in user's
one-time confirmation handle. Cancelling consumes the handle too. A signed-out
form is temporarily stored in Redis and resumes via a single-use link after
login. Each handle expires in ten minutes. Prefer POST for sensitive inputs:
GET query strings can be retained in browser history and server access logs.

A same-origin `POST /docs` with a valid `_csrf` or `X-CSRF-Token` can import
directly. Other clients should expect a confirmation page, not an immediate
editor redirect. Supply exactly one source, unique filenames in matching order
and at most one name parameter. Invalid or expired imports return HTTP 422.

## Resource limits

- Up to 50 inputs share the server's `maxUploadSize` byte budget. ZIP contents
  are separately checked by Overleaf's native archive importer.
- HTTP(S) is streamed into a private temporary directory. Each hop is validated
  and pinned to the checked address. Error and redirect bodies are discarded.
  The 30-second file deadline includes DNS and at most five redirects.
- Staging allows three concurrent files per import, two per hostname and four
  active imports per web process. A full process rejects new work with HTTP 429.
  The shared route budgets are 20 requests per minute per user (IP when signed
  out) and 60 per minute per IP, including previews and confirmations.
- Staging stops after 120 seconds or on client disconnect. Once native project
  creation begins, it finishes under the core importer's own limits. The staging
  directory is removed after success or failure.
- The native snippet path preserves a single TeX filename. Existing ZIPs are
  handed to the native importer directly. Multiple files are streamed into
  a temporary ZIP under their requested names.

## Storage and auditing

No new MongoDB collections. Successful imports write an `open-in-overleaf-import`
event in `userAuditLogEntries` with the project ID, input type, initial source
hostnames, number of supplied inputs (one for an archive), input bytes and
compiler. The admin audit trail displays this metadata without source text,
URL paths, query parameters or continuation tokens.
