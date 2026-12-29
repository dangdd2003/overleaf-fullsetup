export const createLintWorker = () =>
  new Worker(
    /* webpackChunkName: "typst-linter-worker" */
    new URL('./typst-linter.worker.ts', import.meta.url),
    { type: 'module' }
  )
