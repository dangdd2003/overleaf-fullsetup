import { act } from '@testing-library/react'

const original = globalThis.IntersectionObserver
let observers: Array<{ element?: Element; callback: () => void }> = []

/** Replaces the browser's observer, which jsdom does not have */
export function stubIntersectionObserver({ visible }: { visible: boolean }) {
  observers = []
  globalThis.IntersectionObserver = class {
    observer: (typeof observers)[number]
    constructor(callback: (entries: any[]) => void) {
      this.observer = { callback: () => callback([{ isIntersecting: true }]) }
    }

    observe(element: Element) {
      this.observer.element = element
      observers.push(this.observer)
      if (visible) this.observer.callback()
    }

    disconnect() {
      observers = observers.filter(observer => observer !== this.observer)
    }
  } as any
}

/** Scrolls to the first section that was not in view yet */
export function scrollToNext() {
  act(() => observers[0].callback())
}

export function waitingSections() {
  return observers.length
}

export function restoreIntersectionObserver() {
  globalThis.IntersectionObserver = original
}
