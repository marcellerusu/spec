# Debugger

Step through a walk in a browser you can see. It has two goals:

1. Find out exactly what's broken in the app when a regression happens.
2. Understand the behaviours deeply. The programmer _needs_ to understand the spec; it can't just be the LLM.

```
npx tsx src/cli.ts app.spec app.html [--seed N] [--steps N] --debug
```

## Implemented

`--debug` is documented in `SPEC.md` (Running, The debugger, and the Implementation table), `README.md`, and the spec
skill, which tells an agent not to run it itself: it waits for the window to be closed.

- **`--debug` opens walk `--seed`**, run as `rerun` runs it (`--walks 1`) and shrunk if it fails: the same steps the
  report prints. Without `--seed` it picks one and prints it. It ignores `--walks`. Closing the window ends it.
- **The app on the left, a panel on the right**: the seed, ← back / next →, and the steps as calls in the spec's
  syntax, with step 0 being page load. It opens at the last step, which is the failure if there is one.
- **The panel is 560px wide, and its edge can be dragged** to make it wider or narrower. The app keeps its size
  (1280×720, as in a run) and is drawn smaller to fit the room left, so it lays itself out as the runner tested it.
- **Choosing step k reopens the app fresh and replays steps 1..k.** Going back works the same way, so the app's
  own JS state can't leak between steps.
- **A failure is shown as the report shows it**: message, `at file:line`, the `in ... with {...}` lines, page errors.
- **A step that can't happen on replay is reported, not skipped** (`problem`). It shouldn't happen, because the
  seed controls the app's `Math.random`; if it does, the app has randomness the seed doesn't control.
- **Paused by default, detached on purpose** (prior art: Elm's debugger, which blocks every event on a past state
  behind a "Click to Resume" overlay):
  - While step k is shown, a clear overlay covers the app with "paused at step k · click to interact", and the
    user's input (mouse, keys, input, focus, ...) doesn't reach the app.
  - Clicking the app detaches it, so it can be used freely. The panel greys out and says "detached: the app may
    have changed since step k", with a button back to step k. Choosing any step replays it and pauses again.
  - The mouse wheel still scrolls the app while it's paused.
- **Exploring from a step** (the start of the behaviour explorer):
  - Hovering a step shows an **explore** button. It pauses the app at that step and opens an **exploration** from it,
    in a tab of its own beside the seed's. Hovering the tab says which step it starts from, and shows an × that
    closes it.
  - There is one exploration at a time. Exploring from another step asks first: "Close the exploration from step 3
    and explore from step 5?". Questions are in the panel, not a browser dialog, because Playwright dismisses those
    by itself.
  - The exploration's tab shows the seed's steps up to the one it starts from, then its own steps, marked with a blue
    edge, scrolling like a terminal, with the newest at the bottom. The seed's later steps aren't part of it. Any of
    its steps can still be chosen. Explore buttons are only on the seed's tab: an exploration doesn't branch off
    another.
  - Switching tabs replays the other one at the step shown, if it has it, and otherwise at its last step.
  - Under the steps, anchored at the bottom: **"can run after step k"**, the behaviours that can run after the step
    shown, one row each, written with their parameters (`toggle_item(desc, checked)`), in the order the spec declares
    them. A page holds as many rows as fit in half the panel, with pages to move between. Those that can't run are
    folded under **"can't run (n)"**.
  - **Can run** means: some choice of the values that come from a list (the page's, an enum's cases, a range's
    numbers, `true` or `false`) passes the behaviour's `where`. A part of `where` that reads a `string` or `nat` input
    is left out, because that value will be typed, and nothing is typed yet. As in a walk, a body that starts by
    calling another behaviour needs that one's `where` to hold too, except when the behaviour has a `string` or `nat`
    input: building the body needs its value. A `where` that fails the run (a computed `nat` was negative) doesn't pass.
- **The form.** Choosing a behaviour in the list opens a form for its values, under the list; choosing it again closes
  it. Each value starts as `_`.
  - A value from the page has a dropdown of the values it can have, each saying how many elements give it. Its
    elements are folded under it, even when there's only one: "▸ 16" opens them, 5 at a time, with "…" for 5 more.
    One value is open at a time.
  - An element is shown as its start tag with all its attributes, cut short with `…` to the width there is.
    Hovering a value or an element tints its row and outlines its elements over the app.
  - Choosing a value narrows the other values to those that go with it. Once the values from the page all come from
    one element, they fill in. Choosing an element fills in every value from the page it gives.
  - An enum, a range or a `bool` has a dropdown of its values, as the spec writes them (`Mode.fast`, `3`, `true`).
  - Every dropdown starts with `_`, which sets the value back to `_`.
  - A dropdown only offers values with which the `where` can hold, given the other values chosen and what's typed.
  - A `string` or `nat` is a text field: empty is `_`, and hovering it says the runner will make one up. What's typed
    is trimmed at both ends. A `nat` that isn't a whole number is shown in red, with why.
  - Once something is typed, a value chosen before that it rules out turns red: one with which, given what's typed,
    the `where` can't hold whatever the other values are. A red value doesn't narrow the others.
  - Under the values: the step as it would be written (`cell(x: 0, y: _)`), and whether it can run with them, or why
    not: a red value, a `nat` that isn't one, or a `where` that doesn't hold with these values together.
- **Running the step.** **run** adds the step after the one shown, and the form closes. A value left `_` is picked
  now, at random and fresh each time: a value from a list among those that go with the others, and a `string` or
  `nat` made up as a walk makes one up (if the `where` rules it out, it tries again, up to 20 times). The step keeps
  the values, so it replays exactly. Run can't be pressed while the app is detached, since it may not be as the step
  left it.
  - In the middle of the exploration (or on the seed's steps before its start), it asks first: "Throw away the rest
    of this exploration to add a step here?".
  - A step that fails shows its failure, as the seed's do, and is red in the list. The exploration goes on after it:
    a replay doesn't stop at a failure, so a broken invariant can keep failing the steps after it.

### How

| File | What |
|---|---|
| `src/run.ts` | `debugWalk(src, file, html, seed, steps)`: the walk's steps as `calls`, and `at(k)`, a fresh app after k steps, left open. `runSpec` and it share `prepare`, `fresh` and `walkOnce`. |
| `src/app.ts` | `open(html, random, pausable)`: if `pausable`, capture listeners for user input go on the iframe's `window` before the app's scripts run, so they come before any listener of the app's. While `app.paused` is true they stop **trusted** events. The runner's own events come from a script, so they're never blocked. Normal runs don't add them. |
| `src/debug.ts` | The panel, the overlay, pausing and detaching. Plain DOM. |
| `src/browser.ts` | `openDebugger`: a visible browser, 1720×840. It waits for the window to close. `load` is exported for tests. |
| `src/cli.ts` | The `--debug` flag. |
| `src/lang/compile.ts` | A behaviour's `guard(values, unknown)` leaves out the parts of `where` that read a parameter in `unknown`. It has `params`, its parameters' names, and `describe(param, v)`, a value as the spec writes it. |
| `src/run.ts` | `Run.canRun(b)`: whether `b` can run now, as above. `Run.choices(b, typed)`: every choice of the values from a list that `b` can run with, given what's typed, each with the elements that give its page values. `Run.make(b, chosen, typed)`: a step with the values left `_` picked or made up. `paramsOf(b)`: where each parameter's value comes from. `debugWalk(...).at(k, plan)` replays the first `k` steps of a plan (the seed's, or an exploration's), going on after a failure; its stop has `failed`, the steps that failed, and `behaviours()`: every behaviour, whether it can run there, its `choices` and `make`. |

Tests: `test/run.test.ts` checks that the debugger loads exactly the steps the report prints, and that only the last
one fails. `test/debug.test.ts` drives the panel with Playwright's keyboard and mouse, which send trusted events
like a real user's: typing while paused does nothing, even to a listener the app adds on `window` first, and it
covers detaching, going back to the step, and choosing another step. It also opens an exploration from a step,
checks its list and the folded "can't run", asks before exploring from another step, and closes it. `test/run.test.ts`
checks which behaviours can run on a page, with a `where` part that reads a string left out, and bools and ranges tried.
`test/explore.test.ts` drives the form: grouped values and their elements, outlining them in the app, narrowing and
filling in, choosing an element, a typed value turning another red, a `nat` that isn't one, enum and `bool`
dropdowns, elements folded 5 at a time, a long dropdown keeping its scroll when it's drawn again, running steps (with
`_` picked), a failing step and the steps after it, and adding in the middle. `test/run.test.ts`
checks that a replay goes on after a failure, and that `make` keeps typed values.

Normal runs are unchanged: with the same seeds, every example prints the same report as before.

## Decided

- The debugger loads the **shrunk** walk, because that's what the CLI prints and what the user expects.
- The controls are **in the browser**, beside the app, in the same page as the runner.
- It steps **one behaviour at a time** for now.
- Start minimal and grow it one step at a time.

### The behaviour explorer

Decided, and not built yet unless it's under Implemented:

- **Explorations.** The seed's walk never changes. An exploration starts after one of its steps, k: the seed's steps up
  to k, then the steps run in it. One exploration at a time (see Implemented). A failed step can be explored from:
  that's probably the most useful case. A failure doesn't stop an exploration: its steps can keep failing, which may
  be what reproduces a case.
- **No editing a step.** To change step k, explore from step k−1. Double-clicking to edit was built and taken out: a
  single click had to wait to tell it from a double click, which made the debugger feel slow.
- **Adding a step** in the middle of an exploration asks first: "Throw away the rest of this exploration to add a step
  here?". Yes drops the steps after it; cancel changes nothing.
- **A step that's run is an ordinary step.** Its values are stored, and it replays like any other.
- **The form.** Choosing a behaviour in the list opens a form for its values under the list, anchored at the bottom.
  The list stays, with pages for the room left.
- **The values**, one control each:
  - From the page: a dropdown of the values, each with the elements that give it under it (grouped). Choosing a value
    narrows the other parameters to the elements that have it; once one element is left, they fill in. Choosing an
    element fills in every value it gives. Hovering a value or an element shows the element(s) in the app.
  - An element is shown as its real tag with all its attributes, cut short with `…` when there are many, and whole on
    hover.
  - An enum, a range: a dropdown of its values. A `bool`: a dropdown with `true` and `false`.
  - A `string` or `nat`: `_` until clicked, then typed. Hovering `_` says the runner will make one up. A string is
    trimmed at both ends, nothing else. A `nat` has to be a whole number.
  - A value left `_` is filled in by the runner when the step runs, and stored with it.
- **Values that can't be used.** The dropdowns only offer values with which `where` can hold. A part of `where` that
  reads a typed value is left out until it's typed. Then the other values it rules out turn red: never the one just
  typed. A behaviour whose `where` fails with the typed value can't run. A step with a red value can't be run.
- **The panel can be resized**, with a handle on its edge. The app keeps its size (1280×720, as in a run) and is
  scaled down to fit, so it lays itself out exactly as the runner tested it.

## Open questions

- **Random steps after a chosen one.** Do they keep using the walk's seed, and from where? Can a session that mixes
  chosen and random steps be saved and opened again, as a repro? For now an exploration lasts until it's closed, or
  the window is.
- **Hovering a condition** to highlight the elements that apply. To be designed by trying it, since the devil is in
  the details:
  - Conditions don't know where they are in the spec yet: the lexer has columns, but the parser keeps only lines,
    and a `Cond` has no position at all.
  - When is it evaluated? A `where` holds before the step's action and an `assert` after it, but the app shown is
    the state after the step.
  - What does `none(...)` show, or a `some(...)` that matches nothing? Near misses?
  - `for d in all(p) where ...`, `len(...) == n`, patterns inside `within`.
- **Invariants per step.** Show which held after each step, not only the failure?
- **Randomness the seed doesn't control** (`Date.now`, `crypto.getRandomValues`, timers) can make a replay
  differ. Today it shows up as a `problem` only if a step can't happen.
- **App timers keep running while it's paused**, as in Elm. Leave it?
- **Scrolling while paused** runs the app's scroll handlers, if it has any. Leave it?

## To do

Roughly in order, one small step at a time:

1. The form scrolls as it grows, because the list and the form share half the panel. Look at it again now that
   elements are folded: options were a dropdown that floats over the steps, the list folding into the chosen
   behaviour, or the area growing.
2. Show the spec's source in the panel, with the current behaviour highlighted. Needs positions kept from the parser
   to the compiled conditions.
3. Hover a condition to highlight the elements it matches.

Stepping forward at random from the last step, as the CLI's walk would, was dropped: the debugger shows the shrunk
walk, so its random numbers no longer line up with the walk's, and after a failure there's nothing to step from.
