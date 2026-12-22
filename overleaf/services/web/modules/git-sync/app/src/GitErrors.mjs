/**
 * Maps a git failure to an API error code, or null when it is not one of the
 * cases the UI can act on. The message itself is kept out of the mapping result
 * so that nothing from git output reaches the client beyond the code.
 */
export function classifyGitError(err) {
  const text = `${err?.message || ''}\n${err?.stderr || ''}`
  if (
    /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Invalid username or password|returned error: 401/i.test(
      text
    )
  ) {
    return { code: 'reconnect_required', status: 401 }
  }
  if (/GH006|GH013|protected branch/i.test(text)) {
    return { code: 'branch_protected', status: 403 }
  }
  if (/returned error: 403|Permission to .+ denied|access denied/i.test(text)) {
    return { code: 'permission_denied', status: 403 }
  }
  if (/returned error: 429|rate limit/i.test(text)) {
    return { code: 'rate_limited', status: 429 }
  }
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(text)) {
    return { code: 'push_rejected', status: 409 }
  }
  return null
}

export default { classifyGitError }
