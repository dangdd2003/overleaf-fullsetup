import { expect } from 'chai'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import i18next from 'i18next'
import sinon from 'sinon'
import en from '../../../../../../locales/en.json'
import SyncedProjects from '../../../../frontend/js/components/manage/synced-projects'

const api = '/user/sync/api/projects'
const base = { canSync: true, conflicts: 0, skipped: 0, lastSyncedAt: '2026-01-01T00:00:00.000Z' }
const thesis = {
  ...base, provider: 'dropbox', projectId: 'p1', name: 'Thesis', folder: 'Thesis',
  url: 'https://www.dropbox.com/home/Apps/Overleaf/Thesis', state: 'up_to_date', conflicts: 2,
}
const thesisDrive = {
  ...base, provider: 'google-drive', projectId: 'p1', name: 'Thesis', folder: 'Overleaf/Thesis',
  url: 'https://drive.google.com/drive/folders/x', state: 'up_to_date',
}
const broken = {
  ...base, provider: 'google-drive', projectId: 'p2', name: 'Lab notes', folder: 'Overleaf/Lab notes',
  state: 'failed', error: { code: 'folder_missing' },
}
const stopped = { provider: 'nextcloud', projectId: 'p3', name: 'Old report', folder: 'Overleaf/Old report', state: 'stopped', canSync: true }
const repo = {
  ...base, provider: 'github', projectId: 'p4', name: 'Slides', folder: 'ada/slides', branch: 'main',
  url: 'https://github.com/ada/slides', state: 'pending', canSync: false,
}
const flags = ['ol-dropboxSyncEnabled', 'ol-googleDriveSyncEnabled', 'ol-nextcloudSyncEnabled', 'ol-githubSyncEnabled'] as const

const cloudTable = () => within(screen.getByRole('region', { name: en.sync_management_cloud_title }))
const gitTable = () => within(screen.getByRole('region', { name: en.sync_management_git_title }))
const cloudRow = async (name: string) =>
  within((await cloudTable().findByRole('link', { name })).closest('tr')!)
const gitRow = async (name: string) =>
  within((await gitTable().findByRole('link', { name })).closest('tr')!)
// One service of a project, shown when the row of the project is opened
const service = (key: string) =>
  within(document.getElementById(`cloud-service-${key}`)!)
const expand = async (name: string) =>
  fireEvent.click((await cloudRow(name)).getByRole('button', { name: en.expand }))
const names = (table: ReturnType<typeof cloudTable>) =>
  table.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('link')[0].textContent)

describe('<SyncedProjects/>', function () {
  beforeEach(function () {
    i18next.addResourceBundle('en', 'translation', en, true, true)
    window.metaAttributesCache.set('ol-csrfToken', 'token')
    for (const flag of flags) window.metaAttributesCache.set(flag, true)
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-csrfToken')
    for (const flag of flags) window.metaAttributesCache.delete(flag)
  })

  it('shows one cloud row per project and one row per Git repository', async function () {
    fetchMock.get(api, { projects: [broken, stopped, repo, thesis, thesisDrive] })
    render(<SyncedProjects onFlash={() => {}} />)
    // Thesis is on two cloud services, but one row
    await cloudRow('Lab notes')
    expect(names(cloudTable())).to.deep.equal(['Lab notes', 'Old report', 'Thesis'])
    // A failed service is marked, and its reason shows when the row opens
    expect((await cloudRow('Lab notes')).getAllByText(en.failed)).to.not.be.empty
    await expand('Lab notes')
    service('google-drive-p2').getByText(/Google Drive folder of this project was deleted or moved/)
    service('google-drive-p2').getByRole('button', { name: en.cloud_sync_recreate_folder })
    // Git repositories are synced in the project itself
    const git = await gitRow('Slides')
    expect(git.getAllByText(en.sync_management_state_pending)).to.not.be.empty
    expect(git.getAllByText('main')).to.not.be.empty
    expect(git.queryByRole('button', { name: en.sync_now })).to.equal(null)
    expect(git.getAllByRole('link', { name: 'ada/slides' })[0].getAttribute('href')).to.equal(repo.url)
  })

  it('searches and filters each table on its own', async function () {
    fetchMock.get(api, { projects: [broken, stopped, repo, thesis, thesisDrive] })
    render(<SyncedProjects onFlash={() => {}} />)
    await cloudRow('Thesis')
    fireEvent.change(cloudTable().getByRole('textbox'), { target: { value: 'old' } })
    expect(names(cloudTable())).to.deep.equal(['Old report'])
    fireEvent.change(cloudTable().getByRole('textbox'), { target: { value: '' } })
    fireEvent.click(cloudTable().getByRole('button', { name: en.sync_management_service }))
    fireEvent.click(await cloudTable().findByRole('menuitem', { name: /Nextcloud/ }))
    expect(names(cloudTable())).to.deep.equal(['Old report'])
    // Google Drive is offered when it is on in the account settings
    fireEvent.click(cloudTable().getByRole('button', { name: `${en.sync_management_service}: Nextcloud` }))
    fireEvent.click(await cloudTable().findByRole('menuitem', { name: /Google Drive/ }))
    expect(names(cloudTable())).to.deep.equal(['Lab notes', 'Thesis'])
    fireEvent.click(cloudTable().getByRole('button', { name: `${en.sync_management_service}: Google Drive` }))
    fireEvent.click((await cloudTable().findAllByRole('menuitem', { name: /^All/ }))[0])
    // A project with conflicts is found even though its last sync succeeded
    fireEvent.click(cloudTable().getByRole('button', { name: en.status }))
    fireEvent.click(await cloudTable().findByRole('menuitem', { name: new RegExp(en.sync_management_state_conflict) }))
    expect(names(cloudTable())).to.deep.equal(['Thesis'])
    // The Git table has its own search
    fireEvent.change(gitTable().getByRole('textbox'), { target: { value: 'nomatch' } })
    gitTable().getByText(en.sync_management_empty)
    expect(names(cloudTable())).to.deep.equal(['Thesis'])
  })

  it('shows and filters a stopped Git repository', async function () {
    const unlinked = { ...repo, projectId: 'p5', name: 'Unlinked', state: 'stopped' }
    fetchMock.get(api, { projects: [repo, unlinked] })
    render(<SyncedProjects onFlash={() => {}} />)
    const row = await gitRow('Unlinked')
    expect(row.getAllByText(en.cloud_sync_not_syncing)).to.not.be.empty
    fireEvent.click(gitTable().getByRole('button', { name: en.status }))
    fireEvent.click(await gitTable().findByRole('menuitem', { name: new RegExp(en.cloud_sync_not_syncing) }))
    expect(names(gitTable())).to.deep.equal(['Unlinked'])
  })

  it('translates the reason of a Git row whose account moved to another server', async function () {
    const moved = { ...repo, state: 'failed', error: { code: 'server_changed', message: 'raw' } }
    fetchMock.get(api, { projects: [moved] })
    render(<SyncedProjects onFlash={() => {}} />)
    const row = await gitRow('Slides')
    row.getByText(en.git_sync_server_changed.replace('__provider__', 'GitHub'))
    expect(row.queryByText('raw')).to.equal(null)
  })

  it('syncs every syncable service of a project with one request each', async function () {
    fetchMock.get(api, { projects: [thesis, thesisDrive, stopped] })
    fetchMock.postOnce('/project/p1/dropbox/sync', { ok: true })
    fetchMock.postOnce('/project/p1/google-drive/sync', { ok: true })
    const onFlash = sinon.stub()
    render(<SyncedProjects onFlash={onFlash} />)
    fireEvent.click((await cloudRow('Thesis')).getByRole('button', { name: en.sync_now }))
    await waitFor(() => expect(onFlash.calledWith({ type: 'success', content: '“Thesis” is synced.' })).to.equal(true))
    expect(fetchMock.callHistory.called('/project/p1/dropbox/sync')).to.equal(true)
    expect(fetchMock.callHistory.called('/project/p1/google-drive/sync')).to.equal(true)
    expect(fetchMock.callHistory.called('/project/p3/nextcloud/sync')).to.equal(false)
  })

  it('reports a partial failure with the services that failed', async function () {
    fetchMock.get(api, { projects: [thesis, thesisDrive] })
    fetchMock.post('/project/p1/dropbox/sync', { status: 409, body: { code: 'busy' } })
    fetchMock.post('/project/p1/google-drive/sync', { ok: true })
    const onFlash = sinon.stub()
    render(<SyncedProjects onFlash={onFlash} />)
    fireEvent.click((await cloudRow('Thesis')).getByRole('button', { name: en.sync_now }))
    await waitFor(() => expect(onFlash.calledOnce).to.equal(true))
    expect(onFlash.firstCall.args[0].type).to.equal('error')
    expect(onFlash.firstCall.args[0].content).to.contain('Dropbox')
  })

  it('does not report success when a service has lost its access', async function () {
    const revoked = { ...thesis, state: 'failed', error: { code: 'reconnect_required' }, canSync: false }
    fetchMock.get(api, { projects: [revoked, thesisDrive] })
    fetchMock.post('/project/p1/google-drive/sync', { ok: true })
    const onFlash = sinon.stub()
    render(<SyncedProjects onFlash={onFlash} />)
    fireEvent.click((await cloudRow('Thesis')).getByRole('button', { name: en.sync_now }))
    await waitFor(() => expect(onFlash.calledOnce).to.equal(true))
    expect(onFlash.firstCall.args[0].type).to.equal('error')
    expect(onFlash.firstCall.args[0].content).to.contain('Dropbox')
  })

  it('syncs one service now, and shows the reason when that fails', async function () {
    fetchMock.get(api, { projects: [thesis] })
    fetchMock.postOnce('/project/p1/dropbox/sync', { ok: true })
    const onFlash = sinon.stub()
    render(<SyncedProjects onFlash={onFlash} />)
    await expand('Thesis')
    fireEvent.click(service('dropbox-p1').getAllByRole('button', { name: en.sync_now })[0])
    await waitFor(() => expect(onFlash.calledWith({ type: 'success', content: '“Thesis” is synced.' })).to.equal(true))
    fetchMock.removeRoutes()
    fetchMock.get(api, { projects: [thesis] })
    fetchMock.post('/project/p1/dropbox/sync', { status: 409, body: { code: 'busy' } })
    fireEvent.click(service('dropbox-p1').getAllByRole('button', { name: en.sync_now })[0])
    await waitFor(() => expect(onFlash.calledWith({ type: 'error', content: en.git_sync_busy })).to.equal(true))
  })

  it('stops a cloud service only after a confirmation', async function () {
    fetchMock.get(api, { projects: [thesis] })
    const unlink = '/project/p1/dropbox/unlink'
    fetchMock.post(unlink, { ok: true })
    const onFlash = sinon.stub()
    render(<SyncedProjects onFlash={onFlash} />)
    await expand('Thesis')
    fireEvent.click(service('dropbox-p1').getAllByRole('button', { name: en.more_actions })[0])
    fireEvent.click(await service('dropbox-p1').findByRole('menuitem', { name: en.cloud_sync_stop_project }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(fetchMock.callHistory.called(unlink)).to.equal(false)
    fireEvent.click(dialog.getByRole('button', { name: en.sync_management_stop }))
    await waitFor(() => expect(onFlash.calledOnce).to.equal(true))
    expect(fetchMock.callHistory.called(unlink)).to.equal(true)
    expect(onFlash.firstCall.args[0].content).to.equal('“Thesis” is no longer synced with Dropbox.')
  })

  it('says when the list could not be loaded', async function () {
    fetchMock.get(api, 500)
    render(<SyncedProjects onFlash={() => {}} />)
    await screen.findByText(en.sync_management_load_failed)
  })
})
