// app/src/RepoRef.mjs: checks on the repository reference from a request. Kept
// free of imports so the provider can use it without loading the sync core.

// Repository owner, name and branch reach a git clone URL, so they are checked
// before use rather than trusted from the request body. Shared by all providers.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/
// What git check-ref-format refuses: control characters, space and ~ ^ : ? * [ \,
// '..', '@{', '//', a part starting with '.' or ending with '.lock'. A leading '-'
// would read as an option.
const BAD_BRANCH_RE = /[\p{Cc} ~^:?*[\\]|\.\.|@\{|\/\/|^[-/]|[/.]$|(^|\/)\.|\.lock(\/|$)/u
const MAX_BRANCH_LENGTH = 250

function _invalid(message) {
  const err = new Error(message)
  err.code = 'invalidParameters'
  err.status = 400
  return err
}

// For all providers: the name reaches git arguments, refspecs and API addresses
export function validateBranchName(branch) {
  if (
    typeof branch !== 'string' ||
    branch.length === 0 ||
    branch.length > MAX_BRANCH_LENGTH ||
    branch === '@' ||
    branch === 'HEAD' ||
    // A lone surrogate cannot be encoded into an address
    !branch.isWellFormed() ||
    BAD_BRANCH_RE.test(branch)
  ) {
    throw _invalid('invalid branch name')
  }
}

export function validateRepoRef({ owner, name, branch }) {
  if (owner != null && owner !== '' && !OWNER_RE.test(owner)) {
    throw _invalid('invalid repository owner')
  }
  if (name != null && (!REPO_NAME_RE.test(name) || name === '.' || name === '..')) {
    throw _invalid('invalid repository name')
  }
  if (branch != null && branch !== '') validateBranchName(branch)
}
