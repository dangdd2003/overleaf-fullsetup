// Gitea owners and repository names: a single path segment each.
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,249}$/
const SHA_RE = /^[0-9a-f]{7,64}$/

function _invalid(message) {
  const err = new Error(message)
  err.code = 'invalidParameters'
  err.status = 400
  return err
}

function _validName(value) {
  return (
    typeof value === 'string' &&
    NAME_RE.test(value) &&
    value !== '.' &&
    value !== '..' &&
    !value.endsWith('.git')
  )
}

export function validateOwner(owner) {
  if (!_validName(owner)) throw _invalid('invalid repository owner')
}

export function validateRepoName(name) {
  if (!_validName(name)) throw _invalid('invalid repository name')
}

export function validateRepoRef({ owner, name, branch }) {
  validateOwner(owner)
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

export function validateSha(sha) {
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) {
    throw _invalid('invalid commit sha')
  }
}

export default { validateRepoRef, validateOwner, validateRepoName, validateSha }
