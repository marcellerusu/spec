enum Status { todo, in_progress, in_review, done }

pattern ticket(title: string) is
  <any role="listitem">{title}</any>

pattern column(status: Status) is
  <any role="list" data-status={status} />

pattern ticket_in(title: string, status: Status) is
  column(status) & <any>{ticket(title)}</any>

behaviour create(title: string) {
  type title <any role="textbox" />
  keypress .enter
  assert some(ticket_in(title, status: .todo))
}

behaviour move(title: string, status: Status)
  where some(ticket(title))
{
  drag ticket(title) to column(status)
  assert some(ticket_in(title, status))
  assert len(ticket(title)) == 1
}

behaviour move_one_of_two(title: string, other: string, from: Status, to: Status)
  where title != other
{
  create(title)
  create(title: other)
  move(title, status: from)
  move(title, status: to)
  assert some(ticket_in(title: other, status: .todo))
}
