import { and, assert, assume, click, rightClick, find, findAll, num, pattern, pre, within } from 'spec'

const cell = pattern({ x: num, y: num }, ({ x, y }) => <any data-x={x} data-y={y} />)
const around = ({ x, y }: { x: number; y: number }) => <any data-x={within(x - 1, x + 1)} data-y={within(y - 1, y + 1)} />

const init = <any data-state="init" />
const open = <any data-state="open" />
const flagged = <any data-state="flagged" />
const mine = <any data-is-mine="true" />

export const expand = pre(and(cell, init), async (c) => {
  assume(!await find(and(around(c), mine)))
  await click(cell(c))
  assert(await find(and(cell(c), open)))
  for (const o of await findAll(and(cell, open)))
    if (!await find(and(around(o), mine)))
      assert(!await find(and(around(o), init)))
})

export const rightClickFlagged = pre(and(cell, flagged), async (c) => {
  await rightClick(cell(c))
  assert(await find(and(cell(c), init)))
})

export const rightClickInit = pre(and(cell, init), async (c) => {
  await rightClick(cell(c))
  assert(await find(and(cell(c), flagged)))
})

