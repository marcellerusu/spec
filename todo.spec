pattern new_item() is <any role="textbox" />

pattern item(desc: string, checked: bool) is
  <any role="listitem">
    <any>{desc}</any>
    <any role="checkbox" aria-checked={checked} />
  </any>

invariant desc_is_unique(desc: string)
  where some(item(desc, _))
{
  assert len(item(desc, _)) == 1
}

behaviour add_item(text: string) {
  type text new_item()
  keypress .enter
  assert some(item(desc: text, _))
}

behaviour check_item(desc: string)
  where some(item(desc, checked: false))
{
  click item(desc, _)
  assert some(item(desc, checked: true)) 
}

behaviour check_new_item(text: string) {
  add_item(text)
  check_item(desc: text)
}
