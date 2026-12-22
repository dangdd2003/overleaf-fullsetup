import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import BatchUserActionModal, {
  type BatchUserActionKind,
} from '../../frontend/js/components/list/batch-user-action-modal'
import BatchDeleteUsersModal from '../../frontend/js/components/batch-delete-users-modal'
import BatchActionBar from '../../frontend/js/components/batch-action-bar'

const users = [
  { _id: 'u1', email: 'a@example.com' },
  { _id: 'u2', email: 'b@example.com' },
]

const cases: Array<{
  kind: BatchUserActionKind
  endpoint: string
  button: string
  body: Record<string, unknown>
}> = [
  {
    kind: 'suspend',
    endpoint: '/admin/users/api/users/batch-suspend',
    button: 'Disable accounts',
    body: { userIds: ['u1', 'u2'], suspended: true },
  },
  {
    kind: 'unsuspend',
    endpoint: '/admin/users/api/users/batch-suspend',
    button: 'Enable accounts',
    body: { userIds: ['u1', 'u2'], suspended: false },
  },
  {
    kind: 'admin',
    endpoint: '/admin/users/api/users/batch-admin',
    button: 'Grant site admin',
    body: { userIds: ['u1', 'u2'], isAdmin: true },
  },
  {
    kind: 'unadmin',
    endpoint: '/admin/users/api/users/batch-admin',
    button: 'Remove site admin',
    body: { userIds: ['u1', 'u2'], isAdmin: false },
  },
  {
    kind: 'activation',
    endpoint: '/admin/users/api/users/batch-send-activation',
    button: 'Send activation email',
    body: { userIds: ['u1', 'u2'] },
  },
]

describe('admin user list batch actions', function () {
  it('disables ineligible bulk actions while retaining eligible actions', function () {
    const onAction = sinon.stub()
    render(<BatchActionBar selectedCount={2} tab="active" selfSelected={false}
      activationEligible={false} canSuspend canUnsuspend={false} canGrantAdmin canRevokeAdmin={false}
      onDeselectAll={sinon.stub()} onAction={onAction} onRevokeSessions={sinon.stub()}
      onDelete={sinon.stub()} onRestore={sinon.stub()} onPurge={sinon.stub()} />)
    expect((screen.getByRole('button', { name: 'Send activation email' }) as HTMLButtonElement).disabled).to.be.true
    expect((screen.getByRole('button', { name: 'Enable' }) as HTMLButtonElement).disabled).to.be.true
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }))
    sinon.assert.calledWith(onAction, 'suspend')
  })
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  for (const c of cases) {
    it(`posts the ${c.kind} body to ${c.endpoint}`, async function () {
      const bodies: unknown[] = []
      fetchMock.post(c.endpoint, ({ options }) => {
        bodies.push(JSON.parse(options.body as string))
        return { success: true, updatedCount: 2, sentCount: 2, skippedSelf: 0, failed: [] }
      })
      const onDone = sinon.stub()
      render(
        <BatchUserActionModal
          show
          kind={c.kind}
          users={users}
          onHide={sinon.stub()}
          onDone={onDone}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: c.button }))
      await screen.findByText('Succeeded: 2')
      expect(bodies).to.deep.equal([c.body])
      sinon.assert.notCalled(onDone)
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      sinon.assert.calledOnce(onDone)
    })
  }

  it('transfers projects to the picked owner and skips the caller', async function () {
    const bodies: unknown[] = []
    fetchMock.get(/\/admin\/users\/api\/search-users\?/, {
      users: [{ _id: 'owner', email: 'owner@example.com' }],
    })
    fetchMock.post('/admin/users/api/users/batch-transfer-projects', ({ options }) => {
      bodies.push(JSON.parse(options.body as string))
      return {
        success: true,
        transferredCount: 3,
        skippedSelf: 1,
        failed: [{ userId: 'u2', reason: 'projects_pending' }],
      }
    })
    render(
      <BatchUserActionModal
        show
        kind="transfer"
        users={users}
        onHide={sinon.stub()}
        onDone={sinon.stub()}
      />
    )
    const submit = () =>
      screen.getByRole('button', { name: 'Transfer projects' }) as HTMLButtonElement
    expect(submit().disabled).to.equal(true)

    fireEvent.change(
      screen.getByPlaceholderText('Search users by name or email...'),
      { target: { value: 'owner' } }
    )
    fireEvent.click(await screen.findByRole('button', { name: /owner@example.com/ }))
    await waitFor(() => expect(submit().disabled).to.equal(false))
    fireEvent.click(submit())

    await screen.findByText('Succeeded: 3')
    screen.getByText('Skipped (your own account): 1')
    screen.getByText('Failed: 1')
    screen.getByText('The batch action failed.')
    expect(bodies).to.deep.equal([{ userIds: ['u1', 'u2'], toUserId: 'owner' }])
  })

  it('shows the error notification when the batch endpoint returns an error', async function () {
    fetchMock.post('/admin/users/api/users/batch-admin', {
      success: false,
      error: 'cannot_modify_last_admin',
    })
    render(
      <BatchUserActionModal
        show
        kind="unadmin"
        users={users}
        onHide={sinon.stub()}
        onDone={sinon.stub()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove site admin' }))
    await screen.findByText('At least one active site administrator is required.')
  })

  it('deletes with the email option and the optional transfer target', async function () {
    const bodies: unknown[] = []
    fetchMock.get(/\/admin\/users\/api\/search-users\?/, {
      users: [{ _id: 'heir', email: 'heir@example.com' }],
    })
    fetchMock.post('/admin/users/api/users/batch-delete', ({ options }) => {
      bodies.push(JSON.parse(options.body as string))
      return { success: true, deletedCount: 2, failed: [] }
    })
    const onSuccess = sinon.stub()
    render(
      <BatchDeleteUsersModal
        show
        users={users}
        onHide={sinon.stub()}
        onSuccess={onSuccess}
      />
    )
    fireEvent.click(screen.getByLabelText('Email the users about the deletion'))
    fireEvent.change(
      screen.getByPlaceholderText('Search users by name or email...'),
      { target: { value: 'heir' } }
    )
    fireEvent.click(await screen.findByRole('button', { name: /heir@example.com/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 Accounts' }))
    await waitFor(() => sinon.assert.calledWith(onSuccess, 2))
    expect(bodies).to.deep.equal([
      { userIds: ['u1', 'u2'], sendEmail: true, toUserId: 'heir' },
    ])
  })

  it('deletes without a transfer target when none is picked', async function () {
    const bodies: unknown[] = []
    fetchMock.post('/admin/users/api/users/batch-delete', ({ options }) => {
      bodies.push(JSON.parse(options.body as string))
      return { success: true, deletedCount: 2, failed: [] }
    })
    render(
      <BatchDeleteUsersModal
        show
        users={users}
        onHide={sinon.stub()}
        onSuccess={sinon.stub()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 Accounts' }))
    await waitFor(() => expect(bodies.length).to.equal(1))
    expect(bodies).to.deep.equal([
      { userIds: ['u1', 'u2'], sendEmail: false },
    ])
  })
})
