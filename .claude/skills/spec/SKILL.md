---
name: spec
description: Write and run `.spec` files, the language in this repo for describing a web app's behaviour and checking it against the real DOM. Use when writing, editing, reviewing or simplifying a `.spec` file, building an HTML app from one, or fixing an app that fails one.
---

A `.spec` file describes what a web app does. The runner checks it against the rendered page, in a real browser. `SPEC.md` defines the language: read the section you need before using something the example below doesn't show.

## Write a spec

1. List the app's states and what the user can do.
2. Write a `pattern` for each kind of element. All state has to be in the DOM, as attributes or text. Prefer roles and ARIA (`aria-checked`) over `data-*`.
3. Write an `invariant` for each rule the page keeps in every state. Make these strong: they carry most of the spec.
4. Write a `behaviour` for each thing the user can do: a `where` for when it can happen, the actions, then `assert` what changed. Not scenarios: the runner's walks put behaviours together and reach every state. A behaviour has to hold in any state where its `where` does, not only on a fresh page.
5. Run it. If there's no app yet, build one.

Only specify what matters: the app is free to choose the rest. There are no comments.

## Elegance first

Write the simplest spec that's true, then tighten it through better invariants and behaviours. Never make a behaviour defensive.

- **Rules go in invariants.** If something holds in every state, write it once as an `invariant`, not as a guard in a `where` or an `assert` repeated in each behaviour. For example, titles are unique: one `invariant card_titles_are_unique`, and no `len(card(title, ...)) == 1` in `move`.
- **A behaviour says one thing**: what the user does and what changes because of it. `move` drags a card and asserts it's in the new column. It doesn't recheck counts, other cards or other filters.
- **A `where` is when the user can do it, not how to avoid trouble.** Don't add a `where` so the walk never reaches a state that would break an invariant, such as `where none(card(title, ...))` on `create`. If a walk breaks an invariant, the invariant caught a real problem.
- **An action already checks its target.** `click`, `hover`, `type` and `drag` fail unless exactly one element matches, so `click option(assignee)` already says the option is there. Don't assert it first. Never stand in for it with a count like `len(option()) == len(filter())`, which passes with the wrong names anyway.
- **One behaviour per finished action.** Opening the form, filling it in and submitting it is one behaviour, `create`, that asserts what the submit changed. Not `open_form` and `pick_assignee` as separate steps.
- **One behaviour for both directions.** When an action flips something, read it from the page and assert it's gone: `toggle_item` with `assert none(item(desc, checked))`, not `check_item` and `uncheck_item`.
- **No scenarios.** A behaviour that only calls other behaviours (`flag_then_unflag`), or plays out a fixed sequence (`play_game`, `move_one_of_two`), checks nothing new: the walks already combine behaviours, in more orders. It also slows the run down.
- **Keep an interaction in one `within`.** If you close a `within` to do something and then open it again, the thing in between probably doesn't belong in the behaviour.
- **Constrain later.** When a run shows a real gap, fix it by strengthening an invariant or sharpening a behaviour, not by adding guards.

## Review a spec

Once it passes, go through every `assert` and `where` in each behaviour and ask: if I delete this, does the spec stop checking something an invariant or the next action doesn't already check? If not, delete it and rerun. Most specs get shorter and stronger this way.

- A behaviour that runs much less often than the others (`×3` next to `×30`) usually has a `where` that's too narrow.
- A behaviour that takes much longer than the others is usually a scenario.
- A rule you find yourself asserting in two behaviours is an invariant you haven't written yet.

## Build or fix an app

1. Read the whole spec. Its patterns are the contract: tags, attributes, values and nesting.
2. Write one self-contained HTML file. **Update the DOM before each event handler returns**: the runner never waits, so timers, promises and most frameworks are too late. Insert user text with `textContent`, so it's never read as HTML. For `drag`, use HTML drag and drop (`draggable`, `dragover`, `drop`), not mouse or pointer events. For `hover`, follow the mouse with events (`mouseover`, `mouseleave`): the runner can't set `:hover`, so don't look for it in a script or use it to show something the spec clicks.
3. Run, fix, and repeat until the exit code is 0. Fix broken invariants first: they fail every behaviour they affect.

**Never change the spec to make an app pass.** If the spec looks wrong, stop and ask.

## Run

From the repo root:

```
npx tsx src/cli.ts app.spec app.html --walks 5
```

Each walk starts from a fresh page and runs up to 20 behaviours (`--steps N`), one after another, each picked at random from those whose `where` holds. Use `--walks 5` while iterating, and leave it out (20 walks) for the final check. Everything is random, so a few passing walks can miss a bug.

- Exit code 0: everything passed. 2: wrong usage or a compile error (`file:line`). 1: something failed or was never checked, or the runner crashed (e.g. no such app file).
- Each invariant and behaviour gets one line: `✓` passed, `✗` failed, `?` never checked, and how often it ran (`×89`).
- `failed` shows each different failure once: the spec line, and the values each behaviour had. Under it are the steps that led there, shrunk to the fewest, as calls, the last one failing. Then a `rerun:` command with the walk's seed: run it after each fix, since it repeats that walk exactly, the app's `Math.random` included.
- `never checked` lists what no walk checked: a behaviour (or one enum case of it) whose `where` never held, or an invariant whose `where` never matched. It counts as a failure.
- `in some_invariant, after click`: an invariant broke, and that's the action that did it.
- The last line counts walks and steps, and has the seed.
- `--debug` opens a walk (`--seed N`) in a browser window, to step through it and explore other steps from any of them (`DEBUGGER.md`). It's for a person: it waits until the window is closed, so don't run it yourself. Suggest it, with the `rerun:` seed, when the user wants to see or understand a failure.

## Example

```
enum Filter { all, done, todo }

pattern filter(kind: Filter, active: bool) is
  <any role="radio" data-kind={kind} aria-checked={active} />

pattern item(desc: string, checked: bool) is
  <any role="listitem">
    <any>{desc}</any>
    <any role="checkbox" aria-checked={checked} />
  </any>

invariant desc_is_unique(desc: string)
  where some(item(desc))
{
  assert len(item(desc)) == 1
}

invariant exactly_one_filter_active() {
  assert len(filter(active: true)) == 1
}

behaviour apply_filter(kind: Filter) {
  click filter(kind)
  assert some(filter(kind, active: true))
}

behaviour add_item(text: string) {
  type text <any role="textbox" />
  keypress .enter
  assert some(item(desc: text, checked: false))
}

behaviour toggle_item(desc: string, checked: bool)
  where some(item(desc, checked))
{
  click item(desc)
  assert none(item(desc, checked))
}
```

- Arguments have no positions: each is labelled (`checked: true`), or is a variable with the parameter's name (`desc`). Leave a parameter out for any value: `item(desc)`, `item()`. A pattern's argument can be several values: `cell(state: .init | .flagged)` is either.
- A parameter that a `some(...)` in the `where` reads comes from the page. Any other is an input: every case of an enum, every value of a range type (`digit: 1..=9`), a random value for other types. Use a range for a value from a small fixed set that isn't on the page, like the digit missing from a row, instead of a pattern that only exists to list it.
- `{desc}` is the whole text of its element, so that text needs an element of its own. In a text field, it's what's in it now, which can be `""`.
- `click`, `hover` and `type` need exactly one match. So do both sides of `drag p to q`.
- A pattern matches its outermost element, so `click <dialog><button /></dialog>` clicks the dialog. To act on something inside, use `within <dialog /> { click <button /> }`. The outer pattern has to keep matching until the block ends.
- To say what an action changed, keep the elements first with `before := all(p)`, act, then go through `for d in before`: its values are what they were, its `where` and block see the page now.
- For "all", use `none` of the opposite, or `for ... in all(...)`. To say something about each match through its own values, use `none(for d in all(p) where ...)`.
- `p | q` is every element matching either, each counted once: a cell's peers are `filled(row, ...) | filled(col, ...) | filled(band, stack, ...)`. Only what every alternative reads can be read back.
- `p for d in all(q) where cond` is the elements matching `p` for each element of `q` read through `d`: e.g. the mines around each open cell. It only goes in `some`, `none`, `len` and `all(...)`, and the `for` takes only the pattern right before it.
- A pattern can call itself as the whole result of a comprehension, with names its `for` reads as arguments: `pattern cascade(x, y) is cell(x, y) | cascade(x: x1, y: y1) for cell(x: x1, y: y1) in all(around(x, y, state: .init)) where none(around(x, y, mine: true))`. Each call is gone into once, so it's a flood fill.
- To count or check values the page doesn't list, go through a range: `len(for d in 1..=9 where none(peer(..., value: d))) == 1`, instead of a pattern that only exists to list them.
- `toggle_item` reads `checked` from the page, and `assert none(item(desc, checked))` says it flipped, whichever way it was.

## Mistakes the compiler doesn't catch

- **A typo in a pattern inside `none(...)`** always passes. Declare a pattern and also use it in a `some(...)`.
- **A missing `where some(...)`** turns a parameter into a random input, so `click` finds 0 elements.
- **A behaviour without an `assert`** passes.
- **A behaviour that acts and then calls itself** never finishes. Use a `for` over the page.
- **A pattern nothing uses** isn't checked.
- **Values don't update after an action.** `checked` is still what was read: match the page again.
- **A behaviour that assumes a fresh page** fails in a walk, e.g. `assert len(item()) == 2` after adding two, or a fixed `"milk"` that an earlier step already added. Put what it needs in its `where`.
