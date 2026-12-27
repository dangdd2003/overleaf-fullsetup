import { expect } from 'chai'
import { fireEvent, render, screen } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import ContactUsModal from '../../frontend/js/components/contact-us-modal'

describe('<ContactUsModal />', function () {
  afterEach(function () {
    fetchMock.removeRoutes()
    fetchMock.clearHistory()
  })

  it('shows translated inline errors instead of submitting', function () {
    render(<ContactUsModal show handleHide={() => {}} autofillProjectUrl />)

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(screen.getAllByText('This field is required')).to.have.length(4)
    expect(fetchMock.callHistory.calls()).to.have.length(0)

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'nope' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(screen.getByText('Please enter a valid email address.')).to.exist
  })
})
