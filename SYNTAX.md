# Syntax: proposed spec language

A standalone syntax for specs, replacing the TS/JSX embedding.
It keeps the meaning in `SEMANTICS.md` (patterns match the
live DOM, behaviours are data, state lives in the DOM). This file covers the
surface syntax and the few places where the meaning changes.

Why a separate language: in TS, `if` and `x - 1` can't be captured as data, so
specs need `forAll`/`when`/`pre`. Here `for` and `where` are real syntax.

**Goal: no ambiguity.** When there's a choice between short and explicit, the
syntax is explicit. Every argument is written out, and every new name is made
in a place you can see.

## Example

```
enum State { init, open, flagged }

pattern cell(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={x} data-y={y} data-state={state} data-is-mine={mine} />

pattern around(x: nat, y: nat, state: State, mine: bool) is
  cell(_, _, state, mine)
    & <any data-x={within(x - 1, x + 1)} data-y={within(y - 1, y + 1)} />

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

- `nat`: a non-negative integer. A page value that isn't one doesn't match
  (`"-1"`, `"1.5"` and `"abc"` all fail). Intentional, not `num`.
  - A number computed in the spec is checked **when the spec runs**:
    `cell(x: x - 1, y, _, _)` is fine until `x` is 0, and then the run fails
    with a type error. In a `where`, that happens if any candidate gets there.
  - Only arguments are checked. `x - 1` in an attribute (as in `around`) can
    be negative, and just doesn't match.
- `bool`: the page value must be exactly `"true"` or `"false"`. A missing or
  empty attribute is invalid and never matches.
- `enum`: see below.
- Values read from the page are converted to the declared type. A value that
  doesn't convert doesn't match.

## Enums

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

## Pattern literals

A JSX-like literal is **data**: a description of one element.

```
<any data-x={x} data-state="open" />
```

- `<any>` matches any tag. Attributes match partially. Nesting means
  descendant (see `SEMANTICS.md`).
- Tags can be custom elements: `<my-cell />`.
- **An attribute with no value** only has to be there, whatever its value:
  `<button disabled />`.
- **Children** are other literals, text, or a pattern in braces:
  `<div>{cell(x, y, _, _)}</div>`. Like any nesting, that's a `cell` anywhere
  inside the `div`.
- **Text** has to be the whole text of the element, or of something inside it.
  Case matters. Spaces and line breaks around it don't, and several in a row
  count as one.
  - `<button>Save</button>` matches `<button><i></i> Save</button>` and
    `<button><b>Save</b> (3)</button>`, but not `<button>Save as</button>`.
  - Text containing `{` or `<` goes in a string: `<p>{"a < b"}</p>`.
- **An attribute value is a value or a matcher:**
  - a value: `"open"`, `3`, `x`, `x - 1`.
  - `within(a, b)`: any number from `a` to `b`, inclusive.
  - `[a, b, c]`: a list, meaning **one of** `a`, `b` or `c`. It is not a range.
- Matchers only appear as attribute values. They are never passed as arguments
  to a pattern, so a `nat` parameter always holds a `nat`.
- Writing the same attribute twice in one literal is an error.

## Patterns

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

### Combining patterns: `&`

`p & q` matches **one element that matches both** `p` and `q`, like an
intersection type in TypeScript. It's the same as `and(p, q)` in `SEMANTICS.md`.

```
pattern a is <any><span /></any>
pattern b is a & <div><div /></div>
```

`b` is a `div` with a `span` and a `div` somewhere inside it, in any order.

- **It only adds constraints.** Anything that matches `p & q` also matches `p`.
  Attributes, tags and children from both sides all have to hold.
- **The same attribute on both sides has to satisfy both.**
  `cell(_, _, state, mine) & <any data-x={within(1, 3)} />` narrows `data-x`.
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
- Behaviour calls follow the same rules, except that `_` isn't allowed:
  `flag(x, y)`, `flag(x: x1, y: y1)`.

## Behaviours

```
behaviour name(param: type, ...)
  where condition
    and condition
{
  statements
}
```

- **Behaviours are functions.** Parameters are plain typed variables.
- **`where` is the guard.** It replaces `pre(...)` and leading `assume`s.
- **Where parameters come from:**
  - **From a caller, when supplied:** `flag(x, y)`. The `where` is checked
    against them. If it doesn't hold, the run is skipped when nothing has been
    clicked yet, and failed after that (as in `SEMANTICS.md`).
  - **Otherwise from the page, with the same rules as `pre`:**
    1. The runner lists every candidate on the page.
    2. It checks `where` for each one in a single round trip.
    3. It picks **one at random** from those that pass.

    If no candidate passes, the run is skipped, with the `where` clause that
    failed most often.
- **Where candidates come from:** every parameter must go straight to an
  attribute in some `some(...)` in the `where` clause, e.g. `some(cell(x, y, state: .init, _))`.
  Those `some(...)` clauses list the candidates, and the rest of `where`
  filters them. A parameter that no `some(...)` lists is an error.
- A behaviour that starts by calling another behaviour with its own values
  takes on that behaviour's `where` (as in `SEMANTICS.md`).

### Invariants

```
invariant cells_are_unique(x: nat, y: nat)
  where some(cell(x, y, _, _))
{
  assert len(cell(x, y, _, _)) == 1
}
```

- Something that's true of the page all the time, not something the user does.
  It's checked on load and after every action of every behaviour.
- It's written like a behaviour, but **`where` means every match**, not one
  picked at random.
- The body can only contain `assert`. An invariant can't be called.
- It only sees the page as it is now, so it can't compare before and after.

### Statements

| Statement | Meaning |
|---|---|
| `click p` | Click the one element matching `p`. |
| `right click p` | The same, with the right mouse button (`contextmenu`). |
| `assert cond` | Fail the test if `cond` is false. |
| `for d in all(p) where cond { ... }` | Read values out of each element matching `p` through `d` and run the block. The `where` is optional. |
| `pick d in all(p) where cond` | Pick one element matching `p` at random and use its values in the rest of the block. The `where` is optional. |
| `name(args)` | Call another behaviour. |

Other actions (`type`, ...) and inputs are out of scope for now.

### `for ... in all`

- `all(p)` reads the page **when it's reached** (after any earlier actions) and
  gives a list of snapshots. A snapshot holds an element's attributes at that
  moment. Actions in the block don't change the list.
- `all(p)` only goes after `in`. It can't be named or passed around.
- `for d in all(p)` reads values out of each snapshot through `d`, a pattern
  call, e.g. `for cell(x: x1, y: y1, _, _) in all(around(x, y, _, _))`.
  - The names in `d` are **new names**, filled from the snapshot's attributes,
    like JS `for (const { x: x1, y: y1 } of cells)`.
  - Every parameter in `d` has to go straight to an attribute. `around` can't be
    used here because it computes `x - 1`. That's why the example finds
    elements with `around` and reads them with `cell`.
  - If a snapshot doesn't fit `d` (e.g. it's missing `data-x`), the spec fails
    at that line.
  - Identical sets of values are de-duplicated (as for `forAll`).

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
- If nothing passes, the run is skipped.

### Conditions

- `some(p)`: at least one element matches `p`.
- `none(p)`: no element matches `p`. This is the way to say "all":
  "every neighbour is open" is written as "no neighbour is not open".
  - There's no "not" yet, so "not open" has to list the other cases:
    `none(around(x, y, _, _) & <any data-state={[State.init, State.flagged]} />)`.
    A case added to the enum later has to be added here too.
- `cond and cond`.
- `len(p) == len(q)`, `len(p) == 3`: how many elements match. `len` goes on the
  left, and `==` is the only comparison.
  - Prefer `none` for "all": a fixed count like "9 neighbours" breaks at the
    board's edges, while `none` is safe there because off-board coordinates
    never match.

## Variables: making a new name vs using one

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
    value or a pattern goes there.
- **Reserved words can't be used as names:** `enum`, `pattern`, `behaviour`,
  `invariant`, `is`, `where`, `and`, `click`, `right`, `assert`, `for`, `pick`,
  `in`, `all`, `some`, `none`, `len`, `within`, `true`, `false`, `nat`, `bool`,
  `_`. Enum cases, tags and attributes can be any of these (`Side.right`),
  because they're the page's words.

## Implementation

`src/lang/` compiles a `.spec` file into the runtime's existing data (patterns,
conditions, commands, behaviours), so `.spec` and `.tsx` specs run on the same
engine: `npx tsx src/cli.ts app.spec app.html`.

- **Checked at compile time:** every behaviour is built once with stand-in
  values, entering every `for` body and everything after a `pick`. That catches:
  - names, labels and argument counts,
  - types and enum cases (except whether a computed number is a `nat`),
  - reusing a name,
  - reading values back through a pattern that computes with its parameters
    (`x - 1`),
  - a missing candidate `some(...)`.

  Errors report `file:line`.
- **Compiled as:**
  - `where` → `pre` + leading `assume`s.
  - the `where` of a `for` → `when`.
  - `for d in all(p)` → `forAll` of `p` and `d` combined, preceded by a check
    that every element of `p` fits `d`.
- **Restrictions for now:**
  - The pattern after `for` or `pick` may only contain new names and `_`. Filter in
    `all(...)` instead.
  - The candidates come from the first `some(...)` in `where` that reads every
    parameter. Parameters split across several `some(...)` clauses aren't
    supported.
