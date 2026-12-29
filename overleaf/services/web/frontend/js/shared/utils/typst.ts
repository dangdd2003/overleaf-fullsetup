import getMeta from '@/utils/meta'

/** Whether Typst compiles the project. The server has to have it. */
export const isTypstProject = (project?: { compiler?: string } | null) =>
  project?.compiler === 'typst' &&
  Boolean(getMeta('ol-safeCompilers')?.includes('typst'))

export const isTypstFile = (filename: string) => /\.typ$/i.test(filename)
