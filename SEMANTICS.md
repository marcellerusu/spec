# Semantics: decisions so far

This is a language for writing **specs** for web apps, and a runner that checks
them. A spec is a behaviour that runs as an
automated UI test against the real rendered DOM. It never runs against the
implementation's internal state.

## Purpose

The spec is the source of truth. The loop:

1. An LLM reads the spec and generates an HTML app.
2. The spec runs against that generated app.
3. The result says whether the app does what the spec says.

**Unspecified behaviour is the spec author's responsibility.** Whatever the spec
doesn't constrain, the generated app is free to choose. Example: `expand` only
asserts "not `init`", so a flagged cell may stop the cascade or may not.

## Where tests run

- Every test runs against the one LLM-generated HTML app, starting from
  whatever page it renders when it loads.
- **Each run reloads the page.** Runs are independent. To reach later
  states, a behaviour calls others and uses `pick`, as `play_game` does.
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

A pattern is a JSX-like description of what part of the DOM looks like. The
syntax is in `SYNTAX.md`.

- **`<any>`** matches an element with any tag.
- **Attributes match partially.** The listed attributes must be present and equal. Any others are ignored.
- **How a value compares depends on its type in the pattern.**
  - **Strings** compare as strings, done in CSS: `data-state="open"` →
    `[data-state="open"]`.
  - **Numbers** compare numerically, done in JS: `data-x={3}` matches
    `data-x="3"` and `data-x="3.0"`. CSS only checks that the attribute is
    present.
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
  `some`, `none`, `len`, `all` and `click` all refer to that element. (Implemented by
  matching the root with CSS, then checking children against its descendants
  in JS. That's equivalent to `a:has(b)`, and variables can be read from any
  level.)
- **`for` iterates distinct variable bindings**, not elements. Duplicates are
  removed.
- **Strings are always quoted and escaped** when compiled to CSS
  (`[data-state="open"]`).
- **Patterns compose.** Small base patterns are combined into bigger ones. `p & q`
  means one element that matches both.
- **Parameters can be read back from the page**, by matching the pattern against
  the DOM. That's where a behaviour's values come from, and the names in a `for`
  or `pick`.
  - The declared type converts values read from the page (`"3"` → `3`). A value
    that doesn't convert doesn't match.
  - A parameter can only be read back if it goes straight to an attribute.
    `around` uses `x - 1`, so it can't be used to read values.
  - A parameter used in several places must have the **same value** in all of
    them (unification).

## Behaviours are data

- A behaviour's body doesn't run anything. It's compiled to a **list of
  commands**, and an interpreter runs them later.
- Because the body is data, the interpreter can look at it before running it.
  That's how a call at the start of a behaviour adds to its `where` (see below).
- Every command records the spec line it came from, for error messages.

## Conditions

- `some(p)`: some element matches `p`. `none(p)`: no element matches `p`.
- `len(p) == len(q)`, `len(p) == 3`: compares how many elements match. Each
  element counts once, however many ways it matches.
- They're data too, evaluated against the live page when the interpreter
  reaches them.
- `some` means "at least one". To say "all", use `none`: "every X is Y" is
  written as "no X is not-Y". So
  `some(around(x, y, state: .open, _))` doesn't mean "all neighbours are open".
  It is true as soon as the cell at `x, y` itself is open.
- **Matching runs in the browser.** Node sends the pattern as plain data
  (matchers are a fixed set, e.g. `within(2, 4)` → `{$within: [2, 4]}`). The
  matching code runs in the page, and handles CSS, numbers and nesting there.
  - Conditions and values read from the page go through `page.evaluate`, so many
    can be checked in one round trip (the runner does this to check `where` for
    every candidate).
  - `click` and `right click` use the same code as a Playwright custom selector
    engine, so they're real clicks.

## Commands

- `assert cond`: if false, the test fails.
- `click p`: `p` must match exactly one element. Clicking it is the action.
  The interpreter waits for the DOM to settle before carrying on.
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
- `right click p`: the same as `click`, with the right mouse button. The
  browser fires `contextmenu` (not `click`), e.g. to flag a cell. Same
  exactly-one rule, same settle wait.
- `for d in all(p) where cond { ... }`: for every distinct set of values `d` reads
  from the elements matching `p`, run the block if `cond` holds. The page is read
  when the `for` is reached (after any earlier actions).
- `pick d in all(p) where cond`: reads the page the same way, but takes one set of
  values at random from those for which `cond` holds, and uses it for the rest of
  the block. It's for values that depend on what earlier actions did. If nothing
  passes, the run is skipped, even after an action.
- Why not Cypress/Playwright-style retrying assertions: an assertion like
  `none(p)` passes immediately on the old page, before the app has updated.
  And assertions live inside `for` blocks, so a single one can't be retried on
  its own.

## Behaviours

- **A behaviour's `where` is its guard.** A `some(...)` in it says where the
  behaviour's values come from: the runner lists every match.
- Before running anything, the interpreter checks the rest of the `where` for
  every match, all in one round trip. It then picks one of the matches that pass.
  A behaviour is skipped only when no match passes, and the skip says which
  `where` clause failed most often.
- **Calling a behaviour** (`child(x, y)`) runs it with the caller's values.
  - The child's `where` is checked against them. If it doesn't hold:
    - **before any action in the run**, the whole run is skipped, including every
      parent: the values were just a bad pick.
    - **after an action**, the run fails at the call. The spec led the page to a
      state where the child should apply, so skipping would hide a bug.
  - If a behaviour *starts* by calling a child, the child's `where` is
    part of the parent's, so the parent only picks values the
    child accepts.
- Don't write a cascade as a recursive call. Use a `for` over the page: "for
  every open cell X, if P then Q" covers the whole chain, because each opened
  cell is checked too. It stops where P is false.

## Invariants

- An `invariant` is checked on page load and after every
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

- Every behaviour in the spec file runs against the app:
  `npx tsx src/cli.ts app.spec app.html [--runs N]` (20 runs by default).
- Runs are independent, so they run in parallel on separate pages
  (`--concurrency N`, default: up to 8).
- Commands that only read the page (`assert`, a `for` whose block only
  asserts) have all their conditions checked in one
  round trip, then replayed in order, so the reported failure is the same.
- The report gives each behaviour's passed, skipped and failed counts. Failures
  are grouped by assertion line and show:
  - the spec line that failed,
  - the variable values each behaviour (and each `for`) was running with
    (`in expand with {...}`),
  - any JS errors the page threw.
  The exit code is 1 if anything failed.
- Skipped runs are grouped by reason (e.g. `nothing on the page matches ...`).
- **Calls between behaviours are reported too**, under the one that was called:
  `called by play_game: 20 passed, 0 failed`. It counts calls, not runs.
- A behaviour where every run was skipped, and which no other behaviour
  called, is reported as `?`, because nothing was actually checked.

## Open

- Other actions (`type`, ...), and the inputs they would need.
