enum State { init, open, flagged }

// how the user does it: the app has to support both
enum Input { mouse, spacebar }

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

invariant cells_are_unique(x: nat, y: nat)
  where some(cell(x, y, _, _))
{
  assert len(cell(x, y, _, _)) == 1
}

behaviour chord(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .open, _))
    and len(around(x, y, state: .flagged, _))
     == len(around(x, y, _, mine: true))
{
  match input {
    .mouse {
      click cell(x, y, _, _)
    }
    .spacebar {
      hover cell(x, y, _, _)
      keypress .space
    }
  }
  assert none(around(x, y, state: .init, mine: false))
}

behaviour flag(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .init, _))
{
  match input {
    .mouse {
      right click cell(x, y, _, _)
    }
    .spacebar {
      hover cell(x, y, _, _)
      keypress .space
    }
  }
  assert some(cell(x, y, state: .flagged, _))
}

behaviour unflag(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .flagged, _))
{
  match input {
    .mouse {
      right click cell(x, y, _, _)
    }
    .spacebar {
      hover cell(x, y, _, _)
      keypress .space
    }
  }
  assert some(cell(x, y, state: .init, _))
}

behaviour flag_then_unflag(x: nat, y: nat, input: Input)
  where some(cell(x, y, _, _))
{
  flag(x, y, input)
  unflag(x, y, input)
}

behaviour expand_and_flag_mines(x: nat, y: nat)
  where some(cell(x, y, state: .init, mine: false))
    and none(around(x, y, _, mine: true))
{
  expand(x, y)

  for cell(x: mx, y: my, _, _) in all(cell(_, _, state: .init, mine: true)) {
    flag(x: mx, y: my, input: .mouse)
  }
}

behaviour play_game(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .init, mine: false))
    and none(around(x, y, _, mine: true))
{
  expand_and_flag_mines(x, y)

  pick cell(x: i, y: j, _, _) in all(cell(_, _, state: .open, _))
    where some(around(x: i, y: j, _, mine: true))
      and some(around(x: i, y: j, state: .init, mine: false))

  chord(x: i, y: j, input)
}
