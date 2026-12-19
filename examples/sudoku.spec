pattern board(solved: bool) is
  <any role="grid" data-solved={solved} />

pattern cell(row: nat, col: nat, band: nat, stack: nat) is
  <any
    role="gridcell"
    data-row={row}
    data-col={col}
    data-band={band}
    data-stack={stack}
  />

pattern filled(row: nat, col: nat, band: nat, stack: nat, value: nat) is
  cell(row, col, band, stack) & <any data-value={value} />

pattern empty(row: nat, col: nat, band: nat, stack: nat) is
  cell(row, col, band, stack) & <any data-empty />

pattern candidate(row: nat, col: nat, band: nat, stack: nat, value: nat) is
  <any
    data-row={row}
    data-col={col}
    data-band={band}
    data-stack={stack}
    data-candidate={value}
  />

pattern peer(row: nat, col: nat, band: nat, stack: nat, value: nat) is
  filled(row, value) | filled(col, value) | filled(band, stack, value)

pattern key(value: nat) is
  <button data-key={value} />

invariant board_is_9_by_9() {
  assert len(cell()) == 81
  assert len(cell() & <any data-row={0..9} data-col={0..9} />) == 81
}

invariant cells_are_unique(row: nat, col: nat)
  where some(cell(row, col))
{
  assert len(cell(row, col)) == 1
}

invariant cells_are_empty_or_filled(row: nat, col: nat)
  where some(cell(row, col))
    and none(filled(row, col))
{
  assert some(empty(row, col))
}

invariant empty_cells_have_no_value() {
  assert none(empty() & filled())
}

invariant cells_are_in_their_box(row: nat, col: nat, band: nat, stack: nat)
  where some(cell(row, col, band, stack))
{
  assert some(
    cell(row, col, band, stack)
      & <any
          data-row={band * 3..band * 3 + 3}
          data-col={stack * 3..stack * 3 + 3}
        />
  )
}

invariant digits_appear_once_per_unit(
  row: nat,
  col: nat,
  band: nat,
  stack: nat,
  value: nat
)
  where some(filled(row, col, band, stack, value))
{
  assert some(filled(row, col, band, stack, value) & <any data-value={1..=9} />)
  assert len(filled(row, value)) == 1
  assert len(filled(col, value)) == 1
  assert len(filled(band, stack, value)) == 1
}

invariant empty_cells_list_every_digit(row: nat, col: nat, band: nat, stack: nat)
  where some(cell(row, col, band, stack))
    and none(filled(row, col))
{
  assert len(
    candidate(row, col, band, stack) & <any data-candidate={1..=9} />
  ) == 9
}

invariant candidates_belong_to_an_empty_cell(row: nat, col: nat, value: nat)
  where some(candidate(row, col, value))
{
  assert len(candidate(row, col, value)) == 1
  assert none(filled(row, col))
}

invariant solved_board_is_full() where some(board(solved: true)) {
  assert none(candidate())
}

invariant full_board_is_solved() where none(candidate()) {
  assert some(board(solved: true))
}

behaviour naked_single(row: nat, col: nat, band: nat, stack: nat, value: 1..=9)
  where some(empty(row, col, band, stack))
    and none(peer(row, col, band, stack, value))
    and len(for other in 1..=9 where none(peer(row, col, band, stack, value: other))) == 1
{
  click cell(row, col, band, stack)
  click key(value)
  assert some(filled(row, col, band, stack, value))
}

behaviour full_house_within_box(row: nat, col: nat, band: nat, stack: nat, value: 1..=9)
  where some(empty(row, col, band, stack))
    and len(empty(band, stack)) == 1
    and none(filled(band, stack, value))
{
  click cell(row, col, band, stack)
  click key(value)
  assert some(filled(row, col, band, stack, value))
}

behaviour full_house_within_row(row: nat, col: nat, band: nat, stack: nat, value: 1..=9)
  where some(empty(row, col, band, stack))
    and len(empty(row)) == 1
    and none(filled(row, value))
{
  click cell(row, col, band, stack)
  click key(value)
  assert some(filled(row, col, band, stack, value))
}

behaviour full_house_within_col(row: nat, col: nat, band: nat, stack: nat, value: 1..=9)
  where some(empty(row, col, band, stack))
    and len(empty(col)) == 1
    and none(filled(col, value))
{
  click cell(row, col, band, stack)
  click key(value)
  assert some(filled(row, col, band, stack, value))
}
