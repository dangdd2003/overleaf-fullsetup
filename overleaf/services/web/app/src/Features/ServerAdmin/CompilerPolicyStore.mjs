import { db } from '../../infrastructure/mongodb.mjs'
import policy from '@overleaf/settings/compilerPolicy.cjs'

const { validatePageCompilePolicy, validateTypstPackagesPolicy } = policy
const POLICY_ID = 'site'

function conflict() {
  const error = new Error('Compiler policy revision conflict')
  error.statusCode = 409
  return error
}

function validateRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError('Invalid compiler policy revision')
  }
}

/** A site that saved nothing has revision 0 and the defaults. */
export async function getCompilerPolicy() {
  const document = await db.compilerPolicies.findOne({ _id: POLICY_ID })
  const revision = document?.revision ?? 0
  validateRevision(revision)
  return {
    revision,
    pageCompile: validatePageCompilePolicy(document?.pageCompile),
    typstPackages: validateTypstPackagesPolicy(document?.typstPackages),
  }
}

// Values that `pageCompile` and `typstPackages` leave out stay as they are.
export async function saveCompilerPolicy(
  expectedRevision,
  { pageCompile = {}, typstPackages = {} }
) {
  validateRevision(expectedRevision)
  if (expectedRevision === Number.MAX_SAFE_INTEGER) {
    throw new TypeError('Compiler policy revision exhausted')
  }
  validatePageCompilePolicy(pageCompile)
  validateTypstPackagesPolicy(typstPackages)
  const fields = { revision: expectedRevision + 1 }
  for (const [name, values] of Object.entries({ pageCompile, typstPackages })) {
    for (const [key, value] of Object.entries(values)) {
      fields[`${name}.${key}`] = value
    }
  }
  let result
  try {
    result = await db.compilerPolicies.updateOne(
      { _id: POLICY_ID, revision: expectedRevision },
      { $set: fields },
      { upsert: expectedRevision === 0 }
    )
  } catch (error) {
    // The first save by someone else: the document exists with a later revision
    if (error.code === 11000) throw conflict()
    throw error
  }
  if (result.matchedCount !== 1 && !result.upsertedCount) throw conflict()
}
