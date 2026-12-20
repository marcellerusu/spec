// What a spec compiles to: plain data, with nothing about how it's run.

import fc from 'fast-check'
import type { Pattern } from './pattern.ts'

export type Where = { file: string; line: number; code: string }

// ---- conditions (data) ------------------------------------------------------

/**
 * `for d in all(p) where cond` in a condition: the elements matching `node` (`list` and `read` together) for which
 * some way of reading their values through `read` passes `where`. Every element matching `list` has to fit `read`.
 */
export type Filtered = { list: Pattern | Snapshot | Query; read: Pattern; node: Pattern; where: (b: Values) => Cond[]; at: Where }

/**
 * `result for d in all(list) where cond`: for each element of `list` with a way of reading `d` that passes `where`, the
 * elements matching `result`, built with those values. It's a `Filtered` that gives other elements than its own.
 */
export type Comprehension = Filtered & { result: (b: Values) => Pattern | Query }
/**
 * Elements found by asking the page, not by looking at each element alone: those matching `pattern`, those each
 * comprehension gives, and those of each of `parts`. `p | q` joins them.
 */
export type Query = {
  pattern: Pattern
  comps: Comprehension[]
  parts: Query[]
  /** `q & p`: only the elements that also match this */
  only?: Pattern
  /** a call to a pattern that calls itself, as its name and arguments: each one is expanded once, so a cycle ends */
  call?: string
}
export const isQuery = (m: unknown): m is Query => typeof m === 'object' && m !== null && 'comps' in m

/**
 * `name := all(p)`: copies of the elements matching `p`, made when it's reached. A behaviour's body is built afresh each
 * time it runs, so each run has its own.
 *
 * * Not a final design: each element is deep-copied (`cloneNode(true)`), with everything inside it, because a pattern
 * read from it later can look at what's inside. On a big page that could be slow.
 */
export class Snapshot {
  els: Element[] = []
  constructor(readonly name: string) {}
}
/** `for n in lo..=hi where cond` in a condition: the conditions for each number in the range. It counts the numbers whose conditions all hold. */
export type Numbers = { each: Cond[][] }
/** What `some`, `none` and `len` count. */
export type Matches = Pattern | Filtered | Numbers | Query
export const isFiltered = (m: Matches): m is Filtered => 'where' in m
export const isNumbers = (m: Matches): m is Numbers => 'each' in m

/** A yes/no question about the page. Evaluated by the interpreter when it's reached. */
export type Cond =
  | { kind: 'some' | 'none'; node: Matches }
  | { kind: 'fits'; node: Pattern | Snapshot | Query; read: Pattern } // every element of `node` matches `read`
  | { kind: 'count'; l: Matches | number; r: Matches | number } // l == r, a pattern being how many elements match it
  | { kind: 'known'; ok: boolean } // a comparison of values, which doesn't depend on the page
  | { kind: 'invalid'; message: string; where: Where } // a value had the wrong type: fails the run when it's reached

// ---- commands (data) --------------------------------------------------------

export type Command =
  | { kind: 'assert'; cond: Cond; message: string; where: Where }
  | { kind: 'press'; name: 'click' | 'right click' | 'hover'; node: Pattern; where: Where }
  | { kind: 'drag'; node: Pattern; to: Pattern; where: Where }
  | { kind: 'type'; text: string; node: Pattern; where: Where } // replaces what's in the field
  | { kind: 'keypress'; key: Key; where: Where }
  | { kind: 'forAll'; node: Pattern; from?: Snapshot | Query; body: (b: Values) => Command[]; where: Where; show(b: Values): string } // `show`: its line, with the values read. `from`: read from these elements, not the page
  | { kind: 'remember'; node: Pattern | Query; into: Snapshot; where: Where } // name := all(node)
  | { kind: 'when'; cond: Cond; body: Command[]; where: Where }
  | { kind: 'within'; node: Pattern; body: Command[]; where: Where; label: string } // `body` only looks inside the one element matching `node`
  | { kind: 'call'; behaviour: Behaviour; c: Values; where: Where }

/** Values by name, for parameters or the names in a `for`. */
export type Values = Record<string, unknown>

/** The keys a spec can press, and what the browser calls them. */
export const KEYS = {
  space: ' ',
  enter: 'Enter',
  escape: 'Escape',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
} as const
export type Key = keyof typeof KEYS
export const isKey = (name: string): name is Key => Object.hasOwn(KEYS, name)

// ---- behaviours -------------------------------------------------------------

/** The values a run can get for a parameter that isn't read from the page. */
export const GENERATORS = {
  nat: fc.nat(),
  bool: fc.boolean(),
  // both are text as a page shows it, or it couldn't be found again: not empty, and no spaces to drop.
  // words, so a failure is easy to read
  string: fc.lorem(),
  // any characters. longer than fast-check's default, which rarely finds an app that doesn't escape its HTML
  rawstring: fc
    .string({ minLength: 1, size: 'medium' })
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== ''),
}

export type Generated = { name: string; type: keyof typeof GENERATORS }

/** Random values for `params`, from `random`, so a seed repeats them. */
export const generate = (params: Generated[], random: () => number): Values =>
  Object.fromEntries(params.map(({ name, type }) => [name, fc.sample<unknown>(GENERATORS[type], { seed: Math.floor(random() * 2 ** 32) | 0, numRuns: 1 })[0]]))

export type Behaviour = {
  kind: 'behaviour'
  name: string
  /** its parameters' names, in order */
  params: string[]
  /** a call to it with these values, as the spec writes it: `apply_filter(kind: Filter.todo)` */
  show(c: Values): string
  /** one of its parameter's values, as the spec writes it: `"a"`, `3`, `Filter.todo` */
  describe(param: string, v: unknown): string
  /** lists the candidates on the page: its variables are the behaviour's values */
  node: Pattern
  /** every combination of its enum inputs (one empty combination if it has none) */
  cases: Record<string, string>[]
  /** its other inputs: each run gets a random value for them */
  generated: Generated[]
  /** its inputs typed as a range: each value is a candidate, crossed with those from the page */
  enumerated: { name: string; values: number[] }[]
  /** `node` with its variables filled in */
  apply(c: Values): Pattern
  /**
   * the rest of its `where`, one condition at a time: checking stops at the first that fails, so the rest aren't built.
   * A part of `where` that reads a parameter in `unknown` is left out: it has no value yet
   */
  guard(c: Values, unknown?: ReadonlySet<string>): Iterable<Cond>
  /** its body */
  build(c: Values): Command[]
}

/** A behaviour's name in the report, with the inputs it ran with: `chord(input: .mouse)`. */
export function nameOf(b: Behaviour, c: Values): string {
  const inputs = Object.keys(b.cases[0])
  return inputs.length ? `${b.name}(${inputs.map((k) => `${k}: .${c[k]}`).join(', ')})` : b.name
}

// ---- patterns -----------------------------------------------------------------

/**
 * A pattern the spec declares, as the debugger's patterns tab lists it. Each parameter is read off the page (`page`),
 * as a behaviour's values are, unless it can't be: it goes through arithmetic, it's under a pattern that calls itself,
 * or only some alternatives of `p | q` read it. Then it's an input: an enum's cases, `true` or `false`, or typed.
 */
export type DeclaredPattern = {
  kind: 'pattern'
  name: string
  /** its parameters, in order, and where each one's value comes from */
  params: { name: string; kind: 'page' | 'enum' | 'bool' | 'string' | 'nat'; cases?: string[] }[]
  /** one of its parameter's values, as the spec writes it: `"a"`, `3`, `State.open` */
  describe(param: string, v: unknown): string
  /**
   * it with `values`: its inputs' values, and maybe some read off the page. Those read off the page that have no value
   * are variables, so finding it reads them. A pattern that calls itself is a query: the runner finds its elements
   */
  apply(values: Values): Pattern | Query
}

// ---- invariants -------------------------------------------------------------

/**
 * Something that's always true of the page: on load and after every action.
 * Unlike a behaviour, it's checked for every match of `node` that passes `guard`, not one picked at random.
 */
export type Invariant = {
  kind: 'invariant'
  name: string
  node: Pattern
  /** it with these values, as the spec writes a call: `filter_decides_whats_hidden(kind: Filter.todo)` */
  show(c: Values): string
  /** `body` may only contain commands that read the page */
  build(c: Values): { guard: Cond[]; body: Command[] }
}
