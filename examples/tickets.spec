enum Status { todo, in_progress, in_review, done }

enum Field { title, description, assignee }

pattern field(name: Field, value: string) is
  <any data-field={name}>{value}</any>

pattern ticket(
  title: string,
  description: string,
  assignee: string,
  status: Status
) is
  <any data-status={status}>
    {field(name: .title, value: title)}
    {field(name: .description, value: description)}
    {field(name: .assignee, value: assignee)}
  </any>

pattern card(
  title: string,
  description: string,
  assignee: string,
  status: Status
) is
  <any role="listitem">{ticket(title, description, assignee, status)}</any>

pattern column(status: Status) is
  <any role="list" data-status={status} />

pattern card_in(
  column: Status,
  title: string,
  description: string,
  assignee: string,
  status: Status
) is
  column(status: column)
    & <any>{card(title, description, assignee, status)}</any>

pattern input(name: Field) is
  <any role="textbox" data-field={name} />

pattern assignee_input is
  <any role="combobox" data-field="assignee" />

pattern option(assignee: string) is
  <any role="option">{assignee}</any>

pattern filter(assignee: string, active: bool) is
  <button aria-pressed={active}>{assignee}</button>

invariant cards_are_in_their_column(column: Status, status: Status)
  where some(card_in(column, _, _, _, status))
{
  assert status == column
}

invariant one_filter_per_assignee(assignee: string)
  where some(card(_, _, assignee, _))
{
  assert len(filter(assignee, _)) == 1
}

invariant only_active_assignees_are_shown(assignee: string)
  where some(card(_, _, assignee, _))
    and some(filter(_, active: true))
{
  assert some(filter(assignee, active: true))
}

invariant active_filters_show_their_cards(assignee: string)
  where some(filter(assignee, active: true))
{
  assert some(card(_, _, assignee, _))
}

invariant no_active_filter_shows_every_card(assignee: string)
  where some(filter(assignee, active: false))
    and none(filter(_, active: true))
{
  assert some(card(_, _, assignee, _))
}

behaviour create(title: string, description: string, assignee: string) {
  click <button>Create ticket</button>
  within <dialog open /> {
    assert some(
      <form>{ticket(title: "", description: "", assignee: "", status: .todo)}</form>
    )
    type title input(name: .title)
    type description input(name: .description)
    type assignee assignee_input()
    click <button type="submit">Create</button>
  }
  assert none(<dialog open />)
  assert some(
    card_in(column: .todo, title, description, assignee, status: .todo)
  )
}

behaviour create_for_existing(
  title: string,
  description: string,
  assignee: string
) where some(filter(assignee, _)) {
  pick filter(assignee: other, active) in all(filter(_, _))
    where other != assignee
  click <button>Create ticket</button>
  within <dialog open /> {
    type title input(name: .title)
    type description input(name: .description)
  }
  click assignee_input()
  assert len(option(_)) == len(filter(_, _))
  click option(assignee)
  within <dialog open /> {
    click <button type="submit">Create</button>
  }
  assert some(
    card_in(column: .todo, title, description, assignee, status: .todo)
  )
  assert some(filter(assignee: other, active))
}

behaviour move(title: string, from: Status, to: Status)
  where some(card(title, _, _, status: from))
    and len(card(title, _, _, _)) == 1
{
  pick card(title: other, _, _, status) in all(card(_, _, _, _))
    where other != title
  drag card(title, _, _, _) to column(status: to)
  assert some(card_in(column: to, title, _, _, status: to))
  assert len(card(title, _, _, _)) == 1
  assert some(card(title: other, _, _, status))
}

behaviour toggle_filter(assignee: string, active: bool)
  where some(filter(assignee, active))
{
  pick filter(assignee: other, active: other_active) in all(filter(_, _))
    where other != assignee
  click filter(assignee, _)
  assert none(filter(assignee, active))
  assert len(filter(assignee, _)) == 1
  assert some(filter(assignee: other, active: other_active))
}
