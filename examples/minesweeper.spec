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

invariant empty_cells_open_their_neighbours(x: nat, y: nat)
  where some(cell(x, y, state: .open))
    and none(around(x, y, mine: true))
{
  assert none(around(x, y, state: .init))
}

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

behaviour open(x: nat, y: nat)
  where some(cell(x, y, state: .init))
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

behaviour chord(x: nat, y: nat, input: Input)
  where some(cell(x, y, state: .open))
    and len(around(x, y, state: .flagged))
     == len(around(x, y, mine: true))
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
  assert none(around(x, y, state: .init, mine: false))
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
