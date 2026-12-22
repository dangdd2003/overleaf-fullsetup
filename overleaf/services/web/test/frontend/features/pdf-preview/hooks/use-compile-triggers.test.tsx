import { expect } from 'chai'
import sinon from 'sinon'
import { renderHook } from '@testing-library/react'
import useCompileTriggers from '@/features/pdf-preview/hooks/use-compile-triggers'
import { FileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { DetachProvider } from '@/shared/context/detach-context'

describe('useCompileTriggers', function () {
  const paths: Record<string, string> = {
    tex: 'main.tex',
    py: 'src/Plot.PY',
  }

  function changeDoc(detail?: { id: string }) {
    const setChangedAt = sinon.spy()
    const { unmount } = renderHook(
      () => useCompileTriggers(async () => {}, setChangedAt, false),
      {
        wrapper: ({ children }) => (
          <DetachProvider>
            <FileTreePathContext.Provider
              value={{ pathInFolder: (id: string) => paths[id] ?? null } as any}
            >
              {children}
            </FileTreePathContext.Provider>
          </DetachProvider>
        ),
      }
    )
    window.dispatchEvent(new CustomEvent('doc:changed', { detail }))
    unmount()
    return setChangedAt
  }

  it('records changes to files that can change the PDF', function () {
    expect(changeDoc({ id: 'tex' })).to.have.been.calledOnce
    expect(changeDoc({ id: 'unknown' })).to.have.been.calledOnce
    expect(changeDoc()).to.have.been.calledOnce
  })

  it('records changes to Python scripts that may be embedded in the PDF', function () {
    expect(changeDoc({ id: 'py' })).to.have.been.calledOnce
  })
})
