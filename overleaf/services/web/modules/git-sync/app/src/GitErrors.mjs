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
  if (/couldn't find remote ref|Remote branch .+ not found/i.test(text)) {
    return { code: 'branch_not_found', status: 404 }
  }
  // A renamed or moved repository answers with a redirect, which is not followed
  if (
    /repository not found|repository '.+' not found|project you were looking for could not be found|returned error: (404|30[1278])/i.test(
      text
    )
  ) {
    return { code: 'repo_not_found', status: 404 }
  }
  // Only the part after the address is read, as a repository name can hold any word
  const access = text.match(/unable to access '[^'\n]*': ([^\n]*)/i)?.[1] || ''
  if (/SSL|TLS|certificate/i.test(access)) {
    return { code: 'tls_error', status: 503 }
  }
  if (/resolve host|connect|timed out|too slow|empty reply|recv failure|returned error: 5\d\d/i.test(access)) {
    return { code: 'connection_failed', status: 503 }
  }
  return null
}

const MESSAGES = {
  reconnect_required: 'the git server refused the access token',
  branch_protected: 'the branch is protected',
  permission_denied: 'no permission to change the repository',
  rate_limited: 'the git server limits the number of requests',
  push_rejected: 'the branch changed during the sync',
  branch_not_found: 'the branch was not found in the repository',
  repo_not_found: 'the repository was not found',
  tls_error: 'no secure connection to the git server',
  connection_failed: 'the git server could not be reached',
}

/**
 * The error of a failed git command. Its message goes to the client, so it never
 * holds git output, which names paths on this server. The output is in stderr.
 */
export function gitError({ stdout, stderr, output, exitCode }) {
  const mapped = classifyGitError({ message: output })
  return Object.assign(new Error(MESSAGES[mapped?.code] || 'the git operation failed'), {
    stdout,
    stderr,
    exitCode,
    ...mapped,
  })
}

export default { classifyGitError, gitError }
