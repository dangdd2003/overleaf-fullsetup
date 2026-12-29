import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import AdminUserSessionsCard from '../../frontend/js/components/admin-user-sessions-card'
import AdminUserProjectsCard from '../../frontend/js/components/admin-user-projects-card'
import TransferProjectModal from '../../frontend/js/components/transfer-project-modal'
import AdminUserAuditTrailCard from '../../frontend/js/components/admin-user-audit-trail-card'

const auditEndpoint = '/admin/users/api/users/u1/audit-logs'
const projectsEndpoint = new RegExp('/admin/users/api/users/u1/projects\\?')
const auditFirstPage = auditEndpoint + '?page=1&limit=10'

describe('admin user account cards', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  describe('sessions', function () {
    it('shows the IP address and the start time of each session', async function () {
      fetchMock.get('/admin/users/api/users/u1/sessions', {
        sessions: [
          {
            ip_address: '203.0.113.7',
            session_created: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
          },
        ],
        count: 1,
      })
      render(
        <AdminUserSessionsCard
          userId="u1"
          userEmail="user@example.com"
          isSelf={false}
          onError={sinon.spy()}
          onSuccess={sinon.spy()}
        />
      )

      await screen.findByText('203.0.113.7')
      expect(screen.getByRole('columnheader', { name: 'Signed in' })).to.exist
    })
  })

  describe('projects', function () {
    const projects = {
      projects: [
        {
          _id: 'p1',
          name: 'Thesis',
          lastUpdated: null,
          collaboratorCount: 1,
          accessLevel: 'private',
        },
      ],
      total: 1,
      totalPages: 1,
      page: 1,
    }

    it('disables the transfer buttons on the own account', async function () {
      fetchMock.get(
        projectsEndpoint,
        projects
      )
      render(
        <AdminUserProjectsCard
          userId="u1"
          userEmail="user@example.com"
          isSelf
          onError={sinon.spy()}
          onSuccess={sinon.spy()}
        />
      )

      await screen.findByText('Thesis')
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
      expect(screen.getByRole('menuitem', { name: 'Change owner' }).classList.contains('disabled')).to.be.true
      expect((screen.getByRole('button', { name: 'Transfer All Projects' }) as HTMLButtonElement).disabled).to.be.true
      expect(
        screen.getByText(
          'Projects owned by your own account cannot be transferred here.'
        )
      ).to.exist
    })

    it('lets the own account restore a deleted project but not purge it', async function () {
      fetchMock.get(projectsEndpoint, {
        ...projects,
        projects: [{ ...projects.projects[0], status: 'deleted', deletedAt: '2026-01-01T00:00:00.000Z' }],
      })
      render(
        <AdminUserProjectsCard
          userId="u1"
          userEmail="user@example.com"
          isSelf
          onError={sinon.spy()}
          onSuccess={sinon.spy()}
        />
      )

      await screen.findByText('Thesis')
      expect((screen.getByRole('button', { name: 'Restore' }) as HTMLButtonElement).disabled).to.be.false
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
      expect(screen.getByRole('menuitem', { name: 'Permanently Delete' }).classList.contains('disabled')).to.be.true
    })

    it('enables the transfer buttons for another account', async function () {
      fetchMock.get(
        projectsEndpoint,
        projects
      )
      render(
        <AdminUserProjectsCard
          userId="u1"
          userEmail="user@example.com"
          onError={sinon.spy()}
          onSuccess={sinon.spy()}
        />
      )

      await screen.findByText('Thesis')
      expect((screen.getByRole('button', { name: 'More actions' }) as HTMLButtonElement).disabled).to.be.false
    })
  })

  describe('transfer project modal', function () {
    it('tells that a single transfer tags the project for the new owner', function () {
      render(
        <TransferProjectModal
          show
          onHide={sinon.spy()}
          fromUserId="u1"
          fromUserEmail="old@example.com"
          projectId="p1"
          projectName="Thesis"
          onSuccess={sinon.spy()}
        />
      )

      expect(
        screen.getByText(
          /transferred-from-old@example\.com in the new owner's account/
        )
      ).to.exist
    })
  })

  describe('audit trail', function () {
    const firstPage = {
      auditLogs: [
        {
          _id: '6700000000000000000000aa',
          userId: 'u1',
          operation: 'admin-update-features',
          ipAddress: '198.51.100.2',
          info: {},
          timestamp: '2026-03-01T10:00:00Z',
        },
        {
          _id: '6700000000000000000000bb',
          userId: 'u1',
          operation: 'admin-future-operation',
          info: {},
          timestamp: '2026-03-01T09:00:00Z',
        },
      ],
      total: 2,
      page: 1,
      totalPages: 1,
      counts: {
        all: 12,
        operations: [
          { operation: 'admin-update-features', count: 3 },
          { operation: 'login', count: 9 },
        ],
      },
    }

    it('displays import metadata without needing the original URLs', async function () {
      fetchMock.get(auditFirstPage, {
        ...firstPage,
        auditLogs: [{
          ...firstPage.auditLogs[0],
          operation: 'open-in-overleaf-import',
          info: {
            source: 'snip_uri', importHosts: ['files.example'], importFiles: 2,
            importBytes: 1234, importCompiler: 'xelatex',
          },
        }],
      })
      render(<AdminUserAuditTrailCard userId="u1" />)
      await screen.findAllByText('Project Imported from Website')
      for (const label of ['Source hosts:', 'Files supplied:', 'Imported bytes:', 'Compiler:']) {
        expect(screen.getAllByText(label)).not.to.be.empty
      }
      expect(screen.getAllByText('files.example')).not.to.be.empty
    })

    it('labels known operations and humanizes unknown ones', async function () {
      fetchMock.get(auditFirstPage, firstPage)
      fetchMock.get(`${auditFirstPage}&operation=admin-update-features`, firstPage)
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findAllByText('Features Updated')
      expect(screen.getByText('Admin future operation')).to.exist
      expect(screen.queryByText('admin-future-operation')).to.be.null
    })

    it('searches by action or IP address, passing the search to the endpoint', async function () {
      fetchMock.get(auditFirstPage, firstPage)
      fetchMock.get(`${auditFirstPage}&search=198.51.100.2`, {
        ...firstPage,
        total: 1,
        auditLogs: [firstPage.auditLogs[0]],
      })
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findAllByText('Features Updated')
      fireEvent.change(
        screen.getByPlaceholderText('Search by action or IP address...'),
        { target: { value: '198.51.100.2' } }
      )

      await waitFor(() =>
        expect(
          fetchMock.callHistory.called(`${auditFirstPage}&search=198.51.100.2`)
        ).to.be.true
      )
    })

    it('matches the search against translated action labels too', async function () {
      fetchMock.get(auditFirstPage, firstPage)
      fetchMock.get(`begin:${auditFirstPage}&search=Features`, firstPage)
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findAllByText('Features Updated')
      fireEvent.change(
        screen.getByPlaceholderText('Search by action or IP address...'),
        { target: { value: 'Features' } }
      )

      await waitFor(() => {
        const searched = fetchMock.callHistory
          .calls()
          .map(call => call.url)
          .find(url => url.includes('search=Features'))
        expect(searched).to.exist
        const codes = new URL(searched!, 'http://x').searchParams
          .get('searchOperations')!
          .split(',')
        expect(codes).to.include('admin-update-features')
      })
    })

    it('names access levels and exports instead of showing their codes', async function () {
      fetchMock.get(auditFirstPage, {
        auditLogs: [
          {
            _id: '6700000000000000000000ef',
            userId: 'u1',
            operation: 'toggle-access-level',
            info: { publicAccessLevel: 'tokenBased' },
            timestamp: '2026-03-01T08:00:00Z',
          },
          {
            _id: '6700000000000000000000f0',
            userId: 'u1',
            operation: 'project-exported-markdown',
            info: {},
            timestamp: '2026-03-01T08:00:00Z',
          },
        ],
        total: 2,
        page: 1,
        totalPages: 1,
        counts: { all: 2, operations: [] },
      })
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findAllByText('Project Exported (Markdown)')
      expect(screen.getByText('Link sharing')).to.exist
      expect(screen.queryByText('tokenBased')).to.be.null
    })

    it('names feature changes, a reset as the default', async function () {
      fetchMock.get(auditFirstPage, {
        auditLogs: [
          {
            _id: '6700000000000000000000f2',
            userId: 'u1',
            operation: 'admin-update-features',
            info: { gitBridge: null, trackChanges: false, collaborators: -1 },
            timestamp: '2026-03-01T08:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
        counts: { all: 1, operations: [] },
      })
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findByText('Git integration:')
      expect(screen.getByText('Default')).to.exist
      expect(screen.getByText('Track changes:')).to.exist
      expect(screen.getByText('Off')).to.exist
      expect(screen.getByText('Unlimited')).to.exist
      expect(screen.queryByText('Git bridge:')).to.be.null
    })

    it('names AI credit adjustments by their action', async function () {
      fetchMock.get(auditFirstPage, {
        auditLogs: [
          {
            _id: '6700000000000000000000f1',
            userId: 'u1',
            operation: 'admin-ai-credits-adjust',
            info: { action: 'deduct', amount: 1 },
            timestamp: '2026-03-01T08:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
        counts: { all: 1, operations: [] },
      })
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findByText('Deduct credits')
      expect(screen.getByText('Action:')).to.exist
      expect(screen.getByText('Amount:')).to.exist
    })

    it('marks an initiator that was deleted', async function () {
      fetchMock.get(auditFirstPage, {
        auditLogs: [
          {
            _id: '6700000000000000000000cc',
            userId: 'u1',
            operation: 'login',
            initiatorId: 'del-1',
            initiator: {
              name: 'Gone User',
              email: 'gone@example.com',
              deleted: true,
            },
            info: {},
            timestamp: '2026-03-01T08:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
        counts: { all: 1, operations: [{ operation: 'login', count: 1 }] },
      })
      render(<AdminUserAuditTrailCard userId="u1" />)

      const link = await screen.findByRole('link', { name: 'Gone User' })
      expect(link.getAttribute('href')).to.equal('/admin/users/del-1')
      expect(screen.getByText('Deleted user')).to.exist
    })

    it("reads a project's log from its endpoint, with readable action labels", async function () {
      const endpoint = '/admin/project/p1/audit-logs'
      fetchMock.get(`${endpoint}?page=1&limit=10`, {
        auditLogs: [
          {
            _id: '6700000000000000000000dd',
            operation: 'send-invite',
            initiatorId: 'u1',
            initiator: { name: 'Ada', email: 'ada@example.com' },
            info: {},
            timestamp: '2026-03-01T08:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
        counts: { all: 1, operations: [{ operation: 'send-invite', count: 1 }] },
      })
      render(
        <AdminUserAuditTrailCard
          endpoint={endpoint}
          title="Audit logs"
          emptyText="No audit logs found"
        />
      )

      expect(await screen.findAllByText('Invite Sent')).to.not.be.empty
      expect(screen.getByText('Audit logs')).to.exist
      expect(screen.queryByText('send-invite')).to.be.null
    })

    it('replaces audit rows when paging and resets the page on a size change', async function () {
      fetchMock.get(auditFirstPage, { ...firstPage, total: 12, totalPages: 2 })
      fetchMock.get(`${auditEndpoint}?page=2&limit=10`, {
        ...firstPage, page: 2, total: 12, totalPages: 2,
        auditLogs: [{ ...firstPage.auditLogs[0], ipAddress: '203.0.113.20' }],
      })
      fetchMock.get(`${auditEndpoint}?page=1&limit=50`, firstPage)
      render(<AdminUserAuditTrailCard userId="u1" />)
      fireEvent.click(await screen.findByRole('button', { name: /go to last page/i }))
      await screen.findByText('203.0.113.20')
      expect(screen.queryByText('198.51.100.2')).to.be.null
      fireEvent.click(screen.getByRole('button', { name: '10 per page' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '50 per page' }))
      await screen.findByText('198.51.100.2')
      expect(fetchMock.callHistory.called(`${auditEndpoint}?page=1&limit=50`)).to.equal(true)
    })

    it('filters by operation, passing it to the endpoint', async function () {
      fetchMock.get(auditFirstPage, firstPage)
      fetchMock.get(`${auditFirstPage}&operation=admin-update-features`, firstPage)
      render(<AdminUserAuditTrailCard userId="u1" />)

      await screen.findAllByText('Features Updated')
      fireEvent.click(await screen.findByRole('button', { name: 'Action' }))
      expect(screen.getByRole('menuitem', { name: /All \(12\)/ })).to.exist
      fireEvent.click(screen.getByRole('menuitem', { name: /Features Updated/ }))

      // the filtered request starts again from page 1
      await waitFor(() =>
        expect(
          fetchMock.callHistory.called(
            `${auditFirstPage}&operation=admin-update-features`
          )
        ).to.be.true
      )
    })
  })
})
