# Semantics: decisions so far

The library defines **specs** for web apps. A spec is a behaviour that runs as an
automated UI test against the real rendered DOM. It never runs against the
implementation's internal state.

## Purpose

The spec is the source of truth. It's not an app library. The loop:

1. An LLM reads the spec and generates an HTML app.
2. The spec runs against that generated app.
3. The result says whether the app does what the spec says.

**Unspecified behaviour is the spec author's responsibility.** Whatever the spec
doesn't constrain, the generated app is free to choose. Example: `expand` only
asserts "not `init`", so a flagged cell may stop the cascade or may not.

## Where tests run

- Every test runs against the one LLM-generated HTML app, starting from
  whatever page it renders when it loads.
- There are no root patterns, sample pages or setup hooks.
- **Each run reloads the page.** Runs are independent. (Continuing on the same
  page to reach later game states is a later decision.)
- **Failures feed the repair loop.** The runner reports which behaviours
  failed. The LLM uses that report to fix the app, and the loop repeats until
  every behaviour passes. Reproducing a specific random layout is not a goal
  for now.
- How often `assume` throws runs away is a problem for later.

## Principle: state lives in the DOM

Every web app being specified must expose its state in the DOM (e.g.
`data-state`, `data-is-mine`). This is a deliberate limitation: it is what makes
behaviours checkable from the outside, whatever the implementation. The DOM
defines the domain too. For example, the board is whatever cells exist, so specs
contain no bounds checks.

## Patterns

A pattern is JSX that describes what part of the DOM looks like.

- **`<any>`** matches an element with any tag.
- **Attributes match partially.** The listed attributes must be present and equal. Any others are ignored.
- **How a value compares depends on its type in the pattern.**
  - **Strings** compare as strings, done in CSS: `data-state="open"` →
    `[data-state="open"]`.
  - **Numbers** compare numerically, done in JS: `data-x={3}` matches
    `data-x="3"` and `data-x="3.0"`. CSS only checks that the attribute is
    present.
  - Integers and floats are not distinguished.
  - An attribute that isn't a valid number (empty, `"abc"`) never matches a
    number or a numeric matcher.
- **Attribute values can be matchers.** `data-x={within(1, 3)}` matches any
  numeric value from 1 to 3 (inclusive). This lets a single pattern describe an
  area, e.g. `around` (a 3×3 block).
  - Implementation (correctness first): CSS only checks that the attribute is
    present (`[data-x]`). JS then converts the value to a number and checks the
    range. Ranges are never expanded into lists of values. Revisit only if this
    turns out to be slow.
- **Bounds come for free.** A coordinate that isn't on the board simply never
  matches, so `!find(...)` is naturally safe at the edges.
- **Children are not constrained.** A pattern with no children says nothing about the element's contents.
- **Nesting means descendant, not direct child.** `<a><b/></a>` matches
  `<a><c><b/></c></a>`, the same way CSS's descendant combinator works.
- **The root is the subject.** A match is the outermost element of the pattern.
  `find`, `findAll` and `click` all refer to that element. (Implemented by
  matching the root with CSS, then checking children against its descendants
  in JS. That's equivalent to `a:has(b)`, and variables can be read from any
  level.)
- **`findAll` returns distinct variable bindings**, not elements. Duplicates are
  removed.
- **Values are always quoted and escaped** when compiled to CSS (`[data-x="3"]`).
- **Patterns compose.** Small base patterns (`cell`, `init`, `open`, `mine`) are
  combined into bigger ones. `and(p, q)` means one element that matches both.
- **Parameterised patterns declare their variables and types:**
  `const cell = pattern({x: num, y: num}, ({x, y}) => <any data-x={x} data-y={y}/>)`.
  - The declared type converts values read from the page (`"3"` → `3`). A value
    that doesn't convert doesn't match.
  - TS gets the variables' types from the declaration.
  - **`pattern(...)` is a description, not a computation.** Every declared
    variable must appear directly as an attribute value, so that it can be
    filled from the page. The check runs once, when the pattern is defined.
  - **A computed pattern is a plain function.** `around` uses `x - 1`, so it
    is a plain function that returns a concrete pattern. `find`/`findAll`
    only accept patterns, so `findAll(around)` is a **compile-time error**.
  - **Types:** `pattern({x: num}, …)` infers `{x: number}`, Zod-style but
    much simpler. `Pattern<V>` carries its variables. A constant pattern is
    `Pattern<{}>`.
  - **`and` merges variables.** `and(Pattern<A>, Pattern<B>)` is
    `Pattern<A & B>`. If both use the same variable name, they must fill it
    with the **same value** (unification). If the types conflict (`x: number`
    vs `x: string`), the merged type is `never`, which is a compile error.
  - **Applied:** `cell({x: 1, y: 2})` is a concrete pattern.
  - **Unapplied:** `cell` on its own means all of its variables are free.
    The runner fills them in by matching against the DOM. `and(cell, init)`
    with `cell` unapplied is still a pattern with free variables.

## Queries (read-only, async, live DOM)

- Queries are `await`ed and go straight to the live page (no page copy).
  Each query is a round trip to the browser.
- Two queries can see different moments if the app changes in between. In
  practice that's fine because actions wait for the page to settle.
- **Matching runs in the browser.** Node sends the pattern as plain data
  (matchers are a fixed set, e.g. `within(2, 4)` → `{$within: [2, 4]}`). The
  matching code runs in the page as a Playwright custom selector engine, and
  handles CSS, numbers and nesting there. `click` finds and clicks the matched
  element in one step.
- Forgetting `await` is the spec author's mistake. The library doesn't guard
  against it.

- `find(p)`: does some element match `p`? `!find(p)`: no element matches.
  - `find` means "at least one". `!find` is the only way to say "all" or
    "none": "every X is Y" has to be written as "no X is not-Y". So
    `find(and(around(o), open))` doesn't mean "all neighbours are open". It is
    true as soon as `o` itself is open.
- `findAll(p)`: every binding of `p`'s free variables that matches, e.g.
  `findAll(and(cell, init))` gives `[{x, y}, ...]`.

## Actions (async)

- `await click(p)`: `p` must match exactly one element. Clicking it is the
  action. The runner waits for the DOM to settle before carrying on.
- **What "settled" means:** after the action, the runner waits until there have
  been no DOM mutations for 100ms (watched with a MutationObserver). If that
  hasn't happened after 5s, the run fails with a timeout.
- `await rightClick(p)`: the same as `click`, with the right mouse button. The
  browser fires `contextmenu` (not `click`), e.g. to flag a cell. Same
  exactly-one rule, same settle wait, same `{ wait }` option.
- **Overriding the wait:** `await click(p, { wait: 500 })` makes that one
  action wait for 500ms without mutations, e.g. for an animation. It's an
  escape hatch, not the norm.
- Why not Cypress/Playwright-style retrying assertions: an assertion like
  `!find(p)` passes immediately on the old page, before the app has updated.
  And assertions live inside loops and `if`s, so a single one can't be
  retried on its own.

## Behaviours

- `pre(pattern, body)` declares a behaviour. The pattern's variables are the
  behaviour's free variables:
  - **Not bound by the caller:** the runner picks one of the current matches
    (generative testing).
  - **Bound by the caller:** the pattern is checked again as an `assume`,
    with a fresh query. Nothing is cached.
- **A failed `assume` propagates upward.** If it fails in a child behaviour,
  the whole run is skipped, including every parent. It's never a failure.
- `assume(c)`: if false, this run is skipped (the input is discarded). It is not a failure.
- `assert(c)`: if false, the test fails.
- Behaviours call other behaviours and bind their variables. That's how
  higher-level behaviours are built from lower-level ones.
- Express recursion as an invariant over the DOM, not as a recursive call:
  "for every open cell X, if P then Q" chains outward by itself. It stops where
  P is false. There's no `seen` set and nothing that can fail to terminate.
- Prefer inline code with no helpers. Patterns are the only shared vocabulary.
- (`pre(...)` is a wrapper because TS doesn't allow decorators on plain functions.)

## Running

- A spec file exports its behaviours. Every exported behaviour runs against
  the app: `npx tsx src/cli.ts minesweeper.tsx minesweeper.html [--runs N]`
  (20 runs by default).
- The report gives each behaviour's passed, skipped and failed counts. Failures
  are grouped by assertion line and show:
  - the spec line that failed,
  - the variable values each behaviour was running with (`in expand with c = {...}`),
  - any JS errors the page threw.
  The exit code is 1 if anything failed.
- A behaviour where every run was skipped is reported as `?`, because nothing
  was actually checked.

## Open

- Inputs (`input({default})`): still part of the model, but unused in minesweeper right now.
- Other actions (`type`, ...).
