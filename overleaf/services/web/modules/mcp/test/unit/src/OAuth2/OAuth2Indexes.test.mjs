import { describe, it } from 'vitest'
import { expect } from 'chai'
import { OauthApplicationSchema } from '../../../../../../app/src/models/OauthApplication.mjs'
import {
  APPLICATION_INDEXES,
  AUTHORIZATION_CODE_INDEXES,
  GRANT_INDEXES,
} from '../../../../app/src/OAuth2/OAuth2GrantExpiry.mjs'

// Dynamic Client Registration made these collections hot: every /oauth/authorize
// looks a client up by `id`, and every refresh looks a token up by
// `refreshToken`. Without indexes both are collection scans, and the client
// collection has no upper bound because anyone may register.
function indexKeys(schema) {
  return schema.indexes().map(([keys]) => keys)
}

function indexOptions(schema, field) {
  const found = schema.indexes().find(([keys]) => keys[field] !== undefined)
  return found ? found[1] : undefined
}

describe('OAuth2 collection indexes', () => {
  it('indexes oauthApplications by the client id used at authorize time', () => {
    expect(indexKeys(OauthApplicationSchema)).to.deep.include({ id: 1 })
  })

  it('makes the oauthApplications client id unique', () => {
    expect(indexOptions(OauthApplicationSchema, 'id')).to.include({
      unique: true,
    })
  })

  it('indexes oauthAccessTokens by refreshToken with the options of the upstream migration', () => {
    expect(GRANT_INDEXES).to.deep.include({
      key: { refreshToken: 1 },
      name: 'refreshToken_1',
      unique: true,
      partialFilterExpression: { refreshToken: { $exists: true } },
    })
  })

  it('defines unique sparse id index on oauthApplications', () => {
    expect(APPLICATION_INDEXES).to.deep.include({
      key: { id: 1 },
      name: 'id_1',
      unique: true,
      sparse: true,
    })
  })

  it('defines unique authorizationCode index and TTL expiresAt index on oauthAuthorizationCodes', () => {
    expect(AUTHORIZATION_CODE_INDEXES).to.deep.include({
      key: { authorizationCode: 1 },
      name: 'authorizationCode_1',
      unique: true,
    })
    expect(AUTHORIZATION_CODE_INDEXES).to.deep.include({
      key: { expiresAt: 1 },
      name: 'expiresAt_1',
      partialFilterExpression: { expiresAt: { $exists: true } },
      expireAfterSeconds: 0,
    })
  })
})
