import { isInternalHost } from './web-fetch/transport.mjs'

// One layer between server detail and the model (and the run's UI): compile
// directories become project-relative, other absolute system paths keep only
// their file name, internal URLs and addresses and stack frames are replaced
// with placeholders, and credentials are removed. Applied to every tool result
// rendered for the model; tool errors go through it too.

// A compile directory (<projectId>-<userId>, or a bare project id) under a
// server path. Literal anchors only, so the scan stays linear.
const COMPILE_DIR = /\b(?:compiles|output)\/[0-9a-f]{24}(?:-[0-9a-f]{24})?\//gi

const SYSTEM_ROOTS =
  'var|usr|opt|etc|home|root|srv|tmp|app|overleaf|proc|sys|bin|lib|lib32|lib64|sbin|run|dev|snap|mnt|media|nix|texlive|data|services'
const SYSTEM_PATH = new RegExp(
  `(^|[\\s'"\`(\\[=:,])\\/(?:${SYSTEM_ROOTS})(?:\\/[^\\s'"\`<>()[\\]{},;:]*)?`,
  'gm'
)

const INTERNAL_NAMES =
  'localhost|mongo|mongodb|redis|clsi|filestore|docstore|web|document-updater|real-time|history-v1|project-history|notifications|chat|contacts|spelling|mcp|browser|git-bridge|clsi-nginx|haproxy|nginx'
const INTERNAL_HOST_PORT = new RegExp(
  `(?:\\b(?:${INTERNAL_NAMES})|127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|0\\.0\\.0\\.0|\\[::1?\\]|::1)(?::\\d{2,5})\\b`,
  'gi'
)
const URL_PATTERN = /\b(?:https?|wss?|redis|mongodb(?:\+srv)?):\/\/[^\s'"<>)\]]+/gi
// A JavaScript stack frame: "    at fn (file:line:col)" or "    at file:line:col"
const STACK_FRAME = /^[ \t]+at [^\n]*:\d+:\d+\)?[ \t]*$\n?/gm
const CREDENTIAL = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/g, 'Bearer <redacted>'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '<redacted>'],
  [
    /\b(api[_-]?key|access[_-]?token|secret|password|passwd)(\s*[:=]\s*)\S+/gi,
    '$1$2<redacted>',
  ],
  // A key in a query string, as provider URLs carry it
  [/([?&](?:key|apikey|api_key|access_token|token)=)[^&\s'"<>)]+/gi, '$1<redacted>'],
]

/**
 * Removes a compile directory and the server path in front of it, so what
 * follows is the project-relative path. Walks back from each match over the
 * path characters only, so the scan stays linear.
 */
function stripCompileDirs(text) {
  let out = ''
  let last = 0
  for (const match of text.matchAll(COMPILE_DIR)) {
    let start = match.index
    while (start > last && !/[\s'"`<>()[\]]/.test(text[start - 1])) start--
    out += text.slice(last, start)
    last = match.index + match[0].length
  }
  return out + text.slice(last)
}

/** Keeps the file name a TeX or system path names; the directories go. */
function systemPathReplacement(prefix, path) {
  const base = path.split('/').pop() ?? ''
  return /\.[A-Za-z0-9]+$/.test(base)
    ? `${prefix}${base}`
    : `${prefix}<system path>`
}

/**
 * Rewrites server detail in a string the model or the user reads. Returns the
 * text with compile directories made project-relative and internal names
 * replaced, so no server path, host, address or stack frame remains.
 */
export function redactSystemDetail(text) {
  if (typeof text !== 'string' || text === '') return text
  let out = stripCompileDirs(text.replace(STACK_FRAME, ''))
  out = out.replace(URL_PATTERN, url => {
    try {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
      return isInternalHost(host) ? '<internal URL>' : url
    } catch {
      return '<internal URL>'
    }
  })
  out = out.replace(INTERNAL_HOST_PORT, '<internal address>')
  out = out.replace(SYSTEM_PATH, (match, prefix) => {
    const path = match.slice(prefix.length)
    return systemPathReplacement(prefix, path)
  })
  for (const [pattern, replacement] of CREDENTIAL) {
    out = out.replace(pattern, replacement)
  }
  return out
}
