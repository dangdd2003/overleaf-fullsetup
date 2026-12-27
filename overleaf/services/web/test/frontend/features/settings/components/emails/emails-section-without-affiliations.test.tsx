import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import EmailsSection from '@/features/settings/components/emails-section'
import AccountInfoSection from '@/features/settings/components/account-info-section'
import { UserProvider } from '@/shared/context/user-context'
import getMeta from '@/utils/meta'

const emails = [
  { email: 'old@example.com', default: true },
  {
    email: 'new@example.com',
    default: false,
    confirmedAt: '2026-01-01T00:00:00Z',
  },
]

function renderSections() {
  render(
    <UserProvider>
      <EmailsSection />
      <AccountInfoSection />
    </UserProvider>
  )
}

describe('<EmailsSection /> without affiliations', function () {
  beforeEach(function () {
    Object.assign(getMeta('ol-ExposedSettings'), {
      hasAffiliationsFeature: false,
      hasMultipleEmailsFeature: true,
    })
    window.metaAttributesCache.set('ol-user', {
      email: 'old@example.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
    })
    window.metaAttributesCache.set('ol-shouldAllowEditingDetails', true)
    window.metaAttributesCache.set(
      'ol-isExternalAuthenticationSystemUsed',
      false
    )
    fetchMock.get('/user/emails?ensureAffiliation=true', emails)
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    delete getMeta('ol-ExposedSettings').hasMultipleEmailsFeature
    delete getMeta('ol-ExposedSettings').recaptchaSiteKey
  })

  it('leaves the single email field when the feature is off', function () {
    getMeta('ol-ExposedSettings').hasMultipleEmailsFeature = false
    renderSections()
    expect(screen.queryByRole('heading', { name: 'Emails' })).to.equal(null)
    screen.getByLabelText('Email')
  })

  it('lists the emails without institutions', async function () {
    renderSections()
    await screen.findByText('new@example.com')
    screen.getByRole('heading', { name: 'Emails' })
    screen.getByText(/only log in and reset your password with your primary/i)
    expect(screen.queryByText('Institution and role')).to.equal(null)
  })

  it('does not send the email with the account details after a primary change', async function () {
    fetchMock.post('/user/emails/default?delete-unconfirmed-primary', 200)
    fetchMock.post('/user/settings', 200, { name: 'settings' })
    renderSections()

    fireEvent.click(await screen.findByRole('button', { name: 'Make primary' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Change primary email',
      })
    )
    await waitFor(() =>
      expect(screen.queryByText('old@example.com')).to.equal(null)
    )

    fireEvent.change(screen.getByLabelText('First name'), {
      target: { value: 'Augusta' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Update account info' }))
    await waitFor(() =>
      expect(fetchMock.callHistory.called('settings')).to.equal(true)
    )
    const body = fetchMock.callHistory.lastCall('settings')?.options?.body
    expect(JSON.parse(body as string)).to.deep.equal({
      first_name: 'Augusta',
      last_name: 'Lovelace',
    })
  })

  it('adds an email with a code, without looking up institutions', async function () {
    fetchMock.post('/user/emails/secondary', 200, { name: 'add' })
    fetchMock.post('/user/emails/confirm-secondary', 200)
    renderSections()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Add another email' })
    )
    await userEvent.type(screen.getByLabelText('Email'), 'third@example.com')
    expect(screen.queryByText(/affiliated with an institution/i)).to.equal(null)
    await userEvent.click(screen.getByRole('button', { name: 'Add new email' }))

    await screen.findByText(/third@example.com/)
    const body = fetchMock.callHistory.lastCall('add')?.options?.body
    expect(JSON.parse(body as string).email).to.equal('third@example.com')
    await userEvent.type(screen.getByRole('textbox', { name: /code/i }), '123456')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await screen.findByRole('button', { name: 'Add another email' })
    expect(
      fetchMock.callHistory.calls().some(c => c.url.includes('/institutions/'))
    ).to.equal(false)
  })

  for (const recaptchaSiteKey of [undefined, 'site-key']) {
    it(`${recaptchaSiteKey ? 'shows' : 'hides'} the reCAPTCHA notice ${recaptchaSiteKey ? 'with' : 'without'} a site key`, async function () {
      Object.assign(getMeta('ol-ExposedSettings'), {
        recaptchaSiteKey,
        recaptchaDisabled: { addEmail: false },
      })
      renderSections()
      await userEvent.click(
        await screen.findByRole('button', { name: 'Add another email' })
      )
      expect(
        Boolean(screen.queryByText('The site is protected by reCAPTCHA.'))
      ).to.equal(Boolean(recaptchaSiteKey))
    })
  }

  it('cannot change the primary email with LDAP or SAML login', async function () {
    window.metaAttributesCache.set('ol-isExternalAuthenticationSystemUsed', true)
    renderSections()
    const button = await screen.findByRole('button', { name: 'Make primary' })
    expect((button as HTMLButtonElement).disabled).to.equal(true)
  })
})
