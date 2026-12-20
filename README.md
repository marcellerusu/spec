# spec

A specification language for web apps whose only subject is the rendered DOM.
A spec declares patterns over the page, behaviours as guarded actions, and
invariants. The runner checks them by randomly exploring the live app.

```
pattern count(n: nat) is <any role="status">{n}</any>
pattern plus() is <button>+</button>

behaviour increment(n: nat)
  where some(count(n))
{
  click plus()
  assert some(count(n: n + 1))
}
```

- **Patterns match and bind.** `count(n)` locates the element and reads `n`
  from its text. The same pattern is used to query, to extract and to act.
- **Behaviours are guarded actions.** A precondition (`where`), an action and a
  postcondition. A behaviour never builds the state it needs. Random walks over
  the enabled behaviours reach it.
- **Invariants** are checked on load and after every action.
- **The implementation is never referenced.** Apps must expose their state in
  the DOM, and in exchange one spec checks any implementation.

A failure is shrunk to the shortest walk that reproduces it, and its seed replays
that walk deterministically. Against an app whose counter skips from 3 to 5:

```
failed
  assert failed
    at counter.spec:8: assert some(count(n: n + 1))
    in increment with {"n":3}
    after 4 steps. The last one fails:
      increment(n: 0)
      increment(n: 1)
      increment(n: 2)
      increment(n: 3)
    rerun: npx tsx src/cli.ts counter.spec counter.html --seed 1932916047 --walks 1 --steps 6
```

## Running

```
npm install
npx playwright install chromium
npx tsx src/cli.ts app.spec app.html [--walks N] [--steps N] [--seed N]
```

To step through a walk in a browser window, and explore what else the app does from any
step, add `--debug`, with the seed from a `rerun:` line:

```
npx tsx src/cli.ts counter.spec counter.html --seed 1932916047 --steps 6 --debug
```

The language is in `SPEC.md`, the debugger in `DEBUGGER.md`. Examples are in `examples/`.
