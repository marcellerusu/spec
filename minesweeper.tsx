const cell = pattern({ x: num, y: num }, ({ x, y }) => <any data-x={x} data-y={y} />)
const around = ({ x, y }: { x: number; y: number }) => <any data-x={within(x - 1, x + 1)} data-y={within(y - 1, y + 1)} />

const init = <any data-state="init" />
const open = <any data-state="open" />
const mine = <any data-is-mine="true" />

// when all neighbours are not mines, and I expand on the center,
// every cell within them afterwards should be open — recursively,
// stopping once the condition no longer holds
const expand = pre(and(cell, init), async (c) => {
  assume(!await find(and(around(c), mine)))
  await click(cell(c))
  assert(await find(and(cell(c), open)))
  for (const o of await findAll(and(cell, open)))
    if (!await find(and(around(o), mine)))
      assert(!await find(and(around(o), init)))
})
