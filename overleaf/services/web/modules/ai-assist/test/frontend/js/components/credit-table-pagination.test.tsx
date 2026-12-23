import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen } from '@testing-library/react'
import CreditTablePagination from '../../../../frontend/js/features/ai-assist/components/admin/credit-table-pagination'

describe('Admin credit table pagination', function () {
  it('supports numbered, adjacent, first and last pages and changing page size', function () {
    const onPageChange = sinon.spy()
    const onLimitChange = sinon.spy()
    render(
      <CreditTablePagination
        id="test-pagination" page={4} total={199} limit={20}
        onPageChange={onPageChange} onLimitChange={onLimitChange}
      />
    )
    expect(screen.getByText('Showing page 4 of 10 (199 total)')).to.exist
    for (const name of [/go to first page/i, /previous page/i, /go to page 5/i, /next page/i, /go to last page/i]) {
      fireEvent.click(screen.getByRole('button', { name }))
    }
    expect(onPageChange.args).to.deep.equal([[1], [3], [5], [5], [10]])
    fireEvent.click(screen.getByRole('button', { name: '20 per page' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '50 per page' }))
    expect(onLimitChange.args).to.deep.equal([[50]])
  })
})
