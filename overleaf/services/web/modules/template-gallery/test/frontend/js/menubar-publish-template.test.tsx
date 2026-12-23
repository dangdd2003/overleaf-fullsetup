import { expect } from 'chai'
import { cleanup, render, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import MenubarPublishTemplate from '../../../frontend/js/components/publish/menubar-publish-template'
import { ProjectContext } from '@/shared/context/project-context'
import { UserContext } from '@/shared/context/user-context'
import { CommandRegistryProvider } from '@/features/ide-react/context/command-registry-context'

const projectId = 'a'.repeat(24)
const path = `/gallery/api/projects/${projectId}/template`

function view(user: any, ownerId: string | null) {
  const project = ownerId ? { _id: projectId, owner: { _id: ownerId } } : null
  return (
    <UserContext.Provider value={user}>
      <ProjectContext.Provider value={{ projectId, project } as any}>
        <CommandRegistryProvider>
          <MenubarPublishTemplate />
        </CommandRegistryProvider>
      </ProjectContext.Provider>
    </UserContext.Provider>
  )
}

const calls = () => fetchMock.callHistory.calls(path).length

describe('Manage template menu entry', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      templateGalleryEnabled: true,
    } as any)
    fetchMock.get(path, { mode: null, template: null })
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-ExposedSettings')
  })

  it('asks the server once the project shows the user as its owner', async function () {
    const { rerender } = render(view({ id: 'u1' }, null))
    expect(calls()).to.equal(0)
    rerender(view({ id: 'u1' }, 'u1'))
    await waitFor(() => expect(calls()).to.equal(1))
    rerender(view({ id: 'u1' }, 'u1'))
    expect(calls()).to.equal(1)
  })

  it('asks at once for a site admin', async function () {
    render(view({ id: 'u1', isAdmin: true }, null))
    await waitFor(() => expect(calls()).to.equal(1))
  })

  it('does not ask for a collaborator or an anonymous visitor', function () {
    render(view({ id: 'u1' }, 'u2'))
    render(view({ id: null }, 'u2'))
    expect(calls()).to.equal(0)
  })
})
