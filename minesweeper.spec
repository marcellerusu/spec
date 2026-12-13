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

  opened := all(cell(_, _, state: .open, _))
  for cell(x: x1, y: y1, _, _) in opened
    where none(around(x: x1, y: y1, _, mine: true))
  {
    assert none(around(x: x1, y: y1, state: .init, _))
  }
}

behaviour chord(x: nat, y: nat)
  where some(cell(x, y, state: .open, _))
    and len(around(x, y, state: .flagged, _))
     == len(around(x, y, _, mine: true))
{
  click cell(x, y, _, _)
  assert none(around(x, y, state: .init, mine: false))
}

behaviour right_click_init(x: nat, y: nat)
  where some(cell(x, y, state: .init, _))
{
  right click cell(x, y, _, _)
  assert some(cell(x, y, state: .flagged, _))
}

behaviour right_click_flagged(x: nat, y: nat)
  where some(cell(x, y, _, _))
{
  right_click_init(x, y)
  right click cell(x, y, _, _)
  assert some(cell(x, y, state: .init, _))
}
