// An import failure the visitor can act on. `key` is the suffix of an
// `open_in_app_error_*` translation and `vars` its interpolation values.
export default class OpenInOverleafError extends Error {
  constructor(key, vars = {}) {
    super(key)
    this.key = key
    this.vars = vars
  }
}
