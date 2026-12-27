import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const modulePath = '../../../../app/src/infrastructure/Features.mjs'

describe('Features', function () {
  beforeEach(async function (ctx) {
    vi.doMock('@overleaf/settings', () => ({
      default: (ctx.settings = {
        moduleImportSequence: [],
        enabledLinkedFileTypes: [],
      }),
    }))

    ctx.Features = (await import(modulePath)).default
  })
  describe('symbol palette', function () {
    for (const enabled of [false, true]) {
      it(`is ${enabled ? 'available' : 'unavailable'} when ${enabled ? 'included' : 'absent'} in the module sequence`, async function () {
        vi.resetModules()
        vi.doMock('@overleaf/settings', () => ({
          default: {
            moduleImportSequence: enabled ? ['symbol-palette'] : [],
          },
        }))
        const { default: Features } = await import(modulePath)
        expect(Features.hasFeature('symbol-palette')).to.equal(enabled)
      })
    }
  })

  describe('externalAuthenticationSystemUsed', function () {
    describe('without any settings', function () {
      it('should return false', function (ctx) {
        expect(ctx.Features.externalAuthenticationSystemUsed()).to.be.false
      })
    })
    describe('with ldap setting', function () {
      beforeEach(function (ctx) {
        ctx.settings.ldap = { enable: true }
      })
      it('should return true', function (ctx) {
        expect(ctx.Features.externalAuthenticationSystemUsed()).to.be.true
      })
    })
    describe('with saml setting', function () {
      beforeEach(function (ctx) {
        ctx.settings.saml = { enable: true }
      })
      it('should return true', function (ctx) {
        expect(ctx.Features.externalAuthenticationSystemUsed()).to.be.true
      })
    })
    describe('with oauth setting', function () {
      beforeEach(function (ctx) {
        ctx.settings.overleaf = { oauth: true }
      })
      it('should return true', function (ctx) {
        expect(ctx.Features.externalAuthenticationSystemUsed()).to.be.true
      })
    })
  })

  describe('hasFeature', function () {
    describe('public-registration', function () {
      beforeEach(function (ctx) {
        ctx.settings.enablePublicRegistration = true
        ctx.settings.email = { parameters: {} }
      })
      it('is available when emails can be confirmed', function (ctx) {
        expect(ctx.Features.hasFeature('public-registration')).to.be.true
      })
      it('needs the setting', function (ctx) {
        ctx.settings.enablePublicRegistration = false
        expect(ctx.Features.hasFeature('public-registration')).to.be.false
      })
      it('needs working emails', function (ctx) {
        ctx.settings.email = undefined
        expect(ctx.Features.hasFeature('public-registration')).to.be.false
      })
      it('needs email confirmation', function (ctx) {
        ctx.settings.emailConfirmationDisabled = true
        expect(ctx.Features.hasFeature('public-registration')).to.be.false
      })
      it('is off with an external authentication system', function (ctx) {
        ctx.settings.ldap = { enable: true }
        expect(ctx.Features.hasFeature('public-registration')).to.be.false
      })
    })
    describe('multiple-emails', function () {
      beforeEach(function (ctx) {
        ctx.settings.enableAdminUserManagement = true
        ctx.settings.email = { parameters: {} }
      })
      it('is available when emails can be confirmed', function (ctx) {
        expect(ctx.Features.hasFeature('multiple-emails')).to.be.true
      })
      it('needs user management', function (ctx) {
        ctx.settings.enableAdminUserManagement = false
        expect(ctx.Features.hasFeature('multiple-emails')).to.be.false
      })
      it('needs working emails', function (ctx) {
        ctx.settings.email = undefined
        expect(ctx.Features.hasFeature('multiple-emails')).to.be.false
      })
      it('needs email confirmation', function (ctx) {
        ctx.settings.emailConfirmationDisabled = true
        expect(ctx.Features.hasFeature('multiple-emails')).to.be.false
      })
    })
    describe('without any settings', function () {
      it('should return true', function (ctx) {
        expect(ctx.Features.hasFeature('registration-page')).to.be.true
      })
      it('should return false', function (ctx) {
        expect(ctx.Features.hasFeature('registration')).to.be.false
        expect(ctx.Features.hasFeature('affiliations')).to.be.false
        expect(ctx.Features.hasFeature('analytics')).to.be.false
        expect(ctx.Features.hasFeature('git-bridge')).to.be.false
        expect(ctx.Features.hasFeature('github-sync')).to.be.false
        expect(ctx.Features.hasFeature('google-drive-sync')).to.be.false
        expect(ctx.Features.hasFeature('homepage')).to.be.false
        expect(ctx.Features.hasFeature('link-url')).to.be.false
        expect(ctx.Features.hasFeature('oauth')).to.be.false
        expect(ctx.Features.hasFeature('saas')).to.be.false
        expect(ctx.Features.hasFeature('saml')).to.be.false
        expect(ctx.Features.hasFeature('templates-server-pro')).to.be.false
      })
    })
    describe('with settings', function () {
      describe('empty overleaf object', function () {
        beforeEach(function (ctx) {
          ctx.settings.overleaf = {}
          ctx.settings.apis = {}
        })
        it('should return true', function (ctx) {
          expect(ctx.Features.hasFeature('saas')).to.be.true
          expect(ctx.Features.hasFeature('registration')).to.be.true
        })
        it('should return false', function (ctx) {
          expect(ctx.Features.hasFeature('affiliations')).to.be.false
          expect(ctx.Features.hasFeature('analytics')).to.be.false
          expect(ctx.Features.hasFeature('git-bridge')).to.be.false
          expect(ctx.Features.hasFeature('github-sync')).to.be.false
          expect(ctx.Features.hasFeature('google-drive-sync')).to.be.false
          expect(ctx.Features.hasFeature('homepage')).to.be.false
          expect(ctx.Features.hasFeature('link-url')).to.be.false
          expect(ctx.Features.hasFeature('oauth')).to.be.false
          expect(ctx.Features.hasFeature('saml')).to.be.false
          expect(ctx.Features.hasFeature('templates-server-pro')).to.be.false
        })
        describe('with APIs', function () {
          beforeEach(function (ctx) {
            ctx.settings.apis = {
              linkedUrlProxy: {
                url: 'https://www.overleaf.com',
              },
              references: {
                url: 'https://www.overleaf.com',
              },
              v1: {
                url: 'https://www.overleaf.com',
              },
            }
          })
          it('should return true', function (ctx) {
            expect(ctx.Features.hasFeature('affiliations')).to.be.true
            expect(ctx.Features.hasFeature('analytics')).to.be.true
            expect(ctx.Features.hasFeature('saas')).to.be.true
            expect(ctx.Features.hasFeature('registration')).to.be.true
          })
          it('should return false', function (ctx) {
            expect(ctx.Features.hasFeature('link-url')).to.be.false
            expect(ctx.Features.hasFeature('git-bridge')).to.be.false
            expect(ctx.Features.hasFeature('github-sync')).to.be.false
            expect(ctx.Features.hasFeature('google-drive-sync')).to.be.false
            expect(ctx.Features.hasFeature('homepage')).to.be.false
            expect(ctx.Features.hasFeature('oauth')).to.be.false
            expect(ctx.Features.hasFeature('saml')).to.be.false
            expect(ctx.Features.hasFeature('templates-server-pro')).to.be.false
          })
          describe('with all other settings flags', function () {
            beforeEach(function (ctx) {
              ctx.settings.enableHomepage = true
              ctx.settings.enableGitBridge = true
              ctx.settings.enableGithubSync = true
              ctx.settings.enableSaml = true
              ctx.settings.oauth = true
              ctx.settings.enabledLinkedFileTypes = ['url', 'project_file']
            })
            it('should return true or return value', function (ctx) {
              expect(ctx.Features.hasFeature('link-url')).to.be.true
              expect(ctx.Features.hasFeature('affiliations')).to.be.true
              expect(ctx.Features.hasFeature('analytics')).to.be.true
              expect(ctx.Features.hasFeature('github-sync')).to.be.true
              expect(ctx.Features.hasFeature('git-bridge')).to.be.true
              expect(ctx.Features.hasFeature('homepage')).to.be.true
              expect(ctx.Features.hasFeature('link-url')).to.be.true
              expect(ctx.Features.hasFeature('oauth')).to.be.true
              expect(ctx.Features.hasFeature('saas')).to.be.true
              expect(ctx.Features.hasFeature('registration')).to.be.true
              expect(ctx.Features.hasFeature('saml')).to.be.true
            })
            it('should return false', function (ctx) {
              expect(ctx.Features.hasFeature('templates-server-pro')).to.be
                .false
            })
          })
        })
      })
    })
    describe('google-drive-sync', function () {
      it('should return true when enableGoogleDriveSync is set', function (ctx) {
        ctx.settings.enableGoogleDriveSync = true
        expect(ctx.Features.hasFeature('google-drive-sync')).to.be.true
      })
      it('should return false when enableGoogleDriveSync is not set', function (ctx) {
        expect(ctx.Features.hasFeature('google-drive-sync')).to.be.false
      })
    })
    describe('mcp', function () {
      it('should return true when enableMcp is set', function (ctx) {
        ctx.settings.enableMcp = true
        expect(ctx.Features.hasFeature('mcp')).to.be.true
      })
      it('should return false when enableMcp is not set', function (ctx) {
        expect(ctx.Features.hasFeature('mcp')).to.be.false
      })
    })
    describe('personal-access-token', function () {
      it('should return true when enableGitBridge is set', function (ctx) {
        ctx.settings.enableGitBridge = true
        expect(ctx.Features.hasFeature('personal-access-token')).to.be.true
        expect(ctx.Features.hasFeature('personal-access-tokens')).to.be.true
      })
      it('should return true when enableMcp is set', function (ctx) {
        ctx.settings.enableMcp = true
        expect(ctx.Features.hasFeature('personal-access-token')).to.be.true
      })
      it('should return false when neither is set', function (ctx) {
        ctx.settings.enableGitBridge = false
        ctx.settings.enableMcp = false
        expect(ctx.Features.hasFeature('personal-access-token')).to.be.false
        expect(ctx.Features.hasFeature('personal-access-tokens')).to.be.false
      })
    })
    describe('api-docs', function () {
      it('should return true when enableApiDocs is set', function (ctx) {
        ctx.settings.enableApiDocs = true
        expect(ctx.Features.hasFeature('api-docs')).to.be.true
      })
      it('should return false when enableApiDocs is not set', function (ctx) {
        expect(ctx.Features.hasFeature('api-docs')).to.be.false
      })
    })
    describe('admin-project-management', function () {
      afterEach(function () {
        delete process.env.ADMIN_PROJECT_MANAGEMENT_ENABLED
      })
      it('should return true when enableAdminProjectManagement is set', function (ctx) {
        ctx.settings.enableAdminProjectManagement = true
        expect(ctx.Features.hasFeature('admin-project-management')).to.be.true
      })
      it('should return true when ADMIN_ env var is set', function (ctx) {
        ctx.settings.enableAdminProjectManagement = false
        process.env.ADMIN_PROJECT_MANAGEMENT_ENABLED = 'true'
        expect(ctx.Features.hasFeature('admin-project-management')).to.be.true
      })
      it('should return false when nothing is set', function (ctx) {
        ctx.settings.enableAdminProjectManagement = false
        expect(ctx.Features.hasFeature('admin-project-management')).to.be.false
      })
    })
  })
})
