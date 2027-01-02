import Settings from '@overleaf/settings'
import ContactPageRouter from './app/src/ContactPageRouter.mjs'

// The Help menu of the project list sidebar and of the top navigation bar
export function installHelpMenu(nav = Settings.nav) {
  if (!nav) return
  nav.header_extras ??= []
  let help = nav.header_extras.find(item => item.text === 'help_and_resources')
  if (!help) {
    help = {
      text: 'help_and_resources',
      // Hidden on desktop where the sidebar has its own Help menu
      class: 'subdued nav-item-help',
      trackingKey: 'help',
      // The documentation of CE is not hosted on the instance itself
      dropdown: [
        {
          text: 'documentation',
          url: 'https://docs.overleaf.com',
          trackingKey: 'learn',
          openInNewWindow: true,
        },
        {
          text: 'learn_latex',
          url: 'https://www.overleaf.com/learn',
          trackingKey: 'learn',
          openInNewWindow: true,
        },
        ...(Settings.enableApiDocs
          ? [
              {
                text: 'api_documentation',
                url: '/api-docs',
                trackingKey: 'learn',
                openInNewWindow: true,
              },
            ]
          : []),
        {
          text: 'hosting',
          url: 'https://github.com/dangdd2003/overleaf-fullsetup',
          trackingKey: 'hosting',
          openInNewWindow: true,
        },
      ],
    }
    nav.header_extras.push(help)
  }
  help.dropdown ??= []
  if (!help.dropdown.some(item => item.isContactUs)) {
    help.dropdown.push({ isContactUs: true })
  }
}

const ContactModule = {
  name: 'contact',
  router: {
    apply(webRouter) {
      installHelpMenu()
      ContactPageRouter.apply(webRouter)
    },
  },
}

export default ContactModule
