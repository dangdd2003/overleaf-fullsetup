import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import CreateUsersModal from '../../frontend/js/components/create-users-modal'

describe('admin create users options', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  it('hides the SSO only option when no external login is enabled', function () {
    render(
      <CreateUsersModal show onHide={sinon.stub()} onSuccess={sinon.stub()} />
    )
    expect(document.getElementById('single-sso-only')).to.equal(null)
  })

  it('sends SSO only and activation options for a single user without a password', async function () {
    const bodies: unknown[] = []
    fetchMock.post('/admin/users/api/users/bulk-create', ({ options }) => {
      bodies.push(JSON.parse(options.body as string))
      return {
        success: true,
        summary: { total: 1, createdCount: 1, skippedCount: 0, failedCount: 0 },
        created: [],
        skipped: [],
        failed: [],
      }
    })
    render(
      <CreateUsersModal
        show
        onHide={sinon.stub()}
        onSuccess={sinon.stub()}
        ssoEnabled
      />
    )
    fireEvent.change(document.getElementById('single-user-email')!, {
      target: { value: 'sso@example.com' },
    })
    const password = document.getElementById('single-password') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'ignored-secret' } })
    fireEvent.click(document.getElementById('single-sso-only')!)
    expect(password.disabled).to.equal(true)
    fireEvent.click(document.getElementById('single-send-activation')!)
    fireEvent.click(screen.getByRole('button', { name: 'Create User' }))

    await waitFor(() => expect(bodies.length).to.equal(1))
    expect(bodies[0]).to.deep.equal({
      users: [
        {
          email: 'sso@example.com',
          first_name: '',
          last_name: '',
          password: '',
          isAdmin: false,
          ssoOnly: true,
          sendActivation: true,
        },
      ],
    })
  })

  it('sends per-row SSO and activation options in bulk and shows emailSent results', async function () {
    const bodies: unknown[] = []
    fetchMock.post('/admin/users/api/users/bulk-create', ({ options }) => {
      bodies.push(JSON.parse(options.body as string))
      return {
        success: true,
        summary: { total: 2, createdCount: 2, skippedCount: 0, failedCount: 0 },
        created: [
          { _id: 'n1', email: 'one@example.com', passwordSet: false, emailSent: true, setupUrl: null },
          { _id: 'n2', email: 'two@example.com', passwordSet: false, emailSent: false, setupUrl: null },
        ],
        skipped: [],
        failed: [],
      }
    })
    render(
      <CreateUsersModal
        show
        onHide={sinon.stub()}
        onSuccess={sinon.stub()}
        ssoEnabled
      />
    )
    fireEvent.click(screen.getByRole('tab', { name: /Bulk & CSV Import/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Row' }))

    const emails = document.querySelectorAll<HTMLInputElement>(
      '.modal tbody input[type="email"]'
    )
    fireEvent.change(emails[0], { target: { value: 'one@example.com' } })
    fireEvent.change(emails[1], { target: { value: 'two@example.com' } })

    // per row checkboxes: SSO only, Send activation email, Admin
    const rowBoxes = (idx: number) =>
      document.querySelectorAll<HTMLInputElement>(
        `.modal tbody tr:nth-child(${idx + 1}) input[type="checkbox"]`
      )
    fireEvent.click(rowBoxes(0)[1])
    fireEvent.click(rowBoxes(1)[0])

    fireEvent.click(screen.getByRole('button', { name: 'Create Users' }))
    await waitFor(() => expect(bodies.length).to.equal(1))
    const sent = (bodies[0] as { users: Array<Record<string, unknown>> }).users
    expect(sent.map(u => [u.email, u.ssoOnly, u.sendActivation])).to.deep.equal([
      ['one@example.com', false, true],
      ['two@example.com', true, false],
    ])

    await screen.findByText('Activation email sent')
    const resultEmail = screen.getByText('one@example.com').closest('td')!
    expect(resultEmail.className).to.contain('admin-panel-mobile-identity')
    expect(resultEmail.querySelector('.d-md-none')).not.to.equal(null)
    expect(resultEmail.closest('table')!.querySelector('thead')!.className).to.contain('admin-panel-sticky-head')
    screen.getByText('SSO only')
  })
})
