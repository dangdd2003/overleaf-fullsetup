'use strict'

// How much memory the pages that "Current page" and PhiTeX compiles keep may
// use, for all projects together.
const defaultPageCompilePolicy = { memoryMiB: 2048 }

// The packages of Typst that all projects share.
const defaultTypstPackagesPolicy = { downloads: 4, cacheGB: 2 }

const isInteger = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max

// Settings that were never saved get the defaults.
function withDefaults(values, defaults, name) {
  if (
    !values ||
    typeof values !== 'object' ||
    Array.isArray(values) ||
    Object.keys(values).some(key => !Object.hasOwn(defaults, key))
  ) {
    throw new TypeError(`Invalid ${name} policy`)
  }
  return { ...defaults, ...values }
}

function validatePageCompilePolicy(values = {}) {
  const result = withDefaults(values, defaultPageCompilePolicy, 'page compile')
  if (!isInteger(result.memoryMiB, 128, 1048576)) {
    throw new TypeError('Invalid page compile limits')
  }
  return result
}

function validateTypstPackagesPolicy(values = {}) {
  const result = withDefaults(
    values,
    defaultTypstPackagesPolicy,
    'Typst packages'
  )
  if (
    !isInteger(result.downloads, 1, 16) ||
    !isInteger(result.cacheGB, 1, 50)
  ) {
    throw new TypeError('Invalid Typst packages limits')
  }
  return result
}

module.exports = {
  defaultPageCompilePolicy,
  validatePageCompilePolicy,
  defaultTypstPackagesPolicy,
  validateTypstPackagesPolicy,
}
