// Tokens for the spec language (see SPEC.md).

export type Token =
  | { t: 'ident'; v: string; line: number; col: number }
  | { t: 'num'; v: number; line: number; col: number }
  | { t: 'str'; v: string; line: number; col: number }
  | { t: 'text'; v: string; line: number; col: number } // text inside a literal: <b>text</b>
  | { t: 'punct'; v: string; line: number; col: number }
  | { t: 'eof'; v: ''; line: number; col: number }

export class SpecSyntaxError extends Error {
  constructor(message: string, readonly line: number, readonly col: number) {
    super(`${line}:${col}: ${message}`)
  }
}

// longest first, so `==` wins over `=`
const PUNCT = ['..=', '..', '==', '!=', ':=', '/>', '</', '(', ')', '{', '}', '<', '>', ',', ':', '.', '=', '+', '-', '*', '/', '&', '|']

// What the characters mean depends on where they are, innermost last:
//   code      outside literals, and inside `{...}`
//   open      in `<tag ...`, where names can contain `-`
//   close     in `</tag`
//   children  between `<tag>` and `</tag>`, where anything but `<` and `{` is text
type Mode = 'code' | 'open' | 'close' | 'children'

export function lex(src: string): Token[] {
  const out: Token[] = []
  const modes: Mode[] = ['code']
  const mode = () => modes[modes.length - 1]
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
    if (mode() === 'children' && c !== '<' && c !== '{') {
      const start = { line, col: col() }
      const from = i
      while (i < src.length && src[i] !== '<' && src[i] !== '{') if (src[i++] === '\n') line++, (lineStart = i)
      out.push({ t: 'text', v: src.slice(from, i), ...start })
      continue
    }
    const start = { line, col: col() }
    if (src.startsWith('//', i) || src.startsWith('/*', i))
      throw new SpecSyntaxError(`there are no comments: whatever matters has to be specified`, start.line, start.col)
    if (/[A-Za-z_]/.test(c)) {
      const name = mode() === 'code' ? /^[A-Za-z_][A-Za-z0-9_]*/ : /^[A-Za-z_][A-Za-z0-9_-]*/
      const m = name.exec(src.slice(i))!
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
    if (p === '<') modes.push('open')
    else if (p === '</') modes.push('close')
    else if (p === '{') modes.push('code')
    else if (p === '}' && modes.length > 1) modes.pop()
    else if (p === '/>' && mode() === 'open') modes.pop()
    else if (p === '>' && mode() === 'open') modes[modes.length - 1] = 'children'
    else if (p === '>' && mode() === 'close') modes.pop(), mode() === 'children' && modes.pop()
  }
  out.push({ t: 'eof', v: '', line, col: col() })
  return out
}
