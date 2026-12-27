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

  describe('Ctrl+Shift+Enter', function () {
    const press = (startCompile: () => Promise<void>, init = {}) => {
      const { unmount } = renderHook(
        () => useCompileTriggers(startCompile, () => {}, false),
        { wrapper: DetachProvider }
      )
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          shiftKey: true,
          ...init,
        })
      )
      unmount()
    }

    it('compiles the whole document for users with Current page mode', function () {
      window.metaAttributesCache.set('ol-canUseCurrentPageCompile', true)
      const startCompile = sinon.stub().resolves()
      press(startCompile)
      press(startCompile, { ctrlKey: false, metaKey: true })
      expect(startCompile.args).to.deep.equal([
        [{ wholeDocument: true }],
        [{ wholeDocument: true }],
      ])
    })

    it('does nothing without it, as before', function () {
      const startCompile = sinon.stub().resolves()
      press(startCompile)
      window.metaAttributesCache.set('ol-canUseCurrentPageCompile', false)
      press(startCompile)
      sinon.assert.notCalled(startCompile)
    })
  })
})
