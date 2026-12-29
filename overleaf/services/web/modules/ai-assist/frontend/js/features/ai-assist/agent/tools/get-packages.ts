import { AgentTool } from './registry'

export const getPackagesTool: AgentTool = {
  suspends: false,
  mutates: false,
  spec: {
    name: 'get_packages',
    description:
      "The documentclass, every \\usepackage and every Typst @preview import in the project, with the file and line that loads it. Use this to check whether a command's package is available before assuming it is missing.",
    parameters: { type: 'object', properties: {}, required: [] },
  },

  async execute(_args = {}, handle) {
    const [index, settings] = await Promise.all([
      handle.index(),
      handle.getProjectSettings().catch(() => null),
    ])
    return {
      documentClass: index.outline.documentClass,
      compiler: settings?.compiler?.compiler ?? 'pdflatex',
      imageName: settings?.compiler?.imageName ?? null,
      packages: index.packages,
    }
  },

  render(result: any) {
    if (result?.error) return JSON.stringify(result)

    if (result.packages) {
      // Only Typst packages have a version; such a project has no LaTeX header
      const typstOnly =
        !result.documentClass &&
        result.packages.length > 0 &&
        result.packages.every((pkg: any) => pkg.version)
      const header = typstOnly
        ? []
        : [
            `documentclass: ${result.documentClass ?? 'unknown'}`,
            `compiler: ${result.compiler ?? 'unknown'}${result.imageName ? ` (${result.imageName})` : ''}`,
          ]
      const pkgLines = result.packages.map((pkg: any) => {
        const optStr = pkg.options ? ` [${pkg.options}]` : ''
        const version = pkg.version ? ` ${pkg.version}` : ''
        const kind = pkg.kind ? ` (${pkg.kind})` : ''
        return `${pkg.name}${version}${kind}${optStr}  (${pkg.path}:${pkg.line})`
      })
      return [...header, ...pkgLines].join('\n')
    }

    return JSON.stringify(result)
  },
}
