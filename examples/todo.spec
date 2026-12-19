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
  where some(item(desc))
{
  assert len(item(desc)) == 1
}

invariant filters_are_one_radiogroup() {
  assert some(
    <any role="radiogroup">
      {filter(kind: .all)}
      {filter(kind: .todo)}
      {filter(kind: .done)}
    </any>
  )
}

invariant exactly_one_filter_active() {
  assert len(filter(active: true)) == 1
}

invariant filter_decides_whats_hidden(kind: Filter)
  where some(filter(kind, active: true))
{
  for item(checked, hidden) in all(item()) {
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
  assert some(item(desc: text, checked: false))
}

behaviour toggle_item(desc: string, checked: bool)
  where some(item(desc, checked, hidden: false))
{
  click item(desc)
  assert none(item(desc, checked))
  assert some(item(desc))
}

behaviour apply_filter(kind: Filter) {
  click filter(kind)
  assert some(filter(kind, active: true))
}
