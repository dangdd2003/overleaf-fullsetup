import { expect } from 'chai'
import { hasIntegrations } from '@/features/integrations-panel/has-integrations'

describe('hasIntegrations', function () {
  let exposedSettings: unknown

  beforeEach(function () {
    exposedSettings = window.metaAttributesCache.get('ol-ExposedSettings')
    window.metaAttributesCache.set('ol-ExposedSettings', {})
  })

  afterEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', exposedSettings)
  })

  it('is false when no integration is enabled', function () {
    expect(hasIntegrations()).to.be.false
  })

  for (const name of [
    'ol-gitBridgeEnabled',
    'ol-githubSyncEnabled',
    'ol-gitlabSyncEnabled',
    'ol-giteaSyncEnabled',
    'ol-dropboxSyncEnabled',
    'ol-nextcloudSyncEnabled',
    'ol-googleDriveSyncEnabled',
  ] as const) {
    it(`is true with only ${name}`, function () {
      window.metaAttributesCache.set(name, true)
      expect(hasIntegrations()).to.be.true
      window.metaAttributesCache.delete(name)
    })
  }

  it('is true with only a reference manager', function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: { providers: { zotero: true, mendeley: false } },
    })
    expect(hasIntegrations()).to.be.true
  })
})
