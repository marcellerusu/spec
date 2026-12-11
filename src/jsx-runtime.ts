import { jsx, type Pattern } from './pattern.ts'

export { jsx, jsx as jsxs }

export function Fragment(): never {
  throw new Error('pattern: fragments are not supported')
}

export namespace JSX {
  export type Element = Pattern<{}>
  export interface IntrinsicElements {
    [tag: string]: { [attr: string]: unknown }
  }
  export interface ElementChildrenAttribute {
    children: {}
  }
}
