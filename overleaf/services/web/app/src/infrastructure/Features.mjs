import _ from 'lodash'
import Settings from '@overleaf/settings'

const symbolPaletteModuleAvailable =
  Settings.moduleImportSequence?.includes('symbol-palette')

const trackChangesModuleAvailable =
  Settings.moduleImportSequence?.includes('track-changes')

/**
 * @typedef {Object} Settings
 * @property {Object | undefined}  apis
 * @property {boolean | undefined} enableGithubSync
 * @property {boolean | undefined} enableGitBridge
 * @property {boolean | undefined} enableHomepage
 * @property {boolean | undefined} enableSaml
 * @property {boolean | undefined} ldap
 * @property {boolean | undefined} oauth
 * @property {Object | undefined} overleaf
 * @property {Object | undefined} overleaf.oauth
 * @property {boolean | undefined} saml
 */

const Features = {
  /**
   * @returns {boolean}
   */
  externalAuthenticationSystemUsed() {
    return (
      (Boolean(Settings.ldap) && Boolean(Settings.ldap.enable)) ||
      (Boolean(Settings.saml) && Boolean(Settings.saml.enable)) ||
      Boolean(Settings.overleaf)
    )
  },

  /**
   * Whether a feature is enabled in the appliation's configuration
   *
   * @param {string} feature
   * @returns {boolean}
   */
  hasFeature(feature) {
    switch (feature) {
      case 'saas':
        return Boolean(Settings.overleaf)
      case 'ai-assist':
        return Boolean(Settings.aiAssist?.enabled)
      case 'homepage':
        return Boolean(Settings.enableHomepage)
      // Signing up takes a code sent by email, to prove who owns the address.
      // Registration requests additionally check the actual CLSI runner.
      case 'public-registration':
      case 'signup-email-confirmation':
        return (
          Boolean(Settings.enablePublicRegistration) &&
          !Features.externalAuthenticationSystemUsed() &&
          !Settings.emailConfirmationDisabled &&
          Boolean(Settings.email?.parameters)
        )
      case 'registration-page':
        return (
          !Features.externalAuthenticationSystemUsed() ||
          Boolean(Settings.overleaf)
        )
      case 'registration':
        return Boolean(Settings.overleaf)
      case 'chat':
        return Boolean(Settings.disableChat) === false
      case 'link-sharing':
        return Boolean(Settings.disableLinkSharing) === false
      case 'github-sync':
        return Boolean(Settings.enableGithubSync)
      case 'gitlab-sync':
        return Boolean(Settings.enableGitlabSync)
      case 'gitea-sync':
        return Boolean(Settings.enableGiteaSync)
      case 'dropbox-sync':
        return Boolean(Settings.enableDropboxSync)
      case 'nextcloud-sync':
        return Boolean(Settings.enableNextcloudSync)
      case 'google-drive-sync':
        return Boolean(Settings.enableGoogleDriveSync)
      case 'git-bridge':
        return Boolean(Settings.enableGitBridge)
      case 'personal-access-token':
      case 'personal-access-tokens':
        // Tokens exist for the features that accept them
        return Boolean(Settings.enableGitBridge || Settings.enableMcp)
      case 'mcp':
        return Boolean(Settings.enableMcp)
      case 'api-docs':
        return Boolean(Settings.enableApiDocs)
      case 'template-gallery':
        return Boolean(Settings.enableTemplateGallery)
      case 'admin-user-management':
        return Boolean(
          Settings.enableAdminUserManagement ??
          process.env.ADMIN_USER_MANAGEMENT_ENABLED === 'true'
        )
      case 'multiple-emails':
        // Every added address takes a code sent by email, to prove who owns it
        return (
          Features.hasFeature('admin-user-management') &&
          !Settings.emailConfirmationDisabled &&
          Boolean(Settings.email?.parameters)
        )
      case 'admin-project-management':
        return Boolean(
          Settings.enableAdminProjectManagement ||
            process.env.ADMIN_PROJECT_MANAGEMENT_ENABLED === 'true'
        )
      case 'oauth':
        return Boolean(Settings.oauth)
      case 'templates-server-pro':
        return Boolean(Settings.templates?.user_id)
      case 'affiliations':
      case 'analytics':
        return Boolean(_.get(Settings, ['apis', 'v1', 'url']))
      case 'saml':
        return Boolean(Settings.enableSaml)
      case 'linked-project-file':
        return Boolean(Settings.enabledLinkedFileTypes.includes('project_file'))
      case 'linked-project-output-file':
        return Boolean(
          Settings.enabledLinkedFileTypes.includes('project_output_file')
        )
      case 'link-url':
        // Off unless the operator lists 'url'. Without a linkedUrlProxy,
        // UrlAgent downloads the URL from this server.
        return Boolean(Settings.enabledLinkedFileTypes.includes('url'))
      case 'support':
        // Handled by modules/contact
        return true
      case 'symbol-palette':
        return symbolPaletteModuleAvailable
      case 'track-changes':
        // Server Pro's module, or this fork's env-gated collaboration module
        return (
          trackChangesModuleAvailable || Boolean(Settings.enableCollaboration)
        )
      default:
        throw new Error(`unknown feature: ${feature}`)
    }
  },
}

export default Features
