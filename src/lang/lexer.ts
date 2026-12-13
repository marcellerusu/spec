// Tokens for the spec language (see SYNTAX.md).

export type Token =
  | { t: 'ident'; v: string; line: number; col: number }
  | { t: 'num'; v: number; line: number; col: number }
  | { t: 'str'; v: string; line: number; col: number }
  | { t: 'punct'; v: string; line: number; col: number }
  | { t: 'eof'; v: ''; line: number; col: number }

export class SpecSyntaxError extends Error {
  constructor(message: string, readonly line: number, readonly col: number) {
    super(`${line}:${col}: ${message}`)
  }
}

// longest first, so `...` wins over `.` and `:=` over `:`
const PUNCT = ['...', ':=', '/>', '</', '(', ')', '{', '}', '[', ']', '<', '>', ',', ':', '.', '=', '+', '-', '/']

export function lex(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  let line = 1
  let lineStart = 0
  const col = () => i - lineStart + 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') {
      i++, line++, (lineStart = i)
      continue
    }
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    const start = { line, col: col() }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!
      out.push({ t: 'ident', v: m[0], ...start })
      i += m[0].length
      continue
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!
      out.push({ t: 'num', v: Number(m[0]), ...start })
      i += m[0].length
      continue
    }
    if (c === '"') {
      let s = ''
      i++
      while (src[i] !== '"') {
        if (i >= src.length || src[i] === '\n') throw new SpecSyntaxError('unterminated string', start.line, start.col)
        if (src[i] === '\\') i++
        s += src[i++]
      }
      i++
      out.push({ t: 'str', v: s, ...start })
      continue
    }
    const p = PUNCT.find((p) => src.startsWith(p, i))
    if (!p) throw new SpecSyntaxError(`unexpected character ${JSON.stringify(c)}`, start.line, start.col)
    out.push({ t: 'punct', v: p, ...start })
    i += p.length
  }
  out.push({ t: 'eof', v: '', line, col: col() })
  return out
}
