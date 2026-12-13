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
  matches, so `none(...)` is naturally safe at the edges.
- **Children are not constrained.** A pattern with no children says nothing about the element's contents.
- **Nesting means descendant, not direct child.** `<a><b/></a>` matches
  `<a><c><b/></c></a>`, the same way CSS's descendant combinator works.
- **The root is the subject.** A match is the outermost element of the pattern.
  `some`, `none`, `forAll` and `click` all refer to that element. (Implemented by
  matching the root with CSS, then checking children against its descendants
  in JS. That's equivalent to `a:has(b)`, and variables can be read from any
  level.)
- **`forAll` iterates distinct variable bindings**, not elements. Duplicates are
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
    is a plain function that returns a concrete pattern. `some`/`none`/`forAll`
    only accept patterns, so `some(around)` is a **compile-time error**.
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

## Behaviours are data

- A behaviour's body doesn't run anything. It's a plain (synchronous) function
  that **returns a list of commands**. An interpreter runs them later.
- Because the body is data, the interpreter can look at it before running it.
  That's how `assume` works (see below).
- Every command records the spec line that built it, for error messages.
- No `await` anywhere in a spec, so there's no forgotten-`await` mistake.
- JS `for` and `if` can't be used to decide things about the page: the page
  hasn't been read yet when the body is built. Use `forAll` and `when` instead.
  (Proxies can't capture `if` or `x - 1`, so this can't be hidden.) Plain JS is
  still fine for anything that doesn't depend on the page, e.g. `around(c)`.

## Conditions

- `some(p)`: some element matches `p`. `none(p)`: no element matches `p`.
- They're data too, evaluated against the live page when the interpreter
  reaches them.
- `some` means "at least one". `none` is the only way to say "all": "every X
  is Y" has to be written as "no X is not-Y". So `some(and(around(o), open))`
  doesn't mean "all neighbours are open". It is true as soon as `o` itself is
  open.
- **Matching runs in the browser.** Node sends the pattern as plain data
  (matchers are a fixed set, e.g. `within(2, 4)` → `{$within: [2, 4]}`). The
  matching code runs in the page as a Playwright custom selector engine, and
  handles CSS, numbers and nesting there. Many conditions can be checked in one
  round trip (the runner does this to check `assume`s for every candidate).

## Commands

- `assume(cond)`, `assert(cond)`: see Behaviours.
- `click(p)`: `p` must match exactly one element. Clicking it is the action.
  The interpreter waits for the DOM to settle before carrying on. A `p` with
  free variables is an error when the command is built.
- **What "settled" means:** a fixed quiet window is only a guess (too short
  misses a delayed update, too long wastes time on every action), so the
  interpreter watches the work the action starts instead. Just before the
  action it starts tracking timeouts (up to 1s), `fetch`es and XHRs. Once none
  of those are pending, it waits for two frames (33ms) without DOM mutations
  (watched with a MutationObserver). So a synchronous update settles in ~33ms,
  and a timer or request is waited for however long it takes. If that hasn't
  happened after 5s, the run fails with a timeout that says why (still
  changing, or still waiting on timers/requests).
  - Not tracked: timeouts longer than 1s (e.g. a toast that hides after 5s isn't
    part of the reaction), `setInterval`, `requestAnimationFrame` loops, CSS
    transitions, WebSockets. Something that keeps rescheduling a short timeout
    (polling) never settles.
  - Tracking patches `setTimeout`, `fetch` and `XMLHttpRequest` in the page.
- `rightClick(p)`: the same as `click`, with the right mouse button. The
  browser fires `contextmenu` (not `click`), e.g. to flag a cell. Same
  exactly-one rule, same settle wait, same `{ wait }` option.
- **Overriding the wait:** `click(p, { wait: 500 })` makes that one action
  wait for 500ms without mutations (instead of 33ms), e.g. for an animation. It's an escape
  hatch, not the norm.
- `forAll(p, (v) => commands)`: for every binding of `p`'s free variables on
  the page, run the commands. The bindings are read when `forAll` is reached
  (after any earlier actions), and duplicates are removed.
- `when(cond, ...commands)`: run the commands only if `cond` holds when it's
  reached.
- Why not Cypress/Playwright-style retrying assertions: an assertion like
  `none(p)` passes immediately on the old page, before the app has updated.
  And assertions live inside `forAll` and `when`, so a single one can't be
  retried on its own.

## Behaviours

- `pre(pattern, (c) => commands)` declares a behaviour. The pattern says where
  the behaviour's free variables come from: the runner lists every match.
- **`assume`s are only allowed at the start**, before any other command
  (including inside `when`/`forAll`). Anywhere else is a spec error, reported as
  a failure at that line.
- **Leading `assume`s are part of the guard.** Before running anything, the
  interpreter builds the body for every match of the pattern and checks its
  leading `assume`s against the page, all in one round trip. It then picks one
  of the matches where they all hold. A behaviour is skipped only when no match
  passes, and the skip says which `assume` failed most often.
- `assert(cond)`: if false, the test fails.
- **Calling a behaviour builds a command.** `child(c)` runs `child` with `c`
  bound; `child()` lets the interpreter pick, as the runner does.
  - **Bound by the caller:** the child's pattern is checked again, along with
    its leading `assume`s. If that doesn't hold:
    - **before any action in the run**, the whole run is skipped, including every
      parent: the values were just a bad pick.
    - **after an action**, the run fails at the call. The spec led the page to a
      state where the child should apply, so skipping would hide a bug.
  - If a behaviour *starts* by calling a child with bound values, the child's
    guard is part of the parent's guard, so the parent only picks values the
    child accepts.
- Express recursion as an invariant over the DOM, not as a recursive call:
  "for every open cell X, if P then Q" chains outward by itself. It stops where
  P is false. There's no `seen` set and nothing that can fail to terminate.
- Prefer inline code with no helpers. Patterns are the only shared vocabulary.
- (`pre(...)` is a wrapper because TS doesn't allow decorators on plain functions.)

## Invariants

- An `invariant` (spec language only) is checked on page load and after every
  action, once the page has settled, whichever behaviour is running. It's checked
  for every match of its `where`.
- Use one for what has to hold in every state (e.g. cells are unique). It's
  stricter than an `assert` in a behaviour: it removes freedom from the app in
  every state a run can reach.
- All invariants are checked together, in two round trips (read the matches,
  then check their conditions).
- **A failure belongs to the invariant, not the behaviour that was running.** The
  run stops there and is counted as `stopped`, neither passed nor failed. The
  report says which action broke it, or that it was already broken on page load.
- The report counts checks, not runs. An invariant that never had a match to
  check is reported as `?`.

## Running

- A spec file exports its behaviours. Every exported behaviour runs against
  the app: `npx tsx src/cli.ts minesweeper.tsx minesweeper.html [--runs N]`
  (20 runs by default).
- Runs are independent, so they run in parallel on separate pages
  (`--concurrency N`, default: up to 8).
- Commands that only read the page (`assert`, a `when` containing only reads,
  a `forAll` whose bodies only read) have all their conditions checked in one
  round trip, then replayed in order, so the reported failure is the same.
- The report gives each behaviour's passed, skipped and failed counts. Failures
  are grouped by assertion line and show:
  - the spec line that failed,
  - the variable values each behaviour (and each `forAll`) was running with
    (`in expand with {...}`),
  - any JS errors the page threw.
  The exit code is 1 if anything failed.
- Skipped runs are grouped by reason (e.g. `nothing on the page matches ...`).
- **Calls between behaviours are reported too**, under the one that was called:
  `called by play_game: 20 passed, 0 failed`. It counts calls, not runs.
- A behaviour where every run was skipped, and which no other behaviour
  called, is reported as `?`, because nothing was actually checked.

## Open

- Inputs (`input({default})`): still part of the model, but unused in minesweeper right now.
- Other actions (`type`, ...).
