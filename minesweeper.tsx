import { and, assert, assume, click, forAll, none, num, pattern, pre, rightClick, some, when, within } from 'spec'

const cell = pattern({ x: num, y: num }, ({ x, y }) => <any data-x={x} data-y={y} />)
const around = ({ x, y }: { x: number; y: number }) => <any data-x={within(x - 1, x + 1)} data-y={within(y - 1, y + 1)} />

const init = <any data-state="init" />
const open = <any data-state="open" />
const flagged = <any data-state="flagged" />
const mine = <any data-is-mine="true" />

export const expand = pre(and(cell, init), (c) => [
  assume(none(and(around(c), mine))),
  click(cell(c)),
  assert(some(and(cell(c), open))),
  forAll(and(cell, open), (o) =>
    when(none(and(around(o), mine)),
      assert(none(and(around(o), init))))),
])

export const rightClickInit = pre(and(cell, init), (c) => [
  rightClick(cell(c)),
  assert(some(and(cell(c), flagged))),
])

export const rightClickFlagged = pre(cell, (c) => [
  rightClickInit(c),
  rightClick(cell(c)),
  assert(some(and(cell(c), init))),
])
