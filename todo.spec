enum Filter { all, done, todo }

pattern textbox() is <any role="textbox" />

pattern item(desc: string, checked: bool, hidden: bool) is
  <any role="listitem" aria-hidden={hidden}>
    <any>{desc}</any>
    <any role="checkbox" aria-checked={checked} />
  </any>

pattern filter(kind: Filter, active: bool) is
  <any role="radio" data-kind={kind} aria-checked={active} />

invariant desc_is_unique(desc: string)
  where some(item(desc, _, _))
{
  assert len(item(desc, _, _)) == 1
}

invariant filters_are_one_radiogroup() {
  assert some(
    <any role="radiogroup">
      {filter(kind: .all, _)}
      {filter(kind: .todo, _)}
      {filter(kind: .done, _)}
    </any>
  )
}

invariant exactly_one_filter_active() {
  assert len(filter(_, active: true)) == 1
}

invariant filter_decides_whats_hidden(kind: Filter)
  where some(filter(kind, active: true))
{
  for item(_, checked, hidden) in all(item(_, _, _)) {
    match kind {
      .all { assert hidden == false }
      .todo { assert hidden == checked }
      .done { assert hidden != checked }
    }
  }
}

behaviour add_item(text: string) {
  type text textbox()
  keypress .enter
  assert some(item(desc: text, _, hidden: false))
}

behaviour check_item(desc: string)
  where some(item(desc, checked: false, hidden: false))
{
  click item(desc, _, _)
  assert some(item(desc, checked: true, _))
}

behaviour check_new_item(text: string) {
  add_item(text)
  check_item(desc: text)
}

behaviour check_item_under_todo(text: string) {
  add_item(text)
  click filter(kind: .todo, _)
  check_item(desc: text)
  assert some(item(desc: text, checked: true, hidden: true))
}

behaviour uncheck_item_under_done(text: string) {
  check_new_item(text)
  click filter(kind: .done, _)
  click item(desc: text, _, _)
  assert some(item(desc: text, checked: false, hidden: true))
}

behaviour apply_filter(kind: Filter) {
  click filter(kind, _)
  assert some(filter(kind, active: true))
}

behaviour switch_filter(from: Filter, to: Filter) {
  check_new_item(text: "done")
  add_item(text: "todo")
  apply_filter(kind: from)
  apply_filter(kind: to)
  assert len(item(_, _, _)) == 2
}
