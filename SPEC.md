# The spec language

This document defines a language for writing **specs** for web apps, and the
runner that checks them. A spec (a `.spec` file) describes behaviours. Each one
runs as an automated UI test against the real rendered DOM, never against the
implementation's internal state.

## Purpose

The spec is the source of truth. The loop:

1. An LLM reads the spec and generates an HTML app.
2. The spec runs against that generated app.
3. The result says whether the app does what the spec says.
4. The LLM uses the report of what failed to fix the app, and the loop repeats
   until every behaviour passes.

## Principles

- **State lives in the DOM.** Every web app being specified must expose its state
  in the DOM (e.g. `data-state`, `data-is-mine`). This is a deliberate
  limitation: it is what makes behaviours checkable from the outside, whatever
  the implementation. The DOM defines the domain too. For example, the board is
  whatever cells exist, so specs contain no bounds checks.
- **Unspecified behaviour is the spec author's responsibility.** Whatever the spec
  doesn't constrain, the generated app is free to choose. Example: `expand` below
  only asserts "not `init`", so a flagged cell may stop the cascade or may not.
- **No ambiguity.** When there's a choice between short and explicit, the syntax
  is explicit. Every argument is written out, and every new name is made in a
  place you can see.
- **Behaviours are data.** A behaviour's body doesn't run anything. It's compiled
  to a list of commands, and an interpreter runs them later. That lets the
  interpreter look at a body before running it, which is how a call at the start
  of a behaviour adds to its `where` (see [Calling a behaviour](#calling-a-behaviour)).
- **No comments.** Nothing in a spec is only for the reader. Behaviour explained
  in a comment is never checked, so whatever matters has to be specified. `//` and
  `/*` are errors (in the text of a literal, they're just text).

## Example

A longer one is in `examples/minesweeper.spec`.

```
enum State { init, open, flagged }

pattern cell(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={x} data-y={y} data-state={state} data-is-mine={mine} />

pattern around(x: nat, y: nat, state: State, mine: bool) is
  cell(_, _, state, mine)
    & <any data-x={(x - 1)..=(x + 1)} data-y={(y - 1)..=(y + 1)} />

behaviour expand(x: nat, y: nat)
  where some(cell(x, y, state: .init, _))
    and none(around(x, y, _, mine: true))
{
  click cell(x, y, _, _)
  assert some(cell(x, y, state: .open, _))

  for cell(x: x1, y: y1, _, _) in all(cell(_, _, state: .open, _))
    where none(around(x: x1, y: y1, _, mine: true))
  {
    assert none(around(x: x1, y: y1, state: .init, _))
  }
}

behaviour flag(x: nat, y: nat)
  where some(cell(x, y, state: .init, _))
{
  right click cell(x, y, _, _)
  assert some(cell(x, y, state: .flagged, _))
}

behaviour unflag(x: nat, y: nat)
  where some(cell(x, y, state: .init, _))
{
  flag(x, y)
  right click cell(x, y, _, _)
  assert some(cell(x, y, state: .init, _))
}

behaviour flag_around(x: nat, y: nat)
  where some(cell(x, y, _, _))
{
  for cell(x: x1, y: y1, _, _) in all(around(x, y, state: .init, _)) {
    flag(x: x1, y: y1)
  }
}
```

## Types

Values read from the page (attributes, or an element's [text](#variables-as-text)) are converted to the declared type (`"3"` → `3`). A
value that doesn't convert doesn't match.

- `nat`: a non-negative integer. `"-1"`, `"1.5"` and `"abc"` all fail to convert.
  Intentional, not `num`.
  - A number computed in the spec is checked **when the spec runs**:
    `cell(x: x - 1, y, _, _)` is fine until `x` is 0, and then the run fails
    with a type error. In a `where`, that happens if any candidate gets there.
  - Only arguments are checked. `x - 1` in an attribute (as in `around`) can
    be negative, and just doesn't match.
- `bool`: the page value must be exactly `"true"` or `"false"`. A missing or
  empty attribute is invalid and never matches.
- `string`: the attribute's value exactly as it is, with case and spaces kept. Any
  value converts, also an empty one. A missing attribute never matches.
  - Read from text, spaces around it are dropped and several in a row count as one.
  - It can be [typed](#type).
  - If the possible values are known, prefer an enum: its cases are checked.
- `enum`: see below.

### Enums

```
enum State { init, open, flagged }
```

- A case's name is the string compared against the page: `State.open` matches
  `data-state="open"`.
- Only identifiers are allowed as case names. There's no way to write a case
  for a page value like `"in-progress"`. The app has to use identifier-shaped
  values.
- **Dot shorthand:** where the expected type is known (an argument whose
  parameter is a `State`), `.open` means `State.open`. Where no type is known,
  `.open` is an error. Write `State.open`.

## Patterns

A pattern describes what part of the DOM looks like.

### Literals

A JSX-like literal is **data**: a description of one element.

```
<any data-x={x} data-state="open" />
```

- **Tags:** `<any>` matches any tag. Tags can be custom elements: `<my-cell />`.
- **Attributes match partially.** The listed attributes must be present and
  equal. Any others are ignored. Writing the same attribute twice in one literal
  is an error.
- **An attribute with no value** only has to be there, whatever its value:
  `<button disabled />`.
- **An attribute value is a value or a range:**
  - a value: `"open"`, `3`, `x`, `x - 1`.
    - Arithmetic is `+`, `-` and `*`, with parentheses. `*` binds tighter. It works
      wherever a number does, e.g. `len(p) == width * height`.
    - Strings compare as strings.
    - Numbers compare numerically: `data-x={3}` matches `data-x="3"` and
      `data-x="3.0"`.
  - a range, as in Rust: `a..b` is any number from `a` up to but not including
    `b` (`0..4` is `0 <= _ < 4`), and `a..=b` includes `b`. This lets a single
    pattern describe an area, e.g. `around` (a 3×3 block).
    - Both ends are needed, and they're numbers: `..4` and `1..` are errors.
    - `..` binds looser than arithmetic, so `x - 1..=x + 1` means
      `(x - 1)..=(x + 1)`.
    - It isn't only about integers: `0..4` matches `data-x="3.5"`.
    - An empty range (`3..3`, `4..0`) never matches. It isn't an error.
  - An attribute that isn't a valid number (empty, `"abc"`) never matches a
    number or a range.
- Ranges only appear as attribute values. They are never passed as arguments
  to a pattern, so a `nat` parameter always holds a `nat`.
- **Children** are other literals, text, or a pattern or a variable in braces:
  `<div>{cell(x, y, _, _)}</div>`, `<b>{desc}</b>`.
  - **Nesting means descendant, not direct child.** `<a><b/></a>` matches
    `<a><c><b/></c></a>`, the same way CSS's descendant combinator works.
  - A pattern with no children says nothing about the element's contents.
- **Text** has to be the whole text of the element, or of something inside it.
  Case matters. Spaces and line breaks around it don't, and several in a row
  count as one.
  - `<button>Save</button>` matches `<button><i></i> Save</button>` and
    `<button><b>Save</b> (3)</button>`, but not `<button>Save as</button>`.
  - Text containing `{` or `<` goes in a string: `<p>{"a < b"}</p>`.

#### Variables as text

```
pattern item(desc: string, checked: bool) is
  <any role="listitem">
    <any>{desc}</any>
    <any role="checkbox" aria-checked={checked} />
  </any>
```

`{desc}` is the **whole text of the element it's in**, so what the user already sees
doesn't have to be repeated in an attribute.

- Spaces and line breaks count as they do for other text. An element without any text
  never matches.
- It's stricter than text written out, which can also be the text of something inside
  the element: with `desc` being `"Save"`, `<button>{desc}</button>` doesn't match
  `<button><b>Save</b> (3)</button>`. So an element is found again by what was read from it.
- It works for every type: `<any role="status">{count}</any>` reads a `nat`. Text
  that doesn't convert doesn't match.
- **Reading has to give one answer.** In `<li><b>milk</b><button>x</button></li>`,
  `<li><any>{desc}</any></li>` could read `milk` or `x`, so the run fails. Say which
  element is meant: `<li><b>{desc}</b></li>`.
  - Elements with the same text (`<p><b>milk</b></p>`) are one answer.
  - It's also fine if the other values read tell them apart, e.g.
    `<ul><li data-id={id}>{desc}</li></ul>`.
- Only elements are read: `<li><any>{desc}</any></li>` doesn't see the `milk` in
  `<li>milk <button>x</button></li>`. It needs an element of its own.
- It can't be mixed with other text: `<p>{n} items left</p>` is an error. Neither can
  it be computed (`{n - 1}`).
- If a variable and a pattern without parameters have the same name, `{name}` is an
  error.

### What a match is

- **The root is the subject.** A match is the outermost element of the pattern.
  `some`, `none`, `len`, `all`, `click`, `hover` and `drag` all refer to that element.
- **Bounds come for free.** A coordinate that isn't on the board simply never
  matches, so `none(...)` is naturally safe at the edges.

### Declaring a pattern

`pattern` declares a **pattern constructor**: a function from typed parameters
to a pattern.

```
pattern name(param: type, ...) is <pattern>
```

- The body is a literal, a call to another pattern, or several of those joined
  with `&`.
- A pattern with no parameters is a constant. A pattern whose
  parameters feed expressions (`x - 1`) is the same kind of thing. There's no
  separate "computed pattern".
- There are no default values for parameters.
- Rest parameters are out of scope. A pattern that forwards parameters to
  another one lists them again.

### Calling a pattern

```
cell(x, y, _, _)
cell(x, y, state: .open, _)
cell(x: x1, y: y1, _, mine: true)
```

- **Every parameter gets an argument, in the order they were declared.** Nothing
  can be left out.
- **`_` means "any value"** for that parameter.
- **Labels:** an argument needs its parameter's name as a label, except in two
  cases:
  - it's a variable with the same name as the parameter (`x` for `x`), like
    JS's `{ x }`,
  - it's `_`.

  So `cell(a, b, .open, _)` is an error, and the correct form is
  `cell(x: a, y: b, state: .open, _)`. The label doesn't change the meaning,
  because order already does. It's a check that the reader and the compiler
  agree about which argument is which.
- There's no variant syntax (`cell/open`). Pass a labelled argument instead.

### Combining patterns: `&`

`p & q` matches **one element that matches both** `p` and `q`, like an
intersection type in TypeScript.

```
pattern a is <any><span /></any>
pattern b is a & <div><div /></div>
```

`b` is a `div` with a `span` and a `div` somewhere inside it, in any order.

- **It only adds constraints.** Anything that matches `p & q` also matches `p`.
  Attributes, tags and children from both sides all have to hold.
- **The same attribute on both sides has to satisfy both.**
  `cell(_, _, state, mine) & <any data-x={1..=3} />` narrows `data-x`.
  `<any data-s="a" /> & <any data-s="b" />` never matches. This isn't reported
  as an error, so `none(...)` of it always passes.
- **Two different tags** (`<button /> & <div />`) are a compile error. `<any>`
  goes with every tag.
- **One element can satisfy several children.** `<any><b /></any> & <any><b /></any>`
  needs only one `b`.
- It works wherever a pattern does: `click p & q`, `some(p & q)`, `all(p & q)`.
  The pattern after `for` or `pick` is the exception: it has to be a single call.
- **There's no spread or override.** To vary part of a pattern, make that part a
  parameter.

### Reading values back

Matching a pattern against the page can also fill in its parameters. That's where
a behaviour's values come from, and the names in a `for` or `pick`.

- A parameter can only be read back if it goes **straight to an attribute or
  text**.
  `around` uses `x - 1`, so it can't be used to read values. That's why `expand`
  and `flag_around` read through `cell`.
- A parameter used in several places must have the **same value** in all of them
  (unification).
- What's read is the set of **distinct values**, not elements. Identical sets are
  de-duplicated.

## Conditions

- `some(p)`: at least one element matches `p`. It doesn't mean "all":
  `some(around(x, y, state: .open, _))` is true as soon as the cell at `x, y`
  itself is open.
- `none(p)`: no element matches `p`. This is the way to say "all":
  "every neighbour is open" is written as "no neighbour is not open".
  - There's no "not" yet, so "not open" has to list the other cases:
    `none(around(x, y, state: .init, _)) and none(around(x, y, state: .flagged, _))`.
    A case added to the enum later has to be added here too.
- `len(p) == len(q)`, `len(p) == 3`: how many elements match. Each element counts
  once, however many ways it matches. `len` goes on the left, and it can
  only be compared with `==`.
  - Prefer `none` for "all": a fixed count like "9 neighbours" breaks at the
    board's edges, while `none` is safe there.
- `a == b`, `a != b`: whether two values are the same, e.g. `hidden == checked`.
  - Both sides have the same type: two `bool`s, two `string`s, two numbers (with
    arithmetic: `x == y + 1`) or two values of the same enum. Anything else is an error.
  - `.open` gets its enum from the other side: `state != .open`.
  - Only values can be compared, not patterns, ranges or `_`.
  - It's about the values a run already has. It doesn't read the page again, so after
    an action, `checked` is still what it was when it was read.
- `cond and cond`.

Conditions about patterns are checked against the live page when they're reached.

## Behaviours

```
behaviour name(param: type, ...)
  where condition
    and condition
{
  statements
}
```

**Behaviours are functions.** Parameters are plain typed variables, and `where`
is the guard. The parameters' values come from a caller, from the page, or from
the runner ([inputs](#inputs)).

### Values from the page

When the runner starts a behaviour, it finds the values itself:

1. It lists every candidate on the page, and adds a value for each
   [input](#inputs).
2. It checks `where` for each one.
3. It picks **one at random** from those that pass.

If no candidate passes, the run is skipped, and the skip says which `where`
clause failed most often.

**Where candidates come from:** a `some(...)` in the `where` whose pattern puts
every parameter (except [inputs](#inputs)) straight into an attribute or text, e.g.
`some(cell(x, y, state: .init, _))`. The first one that does lists the
candidates, and the rest of `where` filters them. If the parameters are only read
by several `some(...)`s between them, it's an error.

### Inputs

```
enum Input { mouse, spacebar }

behaviour flag(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .init, _))
{
  match input {
    .mouse { right click cell(x, y, _, _) }
    .spacebar {
      hover cell(x, y, _, _)
      keypress .space
    }
  }
  assert some(cell(x, y, state: .flagged, _))
}
```

A parameter that no `some(...)` in the `where` reads is an **input**: its value
doesn't come from the page, so the runner supplies it.

- **An enum: every case**, each as if it were its own behaviour, with its own
  runs and its own line in the report (`flag(input: .spacebar)`). Several enums run
  in every combination. It's for saying the same thing about several ways of doing it.
- **A `string`, `nat` or `bool`: a random value for each run.** It's for saying
  something about any value, e.g. what a user types:

  ```
  behaviour add_item(text: string) {
    type text new_item()
    keypress .enter
    assert some(item(desc: text, _))
  }
  ```

  - A `string` is printable ASCII, up to about 100 characters. It's never empty, with
    no spaces around it and never several in a row, so it can be found again as
    [text](#variables-as-text).
  - The report shows the values a failed run had.
  - A generated value is rarely one that's on the page. To act on something that's
    there, read it with a `some(...)`.
- The rest of `where` filters inputs too. If no value passes, the run is skipped.
- A caller passes it like any other argument: `flag(x, y, input: .mouse)`, or
  `flag(x, y, input)` to pass on its own.
- An invariant can't have inputs.

### Calling a behaviour

`flag(x, y)` runs a behaviour with the caller's values.

- The arguments follow the same rules as a pattern's, except that `_` isn't
  allowed: `flag(x, y)`, `flag(x: x1, y: y1)`.
- The called behaviour's `where` is checked against them. If it doesn't hold:
  - **before any action in the run**, the whole run is skipped, including every
    parent: the values were just a bad pick.
  - **after an action**, the run fails at the call. The spec led the page to a
    state where the behaviour should apply, so skipping would hide a bug.
- If a behaviour *starts* by calling another with its own values, that
  behaviour's `where` is part of its own, so it only picks values the other one
  accepts.
- Don't write a cascade as a recursive call. Use a `for` over the page: "for
  every open cell X, if P then Q" covers the whole chain, because each opened
  cell is checked too. It stops where P is false.

## Statements

| Statement | Meaning |
|---|---|
| `click p` | Click the one element matching `p`. |
| `right click p` | The same, with the right mouse button. |
| `hover p` | Move the mouse over the one element matching `p`. |
| `drag p to q` | Drag the one element matching `p` onto the one matching `q`. |
| `type text p` | Replace what's in the one field matching `p` with `text`, a string literal or a variable. |
| `keypress .key` | Press a key. |
| `assert cond` | Fail the test if `cond` is false. |
| `for d in all(p) where cond { ... }` | Run the block for each set of values `d` reads from the elements matching `p`. The `where` is optional. |
| `pick d in all(p) where cond` | Take one of those sets at random and use its values in the rest of the block. The `where` is optional. |
| `match name { .case { ... } }` | Run the block for the case `name` is. |
| `name(args)` | Call another behaviour. |

### `click` and `right click`

- `p` must match **exactly one** element, or the run fails.
- They're real clicks. For `right click` the browser fires `contextmenu` (not
  `click`), e.g. to flag a cell.
- The runner then waits for the page to **settle** before carrying on: no DOM
  changes, and no short timers or requests still pending. If that takes more than
  5s, the run fails. The exact rule is in [Settling](#settling).

### `hover`

- `p` must match **exactly one** element, or the run fails.
- It moves the real mouse, so `:hover` and mouse events work as they do for a
  user. The mouse stays there until another `hover`, a click or a `drag` moves it.
- Every run starts with the mouse off the page.
- The runner then waits for the page to settle, the same as after a `click`.

### `drag`

```
drag ticket(title) to column(status)
```

- `p` and `q` must each match **exactly one** element, or the run fails.
- It's the real mouse: it presses in the middle of `p`, moves to the middle of `q` in a
  few steps, and lets go there. So it works for HTML drag and drop
  (`draggable`, `drop`) and for apps that follow mouse or pointer events.
- It only does the gesture. What dropping means is up to the app, so `assert` it.
- `q` can be where `p` already is.
- The mouse stays where it let go, as after a `hover`.
- `to` isn't a reserved word: it can still be a name.
- It's **one action**: the runner waits for the page to settle, and checks the
  invariants, after the drop, not during the drag.

### `type`

```
type "hello" <input name="search" />
keypress .enter
```

- `p` must match **exactly one** element, or the run fails. It also has to be
  something you can type text into: a text-like `<input>` (`text`, `search`, `url`,
  `tel`, `email`, `password` or `number`), a `<textarea>` or a `contenteditable`
  element, and not disabled or read-only.
- **It replaces what's there.** It clicks the element, selects its contents and types
  over them. `type "" p` clears it.
- The text is a string literal, or a `string` or `nat` variable: a parameter, or a name
  from a `for` or `pick`. `type desc <input />` types the value of `desc`, and a `nat` is
  typed as its digits. Any other type is a compile error.
- A line break in a variable's value is typed as `.enter`.
- Every character is a real key press. The element keeps the focus afterwards, so a
  `keypress` goes to it.
- It's **one action**: the runner waits for the page to settle, and checks the
  invariants, once the whole text is typed, not after each character.
- Patterns see attributes and text, not what's in a field. Assert on what the app does
  with the text.

### `keypress`

```
hover cell(x, y, _, _)
keypress .space
```

- The keys are `.space`, `.enter`, `.escape`, `.tab`, `.backspace`, `.delete`,
  `.up`, `.down`, `.left` and `.right`. Any other is a compile error.
- **It has no target.** A key goes to the page, and the app decides which element
  it's about. If that's the one under the mouse, say so with a `hover` first.
- It's a real key press, so the browser does what it normally does: after a
  `click` on a `<button>`, `.space` clicks it again, unless the app prevents that.
- The runner then waits for the page to settle, the same as after a `click`.

### `for ... in all`

- `all(p)` reads the page **when it's reached** (after any earlier actions) and
  gives a list of snapshots. A snapshot holds an element's attributes and text at that
  moment. Actions in the block don't change the list.
- `all(p)` only goes after `in`. It can't be named or passed around.
- `for d in all(p)` reads values out of each snapshot through `d`, a pattern
  call, e.g. `for cell(x: x1, y: y1, _, _) in all(around(x, y, _, _))`.
  - The names in `d` are **new names**, filled from the snapshot,
    like JS `for (const { x: x1, y: y1 } of cells)`.
  - `d` may only contain new names and `_`. Filter in `all(...)` instead.
  - Every parameter in `d` has to go straight to an attribute or text
    (see [Reading values back](#reading-values-back)).
  - If a snapshot doesn't fit `d` (e.g. it's missing `data-x`), the spec fails
    at that line.

### `pick`

```
pick cell(x: i, y: j, _, _) in all(cell(_, _, state: .open, _))
  where some(around(x: i, y: j, _, mine: true))
```

- It's for values that can't be chosen in the behaviour's own `where`, because
  they depend on what earlier actions did.
- It reads like `for`, with the same rules for `d` and the list, but takes **one**
  match at random from those that pass its `where`.
- Its names can be used until the end of the block it's in.
- If nothing passes, the run is skipped, even after an action.

### `match`

```
match input {
  .mouse { click cell(x, y, _, _) }
  .spacebar {
    hover cell(x, y, _, _)
    keypress .space
  }
}
```

- It takes the name of an enum value: an input, or one read from the page
  (a parameter, or a name from a `for` or `pick`).
- **Every case needs a block**, exactly one, so a case added to the enum later can't
  be forgotten. There's no default. A case where nothing happens is written `.open {}`.
- It looks at the value, not at the page: a `state` read before an action is still
  the old one after it.
- Each block is its own scope: names from a `pick` in it end with it.
- If a behaviour starts with a `match` whose block starts with a call, that call's
  `where` is part of the behaviour's own for that case, as if the `match` weren't there.

## Invariants

```
invariant cells_are_unique(x: nat, y: nat)
  where some(cell(x, y, _, _))
{
  assert len(cell(x, y, _, _)) == 1
}
```

- Something that's true of the page all the time, not something the user does.
  It's checked on page load and after every action, once the page has settled,
  whichever behaviour is running.
- It's written like a behaviour, but **`where` means every match**, not one
  picked at random.
- The body can only contain `assert`, `for` and `match`, nested in any way: it looks
  at the page and never acts on it. There's no `pick`, which would check one match at
  random: use a `for` to check them all. An invariant can't be called.
- It only sees the page as it is now, so it can't compare before and after.
- Use one for what has to hold in every state (e.g. cells are unique). It's
  stricter than an `assert` in a behaviour: it removes freedom from the app in
  every state a run can reach.
- **A failure belongs to the invariant, not the behaviour that was running.** The
  run stops there and is counted as `stopped`, neither passed nor failed. The
  report says which action broke it, or that it was already broken on page load.

## Names

### Making a new name vs using one

- **New names are made in exactly three places:**
  - pattern, behaviour and invariant parameters,
  - the names in the pattern on the left of a `for ... in`,
  - the names in the pattern on the left of a `pick ... in`.
- **Everywhere else, a name is a use.** `cell(x: x1, y: y1, _, _)` means the cell
  at the existing `x1, y1`. A name that hasn't been made yet is an error.
- **Reusing a name that's already in scope (shadowing) is an error.**
  `for cell(x, y, _, _) in all(...)` inside a behaviour that already has
  `x, y` has to rename them: `for cell(x: x1, y: y1, _, _) in all(...)`.
  - This is only about variables. Patterns aren't values, so a variable and a
    pattern can have the same name: which one is meant depends on whether a
    value or a pattern goes there. In `<b>{name}</b>` either could, so there it's an error.

### Reserved words

These can't be used as names: `enum`, `pattern`, `behaviour`, `invariant`, `is`,
`where`, `and`, `click`, `right`, `hover`, `drag`, `type`, `keypress`, `assert`, `for`, `pick`, `match`, `in`, `all`, `some`,
`none`, `len`, `true`, `false`, `nat`, `bool`, `string`, `_`. Enum cases, tags and
attributes can be any of these (`Side.right`), because they're the page's words.

## Running

`npx tsx src/cli.ts app.spec app.html [--runs N] [--concurrency N]`

- Every behaviour in the spec file (and every case of its enum [inputs](#inputs)) runs
  against the one generated app, 20 times by default, starting from whatever page
  it renders when it loads.
- **Each run reloads the page.** Runs are independent. To reach later states, a
  behaviour calls others and uses `pick`, as `play_game` in `examples/minesweeper.spec`
  does.
- Runs go in parallel on separate pages (`--concurrency`, default: up to 8).
- Reproducing a specific random layout is not a goal for now.

### The report

- Each behaviour gets its passed, skipped and failed counts. The exit code is 1
  if anything failed, or was never checked (`?`, below).
- Failures are grouped by assertion line and show:
  - the spec line that failed,
  - the variable values each behaviour (and each `for`) was running with
    (`in expand with {...}`),
  - any JS errors the page threw.
- Skipped runs are grouped by reason (e.g. `nothing on the page matches ...`).
- **Calls between behaviours are reported too**, under the one that was called:
  `called by play_game: 20 passed, 0 failed`. It counts calls, not runs.
- For an invariant, the report counts checks, not runs.
- `?` means nothing was actually checked: a behaviour where every run was skipped
  and which no other behaviour called, or an invariant that never had a match to
  check. It counts as a failure: otherwise an app with an empty page would pass.

## Implementation notes

How the current implementation does it. None of this is part of the language.

### Compiling

`src/lang/` compiles a `.spec` file into the runtime's data (patterns,
conditions, commands, behaviours), which `src/runtime.ts` interprets.

- **Checked at compile time:** every behaviour is built once with stand-in
  values, entering every `for` body, every block of a `match` and everything after
  a `pick`. That catches:
  - names, labels and argument counts,
  - types and enum cases (except whether a computed number is a `nat`),
  - reusing a name,
  - reading values back through a pattern that computes with its parameters
    (`x - 1`),
  - parameters that come from the page, but not from one `some(...)`.

  Errors report `file:line`.
- Every command records the spec line it came from, for error messages.
- **Compiled as:**
  - `where` → the pattern that lists the candidates + leading `assume`s.
  - the `where` of a `for` → `when`.
  - `match` → the commands of the block for its case. The value is known when a
    body is built, so nothing is left to decide while it runs.
  - `for d in all(p)` → `forAll` of `p` and `d` combined, preceded by a check
    that every element of `p` fits `d`.

### Matching

- **Matching runs in the browser.** Node sends the pattern as plain data
  (e.g. `2..=4` → `{$range: {lo: 2, hi: 4, inclusive: true}}`). The
  matching code runs in the page, and handles CSS, numbers and nesting there.
- **CSS narrows, JS decides.** Strings compare in CSS, always quoted and escaped
  (`[data-state="open"]`). For numbers and ranges, CSS only checks that the
  attribute is present (`[data-x]`), and JS converts the value and compares it.
  Ranges are never expanded into lists of values. Revisit only if this turns out
  to be slow.
- The root is matched with CSS, then children are checked against its descendants
  in JS. That's equivalent to `a:has(b)`, and variables can be read from any level.
- `click`, `right click`, `hover` and `drag` use the same code as a Playwright custom selector
  engine.

### Round trips

Conditions and values read from the page go through `page.evaluate`, so many can
be checked at once:

- `where` is checked for every candidate in one round trip.
- Commands that only read the page (`assert`, a `for` whose block only asserts)
  have all their conditions checked in one round trip, then replayed in order, so
  the reported failure is the same.
- All invariants are checked together, in two round trips (read the matches, then
  check their conditions). One with a `for` takes more: the `for` reads the page
  before its conditions are known.

### Settling

A fixed quiet window is only a guess (too short misses a delayed update, too long
wastes time on every action), so the interpreter watches the work the action
starts instead.

- Just before the action it starts tracking timeouts (up to 1s), `fetch`es and
  XHRs, by patching `setTimeout`, `fetch` and `XMLHttpRequest` in the page.
- Once none of those are pending, it waits for two frames (33ms) without DOM
  mutations (watched with a MutationObserver). So a synchronous update settles in
  ~33ms, and a timer or request is waited for however long it takes.
- If that hasn't happened after 5s, the run fails with a timeout that says why
  (still changing, or still waiting on timers/requests).
- Not tracked: timeouts longer than 1s (e.g. a toast that hides after 5s isn't
  part of the reaction), `setInterval`, `requestAnimationFrame` loops, CSS
  transitions, WebSockets. Something that keeps rescheduling a short timeout
  (polling) never settles.
- Why not Cypress/Playwright-style retrying assertions: an assertion like
  `none(p)` passes immediately on the old page, before the app has updated.
  And assertions live inside `for` blocks, so a single one can't be retried on
  its own.

## Open

- Generated values that can be repeated from a seed, and simpler ones for a failure.
- Other keys for `keypress` (letters, digits), and modifiers (ctrl, shift).
- A "not" for conditions.
- Candidates from several `some(...)` clauses: today one has to read every
  parameter.
- Values in the pattern after `for` or `pick`, not just new names and `_`.
