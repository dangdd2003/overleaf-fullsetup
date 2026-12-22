/**
 * Packages that implicitly load another package (so loading the outer package
 * satisfies the inner dependency without duplicate `\usepackage`).
 */
export const PACKAGE_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  mathtools: ['amsmath'],
  amssymb: ['amsfonts'],
}

// Mask comments without changing CodeMirror or OT offsets. A pair of
// backslashes escapes itself, not a following percent sign.
export function stripLatexComments(source: string): string {
  return source.replace(/\\[\\%]|%[^\r\n]*/g, token =>
    token.startsWith('%') ? ' '.repeat(token.length) : token
  )
}

export function parsePreamble(source: string) {
  const text = stripLatexComments(source)
  const begin = /\\begin\s*\{document\}/.exec(text)?.index ?? null
  const preamble = begin === null ? text : text.slice(0, begin)
  const packages = new Set<string>()
  const declaration = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g
  for (const match of preamble.matchAll(declaration)) {
    for (const part of match[1].split(',')) {
      const name = part.trim()
      if (!name) continue
      packages.add(name)
      if (Object.hasOwn(PACKAGE_IMPLIES, name)) {
        for (const implied of PACKAGE_IMPLIES[name]) packages.add(implied)
      }
    }
  }
  return { begin, packages }
}
