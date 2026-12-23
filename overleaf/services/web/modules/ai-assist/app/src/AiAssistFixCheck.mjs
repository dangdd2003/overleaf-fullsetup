/**
 * What the build after a fix says about it: whether the problem the fix was
 * for is gone, and which errors are new. The run manager compiles after every
 * fix (AiAssistRunManager.mjs) and puts this check in the compile result.
 */

const MAX_ENTRIES = 200
const MAX_FILE_CHARS = 500
const MAX_MESSAGE_CHARS = 2_000
const MAX_REPORTED = 5

/** The build ran to its end, so a problem missing from its log is gone. */
const FINISHED = new Set(['success', 'success_with_errors'])

function cleanEntry(entry) {
  if (typeof entry?.message !== 'string' || !entry.message.trim()) return null
  return {
    file: typeof entry.file === 'string' ? entry.file.slice(0, MAX_FILE_CHARS) : null,
    line: Number.isInteger(entry.line) ? entry.line : null,
    message: entry.message.slice(0, MAX_MESSAGE_CHARS),
    ...(typeof entry.excerpt === 'string'
      ? { excerpt: entry.excerpt.slice(0, MAX_MESSAGE_CHARS) }
      : {}),
  }
}

function cleanEntries(list) {
  return list.slice(0, MAX_ENTRIES).map(cleanEntry).filter(Boolean)
}

/**
 * The fix context a client sends with a run, reduced to the fields the check
 * reads: the log entry to fix (`target`) and the entries of the last build
 * (`before`). Null when there is none, false when it is malformed.
 */
export function sanitizeFixContext(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return false
  const { target, before } = value
  let cleanTarget = null
  if (target !== undefined && target !== null) {
    cleanTarget = cleanEntry(target)
    if (!cleanTarget) return false
    cleanTarget.level = target.level === 'warning' ? 'warning' : 'error'
  }
  let cleanBefore = null
  if (before !== undefined && before !== null) {
    if (!Array.isArray(before.errors) || !Array.isArray(before.warnings)) return false
    cleanBefore = {
      errors: cleanEntries(before.errors),
      warnings: cleanEntries(before.warnings),
    }
  }
  return cleanTarget || cleanBefore
    ? { target: cleanTarget, before: cleanBefore }
    : null
}

/** The entries of a compile, as the errors a fix starts from, or null. */
export function baselineFrom(compile) {
  if (!hasLog(compile)) return null
  return { errors: compile.errors ?? [], warnings: compile.warnings ?? [] }
}

/** Whether a compile left a log that says what is wrong. */
function hasLog(compile) {
  return (
    FINISHED.has(compile?.status) ||
    (compile?.status === 'failure' && (compile.errors?.length ?? 0) > 0)
  )
}

/**
 * Identifies a log entry across two builds. Edits move lines, so line and
 * page numbers are left out. TeX words every undefined command the same, so
 * the command itself, the last one on the `l.12 ...` line, is added.
 */
function signature(entry) {
  const file = (entry.file || '').replace(/^(?:\/compile\/|\.\/|\/)+/, '')
  const message = (entry.message || '')
    .replace(/\s+/g, ' ')
    .replace(/\b(?:on|at) (?:input )?(?:page|lines?) \d+(?:--?\d+)?/g, '')
    .replace(/\([\d.]+pt too (wide|high)\)|badness \d+/g, '$1')
    .replace(/[\s.]+$/, '')
    .trim()
  const command = /undefined control sequence/i.test(message)
    ? (/^l\.\d+ (.*)$/m.exec(entry.excerpt || '')?.[1].match(/\\(?:[a-zA-Z@]+|.)/g)?.at(-1) ?? '')
    : ''
  return `${file}\n${message}\n${command}`
}

function countBySignature(entries) {
  const counts = new Map()
  for (const entry of entries) {
    const key = signature(entry)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** The entries `after` holds more often than `before` did. */
function addedEntries(after, before) {
  const left = countBySignature(before)
  return after.filter(entry => {
    const key = signature(entry)
    const count = left.get(key) ?? 0
    if (count > 0) left.set(key, count - 1)
    return count === 0
  })
}

/**
 * Compares the build after a fix with the entries from before it.
 *
 * `target` is the entry the fix was for; without one, every error in `before`
 * is. `before` is null when no build from before the fix is known. Two builds
 * whose logs were read by different parsers (the editor's and the server's)
 * word their messages differently: pass `comparable: false`.
 *
 * `targetResolved` is true only when a finished build no longer has the
 * target, false when it is still there, and null when the build cannot tell.
 * `newErrors` is null when new errors cannot be told from old ones.
 */
export function checkFix({ target = null, before = null, after, comparable = true }) {
  const base = { buildStatus: after?.status ?? 'failure', targetLevel: target?.level ?? 'error' }
  if (!hasLog(after)) {
    return { ...base, compiled: false, targetResolved: null, newErrors: null, newErrorCount: null, remainingErrors: null }
  }
  const finished = FINISHED.has(after.status)
  const errors = after.errors ?? []
  const added = before && comparable ? addedEntries(errors, before.errors) : null

  let remains
  if (errors.length === 0 && target?.level !== 'warning' && (comparable || !/\.bib$/.test(target?.file ?? ''))) {
    remains = false
  } else if (!comparable) {
    remains = null
  } else if (target) {
    const level = target.level === 'warning' ? 'warnings' : 'errors'
    const key = signature(target)
    const now = countBySignature(after[level] ?? []).get(key) ?? 0
    // Of several alike, one fewer means this one was fixed
    const earlier = countBySignature(before?.[level] ?? []).get(key) ?? 0
    remains = now >= Math.max(1, earlier)
  } else {
    remains = added ? errors.length > added.length : null
  }

  return {
    ...base,
    compiled: true,
    targetResolved: remains === null ? null : remains ? false : finished || null,
    newErrors: added
      ? added.slice(0, MAX_REPORTED).map(({ file, line, message }) => ({ file, line, message }))
      : null,
    newErrorCount: added ? added.length : null,
    remainingErrors: errors.length,
  }
}

// Only places are named: the messages are in the result itself, inside the
// frame that marks log text as untrusted.
function placeOf({ file, line }) {
  const name = (file || 'unknown file').replace(/[^\w./ -]/g, '?').slice(0, 100)
  return line ? `${name}:${line}` : name
}

/** The check in plain words. `hasTarget`: the fix was for one entry. */
export function describeFixCheck(check, { hasTarget = false } = {}) {
  if (!check.compiled) {
    return `The fix is not verified: the build ended as "${String(check.buildStatus).slice(0, 40)}" without a usable log.`
  }
  const what = hasTarget ? `The ${check.targetLevel} this fix was for` : 'Every error from before the fix'
  const said = []
  if (check.targetResolved === true) {
    said.push(check.remainingErrors === 0 && !hasTarget
      ? 'The project was built after the fix and has no errors.'
      : `The project was built after the fix. ${what} is gone.`)
  } else if (check.targetResolved === false) {
    said.push(hasTarget
      ? `The project was built after the fix. ${what} is still there.`
      : 'The project was built after the fix. Errors from before it are still there.')
  } else {
    said.push('The project was built after the fix, but this build cannot confirm that the problem is gone.')
  }
  if (check.newErrorCount === null) {
    if (check.remainingErrors > 0) {
      said.push(`${check.remainingErrors} error(s) in this build; there is no earlier build to tell which of them are new.`)
    }
  } else if (check.newErrorCount > 0) {
    const more = check.newErrorCount - check.newErrors.length
    said.push(`New errors that were not there before the fix: ${check.newErrorCount} (${check.newErrors.map(placeOf).join(', ')}${more > 0 ? `, and ${more} more` : ''}).`)
  } else if (check.remainingErrors > 0) {
    said.push('No new errors.')
  }
  return said.join(' ')
}

/** The check as the note the model reads after the compile result. */
export function fixCheckNotice(check, options) {
  return `Fix check: ${describeFixCheck(check, options)} Report exactly this to the user, and do not say anything is fixed beyond it.`
}
