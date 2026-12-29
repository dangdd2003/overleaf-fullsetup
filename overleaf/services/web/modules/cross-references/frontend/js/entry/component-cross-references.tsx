import { ComponentType, useEffect, useState } from 'react'
import getMeta from '@/utils/meta'
import { debugConsole } from '@/utils/debugging'

export default function CrossReferences() {
  const enabled = getMeta('ol-ExposedSettings')?.crossReferences === true
  const [Editor, setEditor] = useState<ComponentType | null>(null)

  useEffect(() => {
    if (!enabled) return
    let stale = false
    import(
      /* webpackChunkName: "cross-references" */ '../components/cross-references-editor'
    )
      .then(loaded => {
        if (!stale) setEditor(() => loaded.default)
      })
      .catch(debugConsole.error)
    return () => {
      stale = true
    }
  }, [enabled])

  return Editor && <Editor />
}
