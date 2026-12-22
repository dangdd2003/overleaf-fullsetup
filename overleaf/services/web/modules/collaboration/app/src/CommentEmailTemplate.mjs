import EmailBuilder from '../../../../app/src/Features/Email/EmailBuilder.mjs'
import i18n from 'i18next'
import Settings from '@overleaf/settings'
import _ from 'lodash'

function interpolateFallback(template, vars = {}) {
  return template.replace(/__(\w+)__/g, (_, key) =>
    vars[key] !== undefined ? String(vars[key]) : ''
  )
}

function getTranslate(opts = {}) {
  if (typeof opts.translate === 'function') {
    return (key, defaultValue, vars = {}) =>
      opts.translate(key, { defaultValue, ...vars }) ||
      interpolateFallback(defaultValue, vars)
  }
  if (opts.lng && i18n.isInitialized) {
    return (key, defaultValue, vars = {}) =>
      i18n.t(key, { lng: opts.lng, defaultValue, ...vars }) ||
      interpolateFallback(defaultValue, vars)
  }
  return (_key, defaultValue, vars = {}) =>
    interpolateFallback(defaultValue, vars)
}

// Registered only when the collaboration feature is enabled, so a disabled
// install keeps upstream's template set.
export function registerCommentEmailTemplate() {
  EmailBuilder.templates.commentDigest = EmailBuilder.NoCTAEmailTemplate({
    subject(opts = {}) {
      const translate = getTranslate(opts)
      if (opts.hasMention) {
        return translate(
          'comment_email_subject_mention',
          '[__projectName__] You were mentioned in a comment',
          { projectName: opts.projectName }
        )
      }
      return translate(
        'comment_email_subject_activity',
        '[__projectName__] New comment activity',
        { projectName: opts.projectName }
      )
    },
    greeting(opts = {}) {
      const translate = getTranslate(opts)
      return translate('comment_email_greeting', 'Hi __recipientName__,', {
        recipientName: opts.recipientName || 'there',
      })
    },
    message(opts = {}) {
      const translate = getTranslate(opts)
      const lines = []
      const safeProjectName = _.escape(opts.projectName)
      lines.push(
        translate(
          'comment_email_new_comments_on_project',
          'There are new comments on your __appName__ project "<b>__projectName__</b>":',
          { appName: Settings.appName, projectName: safeProjectName }
        )
      )
      lines.push('')
      for (const comment of opts.comments || []) {
        const prefix = comment.isMention ? '📢 ' : ''
        const safeAuthor = _.escape(comment.authorName)
        const safeContent = _.escape(comment.content)
        lines.push(`${prefix}<b>${safeAuthor}</b>: ${safeContent}`)
      }
      lines.push('')
      lines.push(
        `<a href="${opts.projectUrl}">${translate(
          'comment_email_open_project',
          'Open project in __appName__',
          { appName: Settings.appName }
        )}</a>`
      )
      return lines
    },
  })
}
