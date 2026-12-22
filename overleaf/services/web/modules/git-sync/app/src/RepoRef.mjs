// app/src/RepoRef.mjs: checks on the repository reference from a request. Kept
// free of imports so the provider can use it without loading the sync core.

// Repository owner, name and branch reach a git clone URL, so they are checked
// before use rather than trusted from the request body. Shared by all providers.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,249}$/

function _invalid(message) {
  const err = new Error(message)
  err.code = 'invalidParameters'
  err.status = 400
  return err
}

export function validateRepoRef({ owner, name, branch }) {
  if (owner != null && owner !== '' && !OWNER_RE.test(owner)) {
    throw _invalid('invalid repository owner')
  }
  if (name != null && (!REPO_NAME_RE.test(name) || name === '.' || name === '..')) {
    throw _invalid('invalid repository name')
  }
  if (
    branch != null &&
    branch !== '' &&
    (!BRANCH_RE.test(branch) ||
      branch.includes('..') ||
      branch.includes('//') ||
      branch.endsWith('/') ||
      branch.endsWith('.lock'))
  ) {
    throw _invalid('invalid branch name')
  }
}
