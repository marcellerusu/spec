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
  <any role="listitem">
    {ticket(title, description, assignee, status)}
  </any>

pattern ticket_form(
  title: string,
  description: string,
  assignee: string,
  status: Status
) is
  <form>{ticket(title, description, assignee, status)}</form>

pattern input(name: Field) is
  <any role="textbox" data-field={name} />

pattern assignee_input is
  <any role="combobox" data-field="assignee" />

pattern option(assignee: string) is
  <any role="option">{assignee}</any>

pattern filter(assignee: string, active: bool) is
  <button aria-pressed={active}>{assignee}</button>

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

invariant status_matches_column(column: Status, status: Status)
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

behaviour open_form() {
  click <button>Create ticket</button>
  within <dialog open /> {
    assert some(
      ticket_form(title: "", description: "", assignee: "", status: .todo)
    )
  }
}

behaviour create(title: string, description: string, assignee: string) {
  open_form()
  within <dialog open /> {
    type title input(name: .title)
    type description input(name: .description)
    type assignee assignee_input()
    assert some(ticket_form(title, description, assignee, status: .todo))
    click <button type="submit">Create</button>
  }
  assert none(<dialog open />)
  assert some(
    card_in(column: .todo, title, description, assignee, status: .todo)
  )
}

behaviour move(
  title: string,
  description: string,
  assignee: string,
  from: Status,
  to: Status
) where some(card(title, description, assignee, status: from)) {
  drag card(title, description, assignee, status: from) to column(status: to)
  assert some(card_in(column: to, title, description, assignee, status: to))
  assert len(card(title, description, assignee, _)) == 1
}

behaviour move_one_of_two(
  title: string,
  other: string,
  description: string,
  assignee: string,
  from: Status,
  to: Status
) where title != other {
  create(title, description, assignee)
  create(title: other, description, assignee)
  move(title, description, assignee, from: .todo, to: from)
  move(title, description, assignee, from, to)
  assert some(
    card_in(column: .todo, title: other, description, assignee, status: .todo)
  )
}

behaviour pick_assignee(assignee: string)
  where some(filter(assignee, _))
{
  open_form()
  click assignee_input()
  assert len(option(_)) == len(filter(_, _))
  click option(assignee)
  within <dialog open /> {
    assert some(
      ticket_form(title: "", description: "", assignee, status: .todo)
    )
  }
}

behaviour pick_one_of_two(
  title: string,
  description: string,
  assignee: string,
  other: string
) where assignee != other {
  create(title, description, assignee)
  create(title, description, assignee)
  create(title, description, assignee: other)
  pick_assignee(assignee)
}

behaviour filter_by(assignee: string)
  where some(filter(assignee, active: false))
{
  click filter(assignee, _)
  assert some(filter(assignee, active: true))
}

behaviour unfilter_by(assignee: string)
  where some(filter(assignee, active: true))
{
  click filter(assignee, _)
  assert some(filter(assignee, active: false))
}

behaviour filter_by_two(
  title: string,
  description: string,
  assignee: string,
  other: string
) where assignee != other {
  create(title, description, assignee)
  create(title, description, assignee: other)
  filter_by(assignee)
  assert some(card(title, description, assignee, _))
  filter_by(assignee: other)
  assert some(card(title, description, assignee, _))
  assert some(card(title, description, assignee: other, _))
  unfilter_by(assignee)
  assert some(card(title, description, assignee: other, _))
  unfilter_by(assignee: other)
  assert some(card(title, description, assignee, _))
  assert some(card(title, description, assignee: other, _))
}

behaviour create_while_filtered(
  title: string,
  description: string,
  assignee: string,
  other: string
) where assignee != other {
  create(title, description, assignee)
  filter_by(assignee)
  create(title, description, assignee: other)
  assert some(filter(assignee, active: true))
}
