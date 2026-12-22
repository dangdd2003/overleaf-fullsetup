// GitLab project paths: an owner is a namespace that may be nested
// (group/subgroup), a name is the last path segment. Values reach a git URL
// and an API path, so they are validated before use.
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,249}$/
const MAX_OWNER_DEPTH = 20
const MAX_OWNER_LENGTH = 255

function _invalid(message) {
  const err = new Error(message)
  err.code = 'invalidParameters'
  err.status = 400
  return err
}

function _validSegment(segment) {
  return (
    SEGMENT_RE.test(segment) &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.endsWith('.git') &&
    !segment.endsWith('.atom')
  )
}

export function validateOwnerPath(owner) {
  if (typeof owner !== 'string' || owner.length === 0) {
    throw _invalid('invalid repository owner')
  }
  if (owner.length > MAX_OWNER_LENGTH) throw _invalid('invalid repository owner')
  const segments = owner.split('/')
  if (segments.length > MAX_OWNER_DEPTH) throw _invalid('invalid repository owner')
  if (!segments.every(_validSegment)) throw _invalid('invalid repository owner')
  return owner
}

export function validateRepoName(name) {
  if (typeof name !== 'string' || !_validSegment(name)) {
    throw _invalid('invalid repository name')
  }
}

export function validateRepoRef({ owner, name, branch }) {
  validateOwnerPath(owner)
  validateRepoName(name)
  if (
    branch != null &&
    branch !== '' &&
    (typeof branch !== 'string' ||
      !BRANCH_RE.test(branch) ||
      branch.includes('..') ||
      branch.includes('//') ||
      branch.endsWith('/') ||
      branch.endsWith('.lock'))
  ) {
    throw _invalid('invalid branch name')
  }
}

// Full project path as GitLab addresses it: group/subgroup/name
export function projectPath({ owner, name }) {
  return `${owner}/${name}`
}

// Path form for URLs: every character outside the unreserved set is encoded,
// including the slashes between namespaces.
export function encodedProjectPath(repo) {
  return encodeURIComponent(projectPath(repo))
}

export default { validateRepoRef, validateRepoName, validateOwnerPath, encodedProjectPath }
