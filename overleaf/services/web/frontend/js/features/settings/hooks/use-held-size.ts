import { useLayoutEffect, useRef } from 'react'
import customLocalStorage from '@/infrastructure/local-storage'

type Size = { viewport: number; width: number; height: number }

/**
 * Keeps an element at the size it had on the last visit until its data has
 * loaded, so that nothing around it moves when the data arrives. Only sizes
 * are stored.
 */
export function useHeldSize(id: string, loading: boolean) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const key = `settings.size.${id}`
    if (loading) {
      const last: Size | null = customLocalStorage.getItem(key)
      if (last?.viewport === window.innerWidth && last.height > 0) {
        element.style.minWidth = `${last.width}px`
        element.style.minHeight = `${last.height}px`
      }
      return
    }
    element.style.minWidth = ''
    element.style.minHeight = ''
    const observer = new ResizeObserver(() => {
      const { width, height } = element.getBoundingClientRect()
      const size: Size = { viewport: window.innerWidth, width, height }
      customLocalStorage.setItem(key, size)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [id, loading])

  return ref
}
