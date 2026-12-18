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

behaviour add_item(text: string)
  where none(item(desc: text, _, _))
{
  type text textbox()
  keypress .enter
  assert some(item(desc: text, checked: false, _))
}

behaviour toggle_item(desc: string, checked: bool)
  where some(item(desc, checked, hidden: false))
{
  click item(desc, _, _)
  assert none(item(desc, checked, _))
  assert some(item(desc, _, _))
}

behaviour apply_filter(kind: Filter) {
  pick item(desc, checked, _) in all(item(_, _, _))
  click filter(kind, _)
  assert some(filter(kind, active: true))
  assert some(item(desc, checked, _))
}
