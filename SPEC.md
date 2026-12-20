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
- **The app updates before its event handler returns.** The runner never waits: right
  after an action, it checks the page as it is. An update that comes later, from a
  timer, a promise or a request, is too late, and the assertion fails.
- **Unspecified behaviour is the spec author's responsibility.** Whatever the spec
  doesn't constrain, the generated app is free to choose. Example: `open_mine` in
  `examples/minesweeper.spec` only asserts that the mine opens, so what losing does to the
  rest of the board is up to the app.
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
  cell(state, mine)
    & <any data-x={(x - 1)..=(x + 1)} data-y={(y - 1)..=(y + 1)} />

pattern cascade(x: nat, y: nat) is
  cell(x, y)
    | cascade(x: x1, y: y1)
        for cell(x: x1, y: y1) in all(around(x, y, state: .init))
        where none(around(x, y, mine: true))

invariant cells_are_unique(x: nat, y: nat)
  where some(cell(x, y))
{
  assert len(cell(x, y)) == 1
}

behaviour open_empty(x: nat, y: nat)
  where some(cell(x, y, state: .init, mine: false))
{
  region := all(cascade(x, y))
  click cell(x, y)
  for cell(x: x1, y: y1) in region {
    assert some(cell(x: x1, y: y1, state: .open))
  }
}

behaviour toggle_flag(x: nat, y: nat, state: State)
  where some(cell(x, y, state))
    and none(cell(x, y, state: .open))
{
  right click cell(x, y)
  assert none(cell(x, y, state))
  assert none(cell(x, y, state: .open))
}
```

## Types

Values read from the page (attributes, or an element's [text](#variables-as-text)) are converted to the declared type (`"3"` → `3`). A
value that doesn't convert doesn't match.

- `nat`: a non-negative integer. `"-1"`, `"1.5"` and `"abc"` all fail to convert.
  Intentional, not `num`.
  - A number computed in the spec is checked **when the spec runs**:
    `cell(x: x - 1, y)` is fine until `x` is 0, and then the walk fails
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
  - `rawstring` is a `string` whose generated [inputs](#inputs) are random printable ASCII
    instead of words. It can find an app that doesn't escape its HTML.
- A range of whole numbers, `1..=9` or `0..9`: a `nat` that is one of them. Only a
  behaviour's or an invariant's parameter can have one.
  - Read from the page, a value outside it doesn't convert.
  - As an [input](#inputs), the runner tries every value in it.
  - Called with a value outside it, the behaviour [can't happen](#calling-a-behaviour).
  - An empty range (`3..3`) is an error: it has no values.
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
    - Each end is a number, a name or in parentheses: `(x - 1)..=(x + 1)`.
      `x - 1..=x + 1` is an error.
    - It isn't only about integers: `0..4` matches `data-x="3.5"`.
    - An empty range (`3..3`, `4..0`) never matches. It isn't an error.
  - An attribute that isn't a valid number (empty, `"abc"`) never matches a
    number or a range.
- Ranges only appear as attribute values, and as [types](#types). They are never passed as
  arguments to a pattern, so a `nat` parameter always holds a `nat`.
- **Children** are other literals, text, or a pattern or a variable in braces:
  `<div>{cell(x, y)}</div>`, `<b>{desc}</b>`.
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
  never matches, unless it's a [field](#text-in-a-field).
- It's stricter than text written out, which can also be the text of something inside
  the element: with `desc` being `"Save"`, `<button>{desc}</button>` doesn't match
  `<button><b>Save</b> (3)</button>`. So an element is found again by what was read from it.
- It works for every type: `<any role="status">{count}</any>` reads a `nat`. Text
  that doesn't convert doesn't match.
- **Make sure reading has one answer.** In `<li><b>milk</b><button>x</button></li>`,
  `<li><any>{desc}</any></li>` could read `milk` or `x`, and a step gets either. Say which
  element is meant: `<li><b>{desc}</b></li>`.
- Only elements are read: `<li><any>{desc}</any></li>` doesn't see the `milk` in
  `<li>milk <button>x</button></li>`. It needs an element of its own.
- It can't be mixed with other text: `<p>{n} items left</p>` is an error. Neither can
  it be computed (`{n - 1}`).
- If a variable and a pattern without parameters have the same name, `{name}` is an
  error.

#### Text in a field

The text of a text-like `<input>` or a `<textarea>` is **what's in it now**, so one pattern can
describe a value both where it's shown and where it's edited:

```
pattern title(value: string) is <any data-field="title">{value}</any>
```

`title(value: "Buy milk")` matches `<b data-field="title">Buy milk</b>`, and an
`<input data-field="title">` after `type "Buy milk"`.

- **A field can be empty**, and then its text is `""`: `title(value: "")` matches an empty
  field, but not an empty `<b>`.
- It isn't part of the text of an element around the field: `<form>{value}</form>` doesn't
  read what's in the form's fields.
- A disabled or read-only field can be read too. Checkboxes, buttons and `<select>`s aren't fields.
- Attributes are still only attributes: `value="old"` stays the same when the user types.

### What a match is

- **The root is the subject.** A match is the outermost element of the pattern.
  `some`, `none`, `len`, `all`, `click`, `hover` and `drag` all refer to that element.
  To refer to an element inside another one, use [`within`](#within).
- **Bounds come for free.** A coordinate that isn't on the board simply never
  matches, so `none(...)` is naturally safe at the edges.

### Declaring a pattern

`pattern` declares a **pattern constructor**: a function from typed parameters
to a pattern.

```
pattern name(param: type, ...) is <pattern>
```

- The body is a literal, a call to another pattern, or several of those joined
  with `&` or `|`. It can be a [comprehension](#comprehensions-p-for-d-in-allq) too.
- A pattern with no parameters is a constant. A pattern whose
  parameters feed expressions (`x - 1`) is the same kind of thing. There's no
  separate "computed pattern".
- There are no default values for parameters: one left out of a call is any value.
- Rest parameters are out of scope. A pattern that forwards parameters to
  another one lists them again.

### Calling a pattern

```
cell(x, y)
cell(x, y, state: .open)
cell(x: x1, y: y1, mine: true)
```

- **Arguments have no positions.** Each one names the parameter it's for, so they
  can come in any order. An argument is either:
  - labelled with its parameter's name: `state: .open`, `x: x1`,
  - a variable with the same name as the parameter (`x` for `x`), like JS's `{ x }`.

  So `cell(a, b, .open)` and `cell(x, y, _, _)` are errors. The correct forms are
  `cell(x: a, y: b, state: .open)` and `cell(x, y)`.
- **A parameter with no argument is any value.** `cell(x, y)` is any cell at `x, y`,
  and `cell()` is any cell. Like `_` used to, it still needs the attribute to be
  there with a valid value. `state: _` says the same thing out loud.
- A label that isn't a parameter, or a parameter given twice, is an error.
- There's no variant syntax (`cell/open`). Pass a labelled argument instead.
- **An argument can be several values, joined with `|`:** `cell(x, y, state: .init | .flagged)`
  is `cell(x, y, state: .init) | cell(x, y, state: .flagged)`, so the rules of [`|`](#alternatives-)
  hold: an element counts once, and only what every alternative reads can be read back.
  - Any values: enum cases, numbers, strings, variables and arithmetic, e.g. `x: x1 | x1 + 1 | 3`.
    Each is checked against the parameter's type, and `.open` gets its enum from it.
  - With several such arguments, it's every combination: `cell(x: 0 | 1, y: 0 | 1)` is four cells.
  - It needs a label: `cell(x | y)` is an error.
  - `_` can't be one of them (it's already any value), and neither can a range.
  - It's only for a pattern's arguments. A behaviour's argument, a name after `for` and an
    attribute in a literal (`data-x={1 | 2}`) are one value each.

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
  `cell(state, mine) & <any data-x={1..=3} />` narrows `data-x`.
  `<any data-s="a" /> & <any data-s="b" />` never matches. This isn't reported
  as an error, so `none(...)` of it always passes.
- **Two different tags** (`<button /> & <div />`) are a compile error. `<any>`
  goes with every tag.
- **One element can satisfy several children.** `<any><b /></any> & <any><b /></any>`
  needs only one `b`.
- It works wherever a pattern does: `click p & q`, `some(p & q)`, `all(p & q)`.
  The pattern after `for` is the exception: it has to be a single call.
- **There's no spread or override.** To vary part of a pattern, make that part a
  parameter.

### Alternatives: `|`

`p | q` matches **every element that matches `p` or `q`**, like a union type in TypeScript.

```
pattern peer(row: nat, col: nat, band: nat, stack: nat, value: nat) is
  filled(row, value) | filled(col, value) | filled(band, stack, value)
```

`peer` is every filled cell in the row, the column or the box.

- **An element counts once.** A cell in both the row and the box is one element of `peer(...)`,
  so `len` counts it once.
- **`&` binds tighter.** `p & q | r` is `(p & q) | r`. With brackets, `(p | q) & r` is
  `p & r | q & r`. A combination that can never match, like `<a /> & <div />`, is left out; it's
  an error only if that leaves nothing.
- **A value is read only if every alternative reads it.** Through `peer`, `value` can be read
  but `row` can't, since the column's alternative doesn't look at the row. A behaviour's parameter
  that isn't read that way is an input, and a name after `for` has to be read by every alternative.
- It works wherever a pattern does: `click p | q` still needs exactly one element.

### Comprehensions: `p for d in all(q)`

```
pattern mines_around_open is
  around(x: x1, y: y1, mine: true) for cell(x: x1, y: y1) in all(cell(state: .open))
```

For each element of `all(q)`, read through `d` as a [`for`](#for--in-all) would, the elements matching `p`
built with those values. Like a list comprehension, a `map` that gives several elements for each.

- **`where` filters:** `p for d in all(q) where cond` keeps only the elements of `q` whose values pass. It
  looks at the page, like the `where` of a [`for` in a condition](#for-in-a-condition).
- **An element counts once**, however many elements of `q` give it.
- **The `for` takes the one pattern right before it**, so it binds tighter than `&` and `|`:
  `a | b for ...` is `a | (b for ...)`, and `a & b for ...` is `a & (b for ...)`. To take more, use
  parentheses: `(a | b) for ...`.
- **It asks the page.** A pattern is about one element alone; a comprehension needs the other elements on
  the page to say which ones it gives. So it only goes where the page is asked: `some`, `none`, `len`,
  `all(...)` (also as a [snapshot](#snapshots-name--allp)), and in other patterns that end up there.
  - Not in an action or a `within`, and not inside a literal. A `for` after an action's target is the
    next statement: `click cell(x, y)` then `for ...`.
  - `& p` narrows what it gives, so `p` has to be a pattern: two comprehensions can't be joined with `&`.
  - Values aren't [read back](#reading-values-back) through it: it can't give a behaviour its values,
    and it can't go after `for`, as `d`.

### A pattern that calls itself

```
pattern cascade(x: nat, y: nat) is
  cell(x, y)
    | cascade(x: x1, y: y1)
        for cell(x: x1, y: y1) in all(around(x, y, state: .init))
        where none(around(x, y, mine: true))
```

"The cell, and the cascade from each `.init` cell around it, if it has no mines around it": what one click
opens in minesweeper.

- **Each call is gone into once.** `around(x, y)` holds the cell itself, and the cells around it have it
  around them too, so the calls go round in circles. A call with the same values as one already gone into
  adds nothing, and what all of them give together is the pattern's elements: a flood fill. It's how SQL's
  `WITH RECURSIVE ... UNION` ends.
- **Only as the whole result of a comprehension:** `cascade(x: x1, y: y1) for ...`. Not in its `all(...)`
  or `where`, not narrowed (`cascade(...) & p for ...`), and that comprehension isn't joined with `&`.
- **Each argument is a name its `for` reads, or the pattern's own parameter unchanged**, and none is left
  out. So every call has values from the page, and there are only so many: `cascade(x: x1 + 1, ...)` could
  go on forever, so it's an error.
- **Only itself:** a pattern that gets back to itself through another one is an error.

### Reading values back

Matching a pattern against the page can also fill in its parameters. That's where
a behaviour's values come from, and the names in a `for`.

- A parameter can only be read back if it goes **straight to an attribute or
  text**.
  `around` uses `x - 1`, so it can't be used to read values. That's why
  `cascade` reads `x1` and `y1` through `cell`.
- A parameter used in several places must have the **same value** in all of them
  (unification).
- What's read is the set of **distinct values**, not elements. Identical sets are
  de-duplicated.

## Conditions

- `some(p)`: at least one element matches `p`. It doesn't mean "all":
  `some(around(x, y, state: .open))` is true as soon as the cell at `x, y`
  itself is open.
- `none(p)`: no element matches `p`. This is the way to say "all":
  "every neighbour is open" is written as "no neighbour is not open".
  - There's no "not" yet, so "not open" has to list the other cases:
    `none(around(x, y, state: .init | .flagged))`.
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
  - It's about the values a step already has. It doesn't read the page again, so after
    an action, `checked` is still what it was when it was read.
  - **Tuples** compare several values at once: `(x1, y1) != (x, y)` says "another cell".
    `==` holds when every position is equal, `!=` when any differs. Both sides have the
    same length, and each position is compared as above. A tuple can only be compared.
- `cond and cond`.

### `for` in a condition

`some`, `none` and `len` can take a `for` without a block: the elements of `all(p)` whose
values, read through `d`, pass its `where`.

```
none(
  for cell(x: x1, y: y1) in all(around(x, y, state: .init))
    where (x1, y1) != (x, y)
      and none(around(x: x1, y: y1, mine: true))
)
```

"No other unopened cell around `x, y` has no mines around it." The `where` is about each element
in turn, through its own names, so it can say something about other elements of the page.

- `d` and `all(p)` follow the rules of [the statement](#for--in-all): `d` is a pattern call
  with only new names, and every element of `all(p)` has to fit it, or the spec fails
  at that line.
- The new names only exist in its `where`.
- `len` counts **elements**, like `len(p)`, not distinct values: an element counts once if any
  way of reading it passes.
- It looks where the condition does: inside a `within`, only inside, and so does its `where`.
- It never lists a behaviour's candidates: its names are its own.

### `for` over a range

`some`, `none` and `len` can also go through the numbers of a range, with `for n in lo..=hi`
(or `lo..hi`): the numbers that pass its `where`.

```
len(for other in 1..=9 where none(peer(row, col, band, stack, value: other))) == 1
```

"Exactly one digit isn't held by any peer." Use it for values the page doesn't list.

- `n` is a new name, a `nat`, and only exists in its `where`. Without a `where`, every number counts.
- The ends are worked out when the condition is reached, so they can use values: `for n in 0..=x`.
  A range whose start is less than 0 fails the run, like any other number that isn't a `nat`.
- It only goes in a condition. A `for` statement still goes through `all(p)`.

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

When the runner starts a behaviour as a step of a [walk](#running), it finds the values itself:

1. It lists every candidate on the page, and adds a value for each
   [input](#inputs).
2. It checks `where` for each one.
3. It picks **one at random** from those that pass.

If no candidate passes, the behaviour can't happen yet, and the walk tries another.

**Where candidates come from:** a `some(...)` in the `where` whose pattern puts
every parameter (except [inputs](#inputs)) straight into an attribute or text, e.g.
`some(cell(x, y, state: .init))`. The first one that does lists the
candidates, and the rest of `where` filters them. If the parameters are only read
by several `some(...)`s between them, it's an error.

### Inputs

```
enum Input { mouse, spacebar }

behaviour toggle_flag(x: nat, y: nat, state: State, input: Input)
  where some(cell(x, y, state))
    and none(cell(x, y, state: .open))
{
  match input {
    .mouse { right click cell(x, y) }
    .spacebar {
      hover cell(x, y)
      keypress .space
    }
  }
  assert none(cell(x, y, state))
  assert none(cell(x, y, state: .open))
}
```

A parameter that no `some(...)` in the `where` reads is an **input**: its value
doesn't come from the page, so the runner supplies it. Here `state` comes from the
page, and `input` is an input.

- **An enum: every case**, each as if it were its own behaviour, with its own
  steps and its own line in the report (`toggle_flag(input: .spacebar)`). Several enums run
  in every combination. It's for saying the same thing about several ways of doing it.
- **A range: every value in it**, crossed with the values from the page. The rest of
  `where` keeps those that pass, and one is picked at random, so a behaviour can name a
  value that isn't on the page:

  ```
  behaviour full_house_within_col(row: nat, col: nat, band: nat, stack: nat, value: 1..=9)
    where some(empty(row, col, band, stack))
      and len(empty(col)) == 1
      and none(filled(col, value))
  ```

  Unlike an enum, it's one behaviour with one line in the report.
- **A `string`, `nat` or `bool`: a random value for each step.** It's for saying
  something about any value, e.g. what a user types:

  ```
  behaviour add_item(text: string) {
    type text new_item()
    keypress .enter
    assert some(item(desc: text))
  }
  ```

  - A `string` is a few lowercase words, like `mauris amet sapien`, so a failure is easy to
    read. It's never empty, with no spaces around it and never several in a row, so it can be
    found again as [text](#variables-as-text).
  - The report shows the values a failed step had, renamed after the parameter (`"text 1"`)
    if the failure doesn't depend on them.
  - A generated value is rarely one that's on the page. To act on something that's
    there, read it with a `some(...)`.
- The rest of `where` filters inputs too. If no value passes, the behaviour can't happen yet.
- A caller passes it like any other argument: `toggle_flag(x, y, state, input: .mouse)`,
  or `toggle_flag(x, y, state, input)` to pass on its own.
- An invariant can't have inputs.

### Calling a behaviour

`toggle_flag(x, y, state, input)` runs a behaviour with the caller's values.

- The arguments follow the same rules as a pattern's, except that every parameter
  needs a value, and `_` isn't one: `toggle_flag(x: x1, y: y1, state, input: .mouse)`.
- The called behaviour's `where` is checked against them. If it doesn't hold:
  - **before any action in the step**, the step can't happen, including every
    parent: the values were just a bad pick. The walk tries another.
  - **after an action**, the walk fails at the call. The spec led the page to a
    state where the behaviour should apply, so skipping it would hide a bug.
- If a behaviour *starts* by calling another with its own values, that
  behaviour's `where` is part of its own, so it only picks values the other one
  accepts.
- Don't write a cascade as a behaviour calling itself: each call acts again. Describe what it
  reaches as a [pattern that calls itself](#a-pattern-that-calls-itself), keep it with
  `region := all(...)` before the action, and check it after, as `open_empty` does above.
  - Not as an invariant: one only sees the page now, and the page can't tell a cell the
    cascade missed from one it rightly left alone. In minesweeper, a flagged cell the cascade
    went around, unflagged later, looks just like a cell it should have opened.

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
| `name := all(p)` | Keep the elements matching `p` as they are now, to go through later with `for d in name`. |
| `match name { .case { ... } }` | Run the block for the case `name` is. |
| `within p { ... }` | Run the block, looking only inside the one element matching `p`. |
| `name(args)` | Call another behaviour. |

### Actions

Actions are events sent by a script, not a real mouse and keyboard. Only what's
described here happens.

- `click`, `right click`, `hover`, `type` and both sides of `drag` need **exactly one** matching
  element, and it has to be visible, or the walk fails.
- The invariants are checked after each action.

**`hover p`** moves the mouse to the middle of the element, straight from where it was.

- It sends `out` and `leave` events to what the mouse was on, `over` and `enter` events to
  what it's on now, then a `move`: first as pointer events (`pointerover`), then as mouse
  events (`mouseover`). If it was already there, it only sends the `move`.
- `click`, `right click` and `drag` move the mouse in the same way first, as part of the same
  action. A `drag` leaves it on `q`. `type` and `keypress` don't move it.
- It starts outside the page, and stays where it is until the next of those actions. If the app
  changes what's under it, nothing is sent until then.
- **It doesn't set `:hover`**: a script can't. An app has to follow the mouse with events, not
  look for `:hover` in its script. If one does look, a failure says so. What only CSS
  shows on `:hover` stays hidden, so it can't be clicked.

**`click p`** focuses the element and clicks it. A disabled one fails the walk. The browser
does what it does for any click, e.g. a submit button submits its form. There's no
`mousedown`, `mouseup`, `pointerdown` or `pointerup`, and it isn't noticed if something covers
the element.

**`right click p`** sends `contextmenu`.

**`drag p to q`** is HTML drag and drop: `p`, or an element around it, has to be `draggable`.

- It sends `dragstart`, then `dragenter` and `dragover` to `q`, then `drop`, then `dragend`.
  They share one `dataTransfer`, and happen in the middle of the element.
- As in a browser, `q` only gets the `drop` if the app prevents the `dragover`. Otherwise it
  gets a `dragleave`, and the step carries on: `assert` what dropping should do, or that it
  does nothing.
- An app that prevents the `dragstart` fails the walk.
- There are no mouse or pointer events during the drag, so an app that follows those to drag can't be checked.
- `q` can be where `p` already is.
- It's one action: the invariants are checked after the drop, not during the drag.
- `to` isn't a reserved word: it can still be a name.

**`type text p`** focuses the field, replaces its value and sends one `input` event.

- The field is a text-like `<input>` or a `<textarea>` that isn't disabled or read-only.
- The text is a string literal, or a `string` or `nat` variable. Any other type is a
  compile error. `type "" p` clears the field.
- What's in a field can be [read as its text](#text-in-a-field), so it can be asserted on.

**`keypress .key`** sends `keydown` and `keyup` to the element that has the focus, or to
the `<body>`.

- The keys are `.space`, `.enter`, `.escape`, `.tab`, `.backspace`, `.delete`,
  `.up`, `.down`, `.left` and `.right`. Any other is a compile error.
- `.enter` in an `<input>` submits its form, unless the app prevents the `keydown`. No other
  key does anything by itself: `.tab` doesn't move the focus, and `.space` doesn't click a
  button.

### `for ... in all`

- `all(p)` reads the page **when it's reached** (after any earlier actions) and
  gives a list of snapshots. A snapshot holds an element's attributes and text at that
  moment. Actions in the block don't change the list.
- `all(p)` only goes after `in`, or after `name :=` (see [Snapshots](#snapshots-name--allp)). It can't be
  passed around.
- `for d in all(p)` reads values out of each snapshot through `d`, a pattern
  call, e.g. `for cell(x: x1, y: y1) in all(around(x, y))`.
  - The names in `d` are **new names**, filled from the snapshot,
    like JS `for (const { x: x1, y: y1 } of cells)`.
  - `d` may only contain new names. Filter in `all(...)` instead.
  - Every parameter in `d` has to go straight to an attribute or text
    (see [Reading values back](#reading-values-back)).
  - If a snapshot doesn't fit `d` (e.g. it's missing `data-x`), the spec fails
    at that line.

### Snapshots: `name := all(p)`

```
behaviour toggle_flag(x: nat, y: nat, state: State)
  where some(cell(x, y, state))
    and none(cell(x, y, state: .open))
{
  board := all(cell())
  right click cell(x, y)
  for cell(x: x1, y: y1, state: s) in board where (x1, y1) != (x, y) {
    assert some(cell(x: x1, y: y1, state: s))
  }
}
```

`board` keeps the elements matching `p` **as they are when it's reached**, so a behaviour can say what an
action changed: here, that no other cell did.

- `for d in board` goes through them, as a statement or [in a condition](#for-in-a-condition), with the
  same rules as `for d in all(p)`. The values `d` reads are what the elements had then. A `where` and
  the block look at the page as it is now.
- An element the app removed since is still in it.
- It's a name, made where it's written, for the rest of its block. Reusing one already in scope is an error.
- It only goes after `in`: `some(board)`, `click board` and `cell(x: board)` are errors.
- Only in a behaviour. An invariant never acts, so there's nothing to compare.
- **\* Not a final design.** Each element is copied whole, with everything inside it, since what's read
  from it later can look inside. That could be slow on a big page.

### `match`

```
match input {
  .mouse { click cell(x, y) }
  .spacebar {
    hover cell(x, y)
    keypress .space
  }
}
```

- It takes the name of an enum value: an input, or one read from the page
  (a parameter, or a name from a `for`).
- **Every case needs a block**, exactly one, so a case added to the enum later can't
  be forgotten. There's no default. A case where nothing happens is written `.open {}`.
- It looks at the value, not at the page: a `state` read before an action is still
  the old one after it.
- If a behaviour starts with a `match` whose block starts with a call, that call's
  `where` is part of the behaviour's own for that case, as if the `match` weren't there.

### `within`

```
within <dialog open /> {
  type title <input name="title" />
  click <button>Create</button>
}
```

`click <dialog open><button>Create</button></dialog>` clicks the dialog, because the root of
a pattern is what it matches. `within` is how to click the button in it.

- Every pattern in the block only matches elements **inside** the one matching `p`, at any
  depth: in actions, conditions and `all(...)`. The element itself isn't inside.
- `p` needs **exactly one** match, or the walk fails.
- **`p` is matched again for each statement**, so the app can redraw the element. It has to keep
  matching until the end of the block: `within item(desc, checked: false)` stops matching once
  the item is checked. If it doesn't match, the walk fails, so `none(...)` never passes just
  because the element is gone.
- What's about the element itself goes after the block: `assert none(<dialog open />)` in the
  block above would look for a dialog in the dialog.
- Both sides of a `drag` are inside, so it can't go from one `within` to another.
- **A behaviour called in the block sees the whole page**, and so do the invariants checked after an
  action: they mean the same everywhere.
- A `within` in a `within` looks inside the outer one.

## Invariants

```
invariant cells_are_unique(x: nat, y: nat)
  where some(cell(x, y))
{
  assert len(cell(x, y)) == 1
}
```

- Something that's true of the page all the time, not something the user does.
  It's checked on page load and after every action, whichever behaviour is running.
- It's written like a behaviour, but **`where` means every match**, not one
  picked at random.
- The body can only contain `assert`, `for`, `match` and `within`, nested in any way: it looks
  at the page and never acts on it. An invariant can't be called.
- It only sees the page as it is now, so it can't compare before and after.
- Use one for what has to hold in every state (e.g. cells are unique). It's
  stricter than an `assert` in a behaviour: it removes freedom from the app in
  every state a walk can reach.
- A failure fails the walk. The report says which invariant it was, and which action broke
  it, or that it was already broken on page load.

## Names

### Making a new name vs using one

- **New names are made in exactly three places:**
  - pattern, behaviour and invariant parameters,
  - the names in the pattern on the left of a `for ... in`, as a statement or in a
    [condition](#for-in-a-condition),
  - a [snapshot](#snapshots-name--allp): `name := all(p)`.
- **Everywhere else, a name is a use.** `cell(x: x1, y: y1)` means the cell
  at the existing `x1, y1`. A name that hasn't been made yet is an error.
- **Reusing a name that's already in scope (shadowing) is an error.**
  `for cell(x, y) in all(...)` inside a behaviour that already has
  `x, y` has to rename them: `for cell(x: x1, y: y1) in all(...)`.
  - This is only about variables. Patterns aren't values, so a variable and a
    pattern can have the same name: which one is meant depends on whether a
    value or a pattern goes there. In `<b>{name}</b>` either could, so there it's an error.

### Reserved words

These can't be used as names: `enum`, `pattern`, `behaviour`, `invariant`, `is`,
`where`, `and`, `click`, `right`, `hover`, `drag`, `type`, `keypress`, `assert`, `for`, `match`, `within`, `in`, `all`, `some`,
`none`, `len`, `true`, `false`, `nat`, `bool`, `string`, `rawstring`, `_`. Enum cases, tags and
attributes can be any of these (`Side.right`), because they're the page's words.

## Running

`npx tsx src/cli.ts app.spec app.html [--walks N] [--steps N] [--seed N] [--debug]`

The runner takes **walks**: each opens a fresh copy of the app, with empty storage, then runs
up to `--steps` behaviours (20 by default), one after another. There are 20 walks by
default. So a behaviour only says when it can happen and what it changes, and nothing has
to build a state for it: the walks get there. `examples/tickets.spec` is written this way.

- Each step is a behaviour picked at random, then one of its enum cases, with [values from
  the page](#values-from-the-page). Only one whose `where` holds can be picked. A case that
  hasn't run in the walk yet goes first, so a walk tries each one it can before it repeats
  one. Walk `w` starts by trying case `(seed + w) mod n`, so consecutive walks start with
  every case in turn.
- A behaviour has to hold **in every state where its `where` does**, not just on a fresh
  page: `assert len(item()) == 2` after adding two items assumes the list was empty.
- A walk ends after its last step, or when no behaviour can happen.
- The invariants are checked on page load and after every action.
- **A failure is shrunk.** The first walk to find it is replayed without one of its steps,
  as long as it still fails on the same line with the same message, until no step can go.
  A step that can't happen any more goes too: without the step that made a card, the steps
  that used it. Then, in every walk that found it, each generated string is renamed after
  its parameter (`"title 1"`), if it still fails.
- **A walk depends only on its seed**: which behaviour is next, its values, and the app's
  own `Math.random` all come from it. Walk `w` gets `seed + w`, so one
  walk runs again, and shrinks the same way, on its own. The seed is new each time, unless
  `--seed` gives one.
- The app is one HTML file that's ready as soon as it's parsed.
- An app that never finishes handling an event hangs the runner.

### The report

- Each invariant and each behaviour gets one line: `✓` passed, `✗` failed, `?` never checked,
  and how often it held or got to its end, also when another behaviour called it
  (`✓ move ×89`), so something rare stands out. A behaviour with enum [inputs](#inputs)
  gets the worst of its cases.
- `failed` shows the spec line, the values of each behaviour, `for`, `within` and invariant it
  was in (`in toggle_flag with {...}`), any JS errors in the app, and a note if its script looked
  for `:hover`. The same failure is shown once, however many walks ran into it.
- Under it are the steps of the shrunk walk, as calls: `move(title: "title 1", to: .done)`. The last one fails. Then the command that runs that walk again, with its
  seed: it fails, and shrinks, the same way. Run it after a fix.
- An invariant that breaks fails the behaviour that was running too. One broken on page
  load only fails itself.
- `never checked` lists every `?`, with the enum case: `chord_mine(input: .spacebar)`. For a behaviour,
  its `where` never held when a walk could pick it, and no other behaviour got to its end by
  calling it. For an invariant, nothing on any page matched its `where`. It counts as a
  failure: otherwise an app with an empty page would pass.
- The last line counts walks and steps, and has the seed.
- Exit code 0: everything passed. 1: something failed, or was never checked. 2: wrong usage,
  or a mistake in the spec.

### The debugger

`--debug` opens the walk `--seed` gives (one is picked and printed without it) in a browser
window, shrunk as the report shows it: the app on the left, the steps on the right. It runs
until the window is closed. `DEBUGGER.md` describes it in full.

- Choosing a step shows the app after it, replayed from a fresh copy. The app is paused
  there: clicking it lets it be used freely.
- **Exploring**: from any step, the panel lists the behaviours that can run, and a form
  chooses one's values (from the page, an enum, typed, or `_` for the runner to pick).
  Running it adds the step to the exploration, after which more can be added, also after
  a failure.

## Implementation

None of this is part of the language.

| File | What it does |
|---|---|
| `src/cli.ts` | Reads the files, prints the results, or opens the debugger. |
| `src/browser.ts` | Opens a browser and loads the rest into an empty page: hidden for a run, in a window for the debugger. |
| `src/debug.ts` | The debugger's panel (see `DEBUGGER.md`). |
| `src/run.ts` | Runs a spec: walks of behaviours, one command at a time, and shrinks a failure. |
| `src/app.ts` | Opens the app in an iframe, and acts on it. |
| `src/dom.ts` | Finds the elements that match a pattern, and reads their values. |
| `src/lang/` | Compiles a spec into commands and patterns, which are plain data (`src/commands.ts`, `src/pattern.ts`). |

- **Everything from `run.ts` down runs in the browser, and is synchronous.** The app is in an
  iframe on the same page, so acting on it and reading it are function calls.
- **Mistakes are found at compile time:** every behaviour is built once with stand-in values,
  entering every `for` body and every block of a `match`. Only
  whether a computed number is a `nat` is checked while a spec runs.
- **CSS narrows, JS decides.** A pattern's tags, exact strings and which attributes are present
  go into a CSS selector. Numbers, ranges, text and nesting are checked in JS.

## Open

- `:hover`, in CSS and in an app's script.
- `drag` in apps that follow mouse or pointer events.
- Failing a walk when reading a text could give several answers.
- Seeding the app's other randomness: `Date.now()`, `crypto.getRandomValues`.
- Snapshots copy each element whole (see [Snapshots](#snapshots-name--allp)): a faster way to keep them.
- Other keys for `keypress` (letters, digits), and modifiers (ctrl, shift).
- A "not" for conditions.
- A pattern that calls itself anywhere but as the whole result of a comprehension, or through another one.
- Candidates from several `some(...)` clauses: today one has to read every
  parameter.
- Values in the pattern after `for`, not just new names.
