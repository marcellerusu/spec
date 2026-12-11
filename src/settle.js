// Runs in the browser. Plain JS on purpose: its source is sent to the page as-is.
//
// Decides when the page has finished reacting to an action. A fixed quiet window
// is only a guess (too short misses a delayed update, too long wastes time), so
// instead this watches the work the action starts:
//   - timeouts (up to LONG_MS; longer ones, like a toast that hides after 5s,
//     aren't part of the reaction), fetches and XHRs scheduled after `arm`
//   - DOM mutations
// The page is settled once none of that work is pending and the DOM has had no
// mutations for `quiet` ms (two frames by default: enough for rendering that
// waits on a frame or a framework's scheduler).
//
// Installed once per window (it patches setTimeout, fetch and XHR), then used as
// arm → action → wait.
(() => {
  const KEY = Symbol.for('spec.settle')
  if (window[KEY]) return window[KEY]

  const LONG_MS = 1000
  const set = window.setTimeout.bind(window)
  const clear = window.clearTimeout.bind(window)

  let pending = null // work started since `arm`, or null when not armed
  let changed = () => {}
  const begin = (token) => pending?.add(token)
  const end = (token) => pending?.delete(token) && changed()

  window.setTimeout = function (f, ms, ...args) {
    const id = set(function () {
      try {
        return typeof f === 'function' ? f.apply(this, args) : (0, eval)(String(f))
      } finally {
        end(id)
      }
    }, ms)
    if ((Number(ms) || 0) <= LONG_MS) begin(id)
    return id
  }
  window.clearTimeout = function (id) {
    end(id)
    return clear(id)
  }

  if (window.fetch) {
    const fetch = window.fetch
    window.fetch = function (...args) {
      const token = {}
      begin(token)
      return fetch.apply(this, args).finally(() => end(token))
    }
  }

  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...args) {
    const token = {}
    begin(token)
    this.addEventListener('loadend', () => end(token))
    return send.apply(this, args)
  }

  let start = null
  return (window[KEY] = {
    // start tracking, before the action
    arm() {
      pending = new Set()
      let quiet, timer, limit, resolve
      const result = new Promise((r) => (resolve = r))
      const schedule = () => {
        if (quiet === undefined) return // the action hasn't finished yet
        clear(timer)
        if (!pending.size) timer = set(() => finish(), quiet)
      }
      const finish = (why) => {
        observer.disconnect()
        clear(timer)
        clear(limit)
        resolve(why)
        pending = null
        changed = () => {}
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      changed = schedule
      start = (q, timeout) => {
        quiet = q
        limit = set(() => finish(pending.size ? `still waiting on ${pending.size} timer(s) or request(s)` : 'kept changing'), timeout)
        schedule()
        return result
      }
    },
    // after the action: resolves to undefined once settled, or to why it didn't within `timeout` ms
    wait: (quiet, timeout) => start(quiet, timeout),
  })
})()
