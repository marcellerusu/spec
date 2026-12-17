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
  <dialog open>
    <form>{ticket(title, description, assignee, status)}</form>
  </dialog>

pattern input(name: Field) is
  <any role="textbox" data-field={name} />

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

behaviour open_form() {
  click <button>Create ticket</button>
  assert some(
    ticket_form(title: "", description: "", assignee: "", status: .todo)
  )
}

behaviour create(title: string, description: string, assignee: string) {
  open_form()
  type title input(name: .title)
  type description input(name: .description)
  type assignee input(name: .assignee)
  assert some(ticket_form(title, description, assignee, status: .todo))
  click <button type="submit">Create</button>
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
