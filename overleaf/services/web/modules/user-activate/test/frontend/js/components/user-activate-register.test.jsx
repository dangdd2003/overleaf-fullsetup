import { expect } from 'chai'
import { render, screen, fireEvent } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import UserActivateRegister from '../../../../frontend/js/components/user-activate-register'

describe('UserActivateRegister', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })
  it('should display the error message', async function () {
    const email = 'abc@gmail.com'
    render(<UserActivateRegister />)
    const endPointResponse = {
      status: 500,
    }
    const registerMock = fetchMock.post('/admin/register', endPointResponse)
    const registerInput = screen.getByLabelText('Emails to register new users')
    const registerButton = screen.getByRole('button', { name: /register/i })

    fireEvent.change(registerInput, { target: { value: email } })
    fireEvent.click(registerButton)

    expect(registerMock.callHistory.called()).to.be.true
    await screen.findByText('Sorry, an error occurred', { exact: false })
  })

  it('should display the success message', async function () {
    const email = 'abc@gmail.com'
    render(<UserActivateRegister />)
    const endPointResponse = {
      status: 200,
      body: {
        email,
        setNewPasswordUrl: 'SetNewPasswordURL',
      },
    }
    const registerMock = fetchMock.post('/admin/register', endPointResponse)
    const registerInput = screen.getByLabelText('Emails to register new users')
    const registerButton = screen.getByRole('button', { name: /register/i })

    fireEvent.change(registerInput, { target: { value: email } })
    fireEvent.click(registerButton)

    expect(registerMock.callHistory.called()).to.be.true
    await screen.findByText(
      "We've sent out welcome emails to the registered users."
    )
  })

  it('should display the registered emails', async function () {
    const email = 'abc@gmail.com, def@gmail.com'
    render(<UserActivateRegister />)
    const endPointResponse1 = {
      status: 200,
      body: {
        email: 'abc@gmail.com',
        setNewPasswordUrl: 'SetNewPasswordURL',
      },
    }
    const endPointResponse2 = {
      status: 200,
      body: {
        email: 'def@gmail.com',
        setNewPasswordUrl: 'SetNewPasswordURL',
      },
    }
    const registerMock = fetchMock.post('/admin/register', ({ options }) => {
      const body = JSON.parse(options.body)
      if (body.email === 'abc@gmail.com') return endPointResponse1
      else if (body.email === 'def@gmail.com') return endPointResponse2
    })
    const registerInput = screen.getByLabelText('Emails to register new users')
    const registerButton = screen.getByRole('button', { name: /register/i })

    fireEvent.change(registerInput, { target: { value: email } })
    fireEvent.click(registerButton)

    expect(registerMock.callHistory.called()).to.be.true
    await screen.findByText('abc@gmail.com')
    await screen.findByText('def@gmail.com')
  })

  it('should display the failed emails', async function () {
    const email = 'abc@, def@'
    render(<UserActivateRegister />)
    const endPointResponse1 = {
      status: 500,
    }
    const endPointResponse2 = {
      status: 500,
    }
    const registerMock = fetchMock.post('/admin/register', ({ options }) => {
      const body = JSON.parse(options.body)
      if (body.email === 'abc@') return endPointResponse1
      else if (body.email === 'def@') return endPointResponse2
    })
    const registerInput = screen.getByLabelText('Emails to register new users')
    const registerButton = screen.getByRole('button', { name: /register/i })

    fireEvent.change(registerInput, { target: { value: email } })
    fireEvent.click(registerButton)

    expect(registerMock.callHistory.called()).to.be.true
    await screen.findByText('abc@')
    await screen.findByText('def@')
  })

  it('keeps long results and failed emails breakable and URLs as plain text', async function () {
    const email = `${'a'.repeat(200)}@example.com`
    const failedEmail = `${'b'.repeat(200)}@example.com`
    const url = `https://example.com/reset/${'x'.repeat(300)}`
    fetchMock.post('/admin/register', ({ options }) => {
      const body = JSON.parse(options.body)
      return body.email === email
        ? { status: 200, body: { email, setNewPasswordUrl: url } }
        : { status: 500 }
    })
    render(<UserActivateRegister />)
    fireEvent.change(screen.getByLabelText('Emails to register new users'), {
      target: { value: `${email}, ${failedEmail}` },
    })
    fireEvent.click(screen.getByRole('button', { name: /register/i }))

    const failed = await screen.findByText(failedEmail)
    expect(failed.classList.contains('admin-panel-cell-break')).to.be.true
    const table = await screen.findByRole('table', {
      name: 'Register new users',
    })
    expect(table.querySelector('a')).to.be.null
    expect(table.textContent).to.include(email)
    expect(table.textContent).to.include(url)
    expect(table.querySelector('.d-md-none').textContent).to.include(url)
    expect(table.querySelector('td.admin-panel-cell-break')).to.exist
  })

  it('should display the registered and failed emails together', async function () {
    const email = 'abc@gmail.com, def@'
    render(<UserActivateRegister />)
    const endPointResponse1 = {
      status: 200,
      body: {
        email: 'abc@gmail.com',
        setNewPasswordUrl: 'SetNewPasswordURL',
      },
    }
    const endPointResponse2 = {
      status: 500,
    }
    const registerMock = fetchMock.post('/admin/register', ({ options }) => {
      const body = JSON.parse(options.body)
      if (body.email === 'abc@gmail.com') return endPointResponse1
      else if (body.email === 'def@gmail.com') return endPointResponse2
      else return 500
    })
    const registerInput = screen.getByLabelText('Emails to register new users')
    const registerButton = screen.getByRole('button', { name: /register/i })

    fireEvent.change(registerInput, { target: { value: email } })
    fireEvent.click(registerButton)

    expect(registerMock.callHistory.called()).to.be.true
    await screen.findByText('abc@gmail.com')
    await screen.findByText('def@')
  })
})
