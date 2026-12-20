enum State { init, open, flagged }

enum Input { mouse, spacebar }

enum Level { beginner, intermediate, expert }

pattern board(width: nat, height: nat, mines: nat) is
  <any data-width={width} data-height={height} data-mines={mines} />

pattern level_button(level: Level) is
  <button data-level={level} />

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

invariant board_matches_config(width: nat, height: nat, mines: nat)
  where some(board(width, height, mines))
{
  assert len(cell()) == width * height
  assert len(cell(mine: true)) == mines
}

behaviour open_empty(x: nat, y: nat)
  where some(cell(x, y, state: .init, mine: false))
{
  before := all(cell())
  region := all(cascade(x, y))
  click cell(x, y)
  for cell(x: x1, y: y1) in region {
    assert some(cell(x: x1, y: y1, state: .open))
  }
  for cell(x: x1, y: y1, state) in before
    where none(for cell(x: x2, y: y2) in region where (x2, y2) == (x1, y1))
  {
    assert some(cell(x: x1, y: y1, state))
  }
}

behaviour open_mine(x: nat, y: nat)
  where some(cell(x, y, state: .init, mine: true))
{
  click cell(x, y)
  assert some(cell(x, y, state: .open))
}

behaviour choose_level(level: Level) {
  click level_button(level)
  match level {
    .beginner {
      assert some(board(width: 9, height: 9, mines: 10))
    }
    .intermediate {
      assert some(board(width: 16, height: 16, mines: 40))
    }
    .expert {
      assert some(board(width: 30, height: 16, mines: 99))
    }
  }
}

behaviour chord_empty(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .open))
    and len(around(x, y, state: .flagged))
     == len(around(x, y, mine: true))
    and none(around(x, y, state: .flagged, mine: false))
{
  before := all(cell())
  region := all(
    cascade(x: x1, y: y1)
      for cell(x: x1, y: y1) in all(around(x, y, state: .init))
  )
  match input {
    .mouse {
      click cell(x, y)
    }
    .spacebar {
      hover cell(x, y)
      keypress .space
    }
  }
  for cell(x: x1, y: y1) in region {
    assert some(cell(x: x1, y: y1, state: .open))
  }
  for cell(x: x1, y: y1, state) in before
    where none(for cell(x: x2, y: y2) in region where (x2, y2) == (x1, y1))
  {
    assert some(cell(x: x1, y: y1, state))
  }
}

behaviour chord_mine(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .open))
    and len(around(x, y, state: .flagged))
     == len(around(x, y, mine: true))
    and some(around(x, y, state: .flagged, mine: false))
{
  match input {
    .mouse {
      click cell(x, y)
    }
    .spacebar {
      hover cell(x, y)
      keypress .space
    }
  }
  assert none(around(x, y, state: .init, mine: true))
}

behaviour toggle_flag(x: nat, y: nat, state: State, input: Input)
  where some(cell(x, y, state))
    and none(cell(x, y, state: .open))
{
  match input {
    .mouse {
      right click cell(x, y)
    }
    .spacebar {
      hover cell(x, y)
      keypress .space
    }
  }
  assert none(cell(x, y, state))
  assert none(cell(x, y, state: .open))
}
