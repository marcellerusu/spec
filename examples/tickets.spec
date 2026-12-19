enum Status { todo, in_progress, in_review, done }

enum Field { title, description, assignee }

pattern field(name: Field, value: string) is
  <any data-field={name}>{value}</any>

pattern card(
  title: string,
  description: string,
  assignee: string,
  status: Status
) is
  <any role="listitem">
    <any data-status={status}>
      {field(name: .title, value: title)}
      {field(name: .description, value: description)}
      {field(name: .assignee, value: assignee)}
    </any>
  </any>

pattern column(status: Status) is
  <any role="list" data-status={status} />

pattern card_in(title: string, column: Status) is
  column(status: column) & <any>{card(title)}</any>

pattern input(name: Field) is
  <any role="textbox" data-field={name} />

pattern assignee_input is
  <any role="combobox" data-field="assignee" />

pattern option(assignee: string) is
  <any role="option">{assignee}</any>

pattern filter(assignee: string, active: bool) is
  <button aria-pressed={active}>{assignee}</button>

invariant cards_are_in_their_column(title: string, status: Status)
  where some(card(title, status))
{
  assert some(card_in(title, column: status))
}

invariant card_titles_are_unique(title: string)
  where some(card(title))
{
  assert len(card(title)) == 1
}

invariant one_filter_per_assignee(assignee: string)
  where some(card(assignee))
{
  assert len(filter(assignee)) == 1
}

invariant only_active_assignees_are_shown(assignee: string)
  where some(card(assignee))
    and some(filter(active: true))
{
  assert some(filter(assignee, active: true))
}

invariant active_filters_show_their_cards(assignee: string)
  where some(filter(assignee, active: true))
{
  assert some(card(assignee))
}

invariant no_active_filter_shows_every_card(assignee: string)
  where some(filter(assignee, active: false))
    and none(filter(active: true))
{
  assert some(card(assignee))
}

behaviour create(title: string, description: string, assignee: string) {
  click <button>Create ticket</button>
  within <dialog open /> {
    for field(value) in all(field()) {
      assert value == ""
    }
    type title input(name: .title)
    type description input(name: .description)
    type assignee assignee_input()
    click <button type="submit">Create</button>
  }
  assert none(<dialog open />)
  assert some(card(title, description, assignee, status: .todo))
}

behaviour create_for_existing(
  title: string,
  description: string,
  assignee: string
) where some(filter(assignee)) {
  click <button>Create ticket</button>
  within <dialog open /> {
    type title input(name: .title)
    type description input(name: .description)
    click assignee_input()
    click option(assignee)
    click <button type="submit">Create</button>
  }
  assert some(card(title, description, assignee, status: .todo))
}

behaviour move(title: string, to: Status)
  where some(card(title))
{
  drag card(title) to column(status: to)
  assert some(card(title, status: to))
}

behaviour toggle_filter(assignee: string, active: bool)
  where some(filter(assignee, active))
{
  click filter(assignee)
  assert none(filter(assignee, active))
}
