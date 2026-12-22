import { useEffect, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import type { ProviderLibrary, ReferencesProvider } from '../../../types'

type ProviderLibrariesState = {
  libraries: ProviderLibrary[]
  loading: boolean
  error: unknown
}

export function providerLibraryKey(library: ProviderLibrary) {
  return `${library.libraryType}:${library.libraryId}`
}

export function useProviderLibraries(
  provider: ReferencesProvider,
  enabled: boolean
): ProviderLibrariesState {
  const [state, setState] = useState<ProviderLibrariesState>({
    libraries: [],
    loading: enabled,
    error: null,
  })

  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    setState({ libraries: [], loading: true, error: null })
    getJSON<{ libraries: ProviderLibrary[] }>(`/references/${provider}/libraries`)
      .then(({ libraries }) => {
        if (!cancelled) setState({ libraries, loading: false, error: null })
      })
      .catch(error => {
        if (!cancelled) setState({ libraries: [], loading: false, error })
      })
    return () => {
      cancelled = true
    }
  }, [provider, enabled])

  return state
}
