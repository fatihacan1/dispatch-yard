// The YAML editor of the page, and what changes between two texts. The editor itself is loaded when the first one opens.
import { html, useState, useEffect, useRef, Wait } from '/lib.js'

let lib
export function Editor({ value, readonly, label = 'YAML', onChange }) {
  const box = useRef(), view = useRef(), told = useRef(onChange), now = useRef(value), sent = useRef(new Set()), [state, set] = useState('wait')
  told.current = onChange; now.current = value
  useEffect(() => {
    let gone = false
    ;(lib ||= import('/vendor/editor.js')).then(({ editor }) => { if (gone) return; view.current = editor(box.current, { value: now.current, readonly, label, onChange: (t) => { sent.current.add(t); told.current?.(t) } }); set('') }, () => { lib = null; set('bad') })
    return () => { gone = true; view.current?.destroy(); view.current = null }
  }, [readonly])
  // Only a text from outside goes into the editor. One it sent itself may come back late, after the next key was pressed.
  useEffect(() => { const v = view.current; if (!v) return; if (v.state.doc.toString() === value) sent.current.clear(); else if (!sent.current.has(value)) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } }) }, [value])
  return html`<div class="editor">${state === 'wait' ? html`<${Wait}>Opening<//>` : state === 'bad' && html`<p class="why">The editor could not be loaded.</p>`}<div class="paper" ref=${box}></div></div>`
}

/** The lines that differ, with two lines around them. Good enough for an edit by hand. */
export function Diff({ from, to }) {
  const a = from.split('\n'), b = to.split('\n'), all = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && a[i] === b[j]) { all.push([' ', a[i]]); i++; j++; continue }
    let step = 1, x = a.length, y = b.length
    search: for (; step <= a.length - i + b.length - j; step++) for (let k = 0; k <= step; k++) if (i + k < a.length && j + step - k < b.length && a[i + k] === b[j + step - k]) { x = i + k; y = j + step - k; break search }
    while (i < x) all.push(['-', a[i++]])
    while (j < y) all.push(['+', b[j++]])
  }
  if (all.every(([t]) => t === ' ')) return html`<p class="aside">Nothing differs.</p>`
  const near = (n) => all.slice(Math.max(0, n - 2), n + 3).some(([t]) => t !== ' ')
  return html`<div class="diff" role="region" aria-label="What changes" tabindex="0">${all.map(([t, line], n) => t === '-' ? html`<del>- ${line}</del>` : t === '+' ? html`<ins>+ ${line}</ins>` : near(n) ? html`<span>${'  ' + line}</span>` : n && near(n - 1) ? html`<hr />` : '')}</div>`
}
