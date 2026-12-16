# What made the runner fast

On `main`, checking the three example specs took 10 to 20 seconds each. On the
`in-page-runner` branch each takes under a second, with the same number of runs and every
combination of inputs. This is how, and what we learned on the way. The files and tests named
here are on that branch.

| Suite | Runs | `main` | `in-page-runner` |
|---|---|---|---|
| todo | 340 | 12.7s | 0.61s |
| tickets | 420 | 20.6s | 0.80s |
| minesweeper | 300 | 9.8s | 0.88s |

Whole command, including starting the browser, on an Apple M5. `main` was only
timed once or a few times per suite; `in-page-runner` is the median of 12.

## Where the time went

The specs weren't doing too much. Each action took about 80ms, and almost none of that was
the app:

- a message between Node and the browser for every step,
- Playwright waiting for display frames around each action,
- a fixed 33ms wait after each action, to be sure the app had finished.

## The ideas

### 1. Run the interpreter inside the page

Behaviours are data, and the interpreter only touches the page in three ways: find elements,
check conditions, do an action. With those behind a small `Driver` interface, the compiler
and interpreter can be bundled and run in the page itself. Node only hands out runs and
collects how they went.

An action then costs a fraction of a millisecond. Everything else here builds on this.

`src/page/app.ts`, `src/runtime.ts`

### 2. A fresh app in under a millisecond

Every run still starts from a fresh page. Instead of loading one, the app's HTML is written
into an empty iframe with `document.open()` and `document.write()`. That has three useful effects:

- the app sees its real URL and origin, so `location`, `history` and `localStorage` work,
- the window survives, so timers and requests can be patched *before* the app's code runs,
- it takes about 0.9ms.

`src/page/app.ts`

### 3. Simulated input, held to what a real browser does

Events sent by a script skip most of what a browser does by itself. `src/page/input.ts` adds
that back: moving the focus, editing text, submitting a form on enter, dragging, capturing
the pointer.

What keeps it honest is `test/conformance.test.ts`. It does the same 58 things with a real
mouse and keyboard, and compares every event, its order and its details, and the page
afterwards. Chrome's actual behaviour was recorded first, and the code written to match it.

When something is known to be missing, the action fails and says so.

### 4. The real mouse, only for `hover`

A page can't make `:hover` match. So for `hover` a run pauses, Node moves the real mouse, and
the run carries on. If the app's scripts mention `:hover`, every mouse move is a real one.

Chrome holds back mouse moves until the next frame (16ms). Sending a mouse release without a
button right after one makes it arrive at once, in about 0.5ms, and the app sees no extra event.

`Tab.moveMouse` in `src/chrome.ts`

### 5. No fixed wait

The runner watches the work an action starts: timers up to a second, requests and reading
their bodies, animation frames, idle callbacks. When that's done, it lets everything the app
has queued run once. If the DOM didn't change again, the page has settled.

An app that updates right away costs nothing, and a slow one gets the time it needs.

`src/page/settle.ts`

### 6. Talk to Chrome directly

Playwright sets up a script world of its own in every new iframe. With an iframe for every
run that adds up: creating one took 543µs with Playwright attached, and 175µs without. Loading
Playwright also takes about 0.1s.

So the runner starts Chrome and talks to it over a pipe, in about 190 lines. Playwright still
installs the browser, and the tests use it.

`src/chrome.ts`

### 7. One Chrome flag

After real input, Chrome makes a page's code wait for the next frame
(`DeferRendererTasksAfterInput`). That's good for people and bad for tests: turning it off
saves over a second on minesweeper.

### 8. Look through the board once

"Every cell is unique" is one condition per cell, and each one used to go through all the
cells. Nothing can change the page while a batch of conditions is checked, so the elements a
selector finds are kept until the batch is done, along with an index of the numbers in their
attributes. That halved minesweeper's time inside the page.

`src/page/engine.ts`

## What each one is worth

How much longer the whole command took without it, when it was the only thing removed. Measured
on an earlier version of the branch that had a few more tweaks.

| Without | todo | tickets | minesweeper |
|---|---|---|---|
| 4 pages at once (1 instead) | +0.12s | +0.66s | +0.75s |
| Talking to Chrome directly | +0.27s | +0.30s | +0.39s |
| The Chrome flag | +0.01s | 0 | +1.24s |
| The element index | +0.02s | 0 | +0.34s |

## Tried and dropped

| Idea | What happened |
|---|---|
| **Caching results by DOM state** | Unsafe. An app can keep state in JS that the DOM doesn't show: with a bug like that, the cache missed 1 of 3 failing combinations, and 2 of 3 once the DOM was normalised to get more hits. |
| **Fewer runs per combination** | Fast, but it tests less. |
| **A simulated clock** | Worked, and made delays in the app free, but none of the examples has any. Worth another look if apps with debounces or delays get slow. |
| **Doing identical runs once** | Safe only with a simulated clock and seeded random numbers. Saved up to 0.17s. |
| **Typing only the first and last character natively** | Saved 0.13s on tickets, but relied on a quirk of Chrome. |
| **Not checking invariants again if the DOM didn't change** | No measurable gain. |
| **A second mode with real input** | Took 4 to 10s per suite, and two modes were more to explain than they were worth. |

## What it costs

- **Apps are never checked with real clicks and keys,** only with simulated ones. A browser
  behaviour that nobody thought to simulate, or to refuse, would go unnoticed.
- **It only works in Chrome,** and depends on some of its details.
- **Delays in an app take real time.**
- **More code:** about 950 lines more than `main`, 411 of them for simulated input.

## Lessons

- **Measure each idea alone, and interleave the measurements.** Run one after another, even a
  flag that turns off the JS optimiser looked like a speedup, because the machine had
  quietened down in the meantime.
- **Compare with the real thing.** Nearly every difference the conformance test found was
  something we wouldn't have thought of, like Chrome sending no `dragover` for the step of a
  drag that enters a new element.
- **Close what you open.** One open `MessageChannel` per run kept every finished app in memory,
  and each round was slower than the last.
