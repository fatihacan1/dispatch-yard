// One app, close up: its line from top to bottom, its logs, a shell, its settings, versions and YAML.
import { html, useState, useEffect, useRef, api, query, link, color, tech, Logo, Icon, Copy, Command, Hold, Wait, Note, reason, STATE, bytes, cores, ago, count, kubectl, obj, API, demoLogs } from '/lib.js'
import { stations, Ring, Branch, url, title } from '/map.js'

const VIEWS = [['', 'Overview'], ['logs', 'Logs'], ['shell', 'Shell'], ['settings', 'Settings'], ['versions', 'Versions'], ['yaml', 'YAML']]

/** Tabs with one underline that travels: the front edge leaves first. motion-source: micro-02 */
export function Tabs({ list, at, onPick, label }) {
  const box = useRef(), bar = useRef(), was = useRef(0)
  const place = () => {
    const t = box.current?.querySelector('[aria-selected=true]'); if (!t) return
    const i = list.findIndex(([k]) => k === at)
    bar.current.className = i >= was.current ? 'right' : 'left'; was.current = i
    bar.current.style.left = t.offsetLeft + 'px'; bar.current.style.right = box.current.scrollWidth - t.offsetLeft - t.offsetWidth + 'px'
    t.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  useEffect(place, [at, list.length])
  useEffect(() => { addEventListener('resize', place); document.fonts?.ready.then(place); return () => removeEventListener('resize', place) }, [at])
  const key = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const i = (list.findIndex(([k]) => k === at) + d + list.length) % list.length; onPick(list[i][0]); box.current.querySelectorAll('button')[i].focus() }
  return html`<div class="tabs" role="tablist" aria-label=${label} ref=${box} onKeyDown=${key}>${list.map(([k, w]) => html`<button key=${k} role="tab" aria-selected=${k === at} tabindex=${k === at ? 0 : -1} onClick=${() => onPick(k)}>${w}</button>`)}<i ref=${bar}></i></div>`
}

/** Every change first says what it will do and which command it is. */
function Ask({ c, ask, close, refresh }) {
  const [busy, set] = useState(false), [error, fail] = useState('')
  const run = async () => { set(true); fail(''); try { await ask.run(); await refresh(); close() } catch (e) { fail(e.message); set(false) } }
  const unlock = async () => { set(true); try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: true }); await refresh() } catch (e) { fail(e.message) } set(false) }
  return html`<div class="ask" role="group" aria-label=${ask.title}>
    <h3>${ask.title}</h3><p>${ask.text}</p>${ask.command && html`<${Command} text=${ask.command} />`}
    ${error && html`<p class="why" role="alert">${error}</p>`}
    <div class="row">${!c.unlocked ? html`<button class="main" disabled=${busy} onClick=${unlock}>Unlock ${c.name}</button>` : ask.hold ? html`<${Hold} busy=${busy} onDone=${run}>${busy ? 'Working' : 'Hold to ' + ask.hold}<//>` : html`<button class="main" disabled=${busy} onClick=${run}>${busy ? 'Working' : ask.yes}</button>`}
      <button class="text" onClick=${close}>Cancel</button></div>
    ${!c.unlocked && html`<p class="aside">The cluster is locked, so nothing can be changed by accident.</p>`}
  </div>`
}

function Actions({ c, l, refresh, setAsk }) {
  const at = { kind: l.kind, ns: l.ns, name: l.name }
  const act = (verb, more) => () => api(`/c/${c.id}/act`, 'POST', { verb, ...at, ...more })
  const scale = (n) => setAsk({ title: n === 0 ? `Switch ${l.name} off?` : `Run ${count(n, 'copy', 'copies')} of ${l.name}?`, text: n === 0 ? 'All copies stop. Its address gives an error until you switch it on again. The disk stays.' : `It runs ${l.want} now.${l.scaler ? ` An autoscaler (${l.scaler.min} to ${l.scaler.max}) may change this again.` : ''}`, command: kubectl(c, 'scale', obj(l), `--replicas=${n}`, '-n', l.ns), yes: n === 0 ? 'Switch off' : 'Change', run: act('scale', { replicas: n }) })
  if (!['Deployment', 'StatefulSet', 'DaemonSet'].includes(l.kind)) return null
  return html`<div class="actions">
    <button class="plainbtn" onClick=${() => setAsk({ title: `Restart ${l.name}?`, text: l.want > 1 ? 'New copies start one after another, so it stays reachable.' : 'It has one copy, so it may be gone for a few seconds.', command: kubectl(c, 'rollout', 'restart', obj(l), '-n', l.ns), yes: 'Restart', run: act('restart') })}>Restart</button>
    ${l.kind !== 'DaemonSet' && html`<div class="stepper" role="group" aria-label="Copies"><button aria-label="One copy less" disabled=${l.want < 1} onClick=${() => scale(l.want - 1)}><${Icon} name="minus" size="18" /></button><span><b>${l.want}</b> ${l.want === 1 ? 'copy' : 'copies'}</span><button aria-label="One copy more" onClick=${() => scale(l.want + 1)}><${Icon} name="plus" size="18" /></button></div>`}
  </div>`
}

function Route({ c, l, refresh, setAsk }) {
  const st = stations(l)
  const TITLE = { address: ['Ingress', 'web address'], service: ['Service', 'name and port inside the cluster'], pods: ['Pods', 'running copies'], disk: ['Volume', 'disk'] }
  return html`<ol class="route">${st.map((s, i) => html`<li key=${s.kind} class=${(i < st.length - 1 ? 'on' : '') + (st[i + 1]?.bad ? ' cut' : '')} style=${{ '--i': i }}>
    <${Ring} s=${{ ...s, pods: [] }} l=${l} />
    <div><h3>${TITLE[s.kind][0]} <span>${TITLE[s.kind][1]}</span></h3>
    ${s.bad && html`<p class="why">${s.bad}</p>`}
    ${s.kind === 'address' && html`${s.doors.map((d) => html`<p class="item">${d.host ? html`<a href=${url(d)} target="_blank" rel="noreferrer">${d.host}${d.path === '/' ? '' : d.path}</a>` : html`<b>Every address</b>`}<small>${d.tls ? 'Encrypted' : 'Not encrypted'}, ${d.via} ${d.name}</small></p>`)}${s.open.map((o) => html`<p class="item"><b>${o.ip}:${o.port}</b><small>Public port of the load balancer</small></p>`)}`}
    ${s.kind === 'service' && html`${s.services.map((v) => html`<p class="item"><b>${v.name}</b><small>${v.ports.map((p) => `${p.port}${p.target && p.target !== p.port ? ' to ' + p.target : ''}${p.node ? ', machine port ' + p.node : ''}`).join('; ') || 'No port'}${v.type && v.type !== 'ClusterIP' ? ', ' + v.type : ''}</small></p>`)}${l.state !== 'dead' && html`<${Branch} c=${c} l=${l} refresh=${refresh} />`}`}
    ${s.kind === 'pods' && (l.pods.length ? l.pods.map((p) => html`<div class="pod" key=${p.name}><p class="item"><b>${p.name}</b><small class=${p.reason ? 'bad' : ''}>${p.reason ? reason(p.reason) : p.ready ? 'Ready' : p.phase}${p.restarts ? `, restarted ${count(p.restarts, 'time')}` : ''}, ${ago(p.created)} old</small>
        ${p.message && html`<small class="msg">${p.message}</small>`}
        ${p.mem != null && html`<small>${cores(p.cpu)} CPU, ${bytes(p.mem)}${p.memLimit ? ` of ${bytes(p.memLimit)}` : ''} memory${p.node ? ', on ' + p.node : ''}</small>`}</p>
        <button class="text" onClick=${() => setAsk({ title: 'Delete this copy?', text: l.kind === 'Pod' ? 'Nothing starts it again: this pod stands alone.' : 'Kubernetes starts a fresh one in its place right away.', command: kubectl(c, 'delete', 'pod', p.name, '-n', l.ns), hold: 'delete', run: () => api(`/c/${c.id}/act`, 'POST', { verb: 'delete', kind: 'Pod', ns: l.ns, name: p.name }) })}>Replace</button></div>`) : html`<p class="item"><small>None is running.</small></p>`)}
    ${s.kind === 'disk' && s.disks.map((d) => html`<div class="item"><b>${d.name}</b><small>${bytes(d.size)}${d.used != null ? `, ${bytes(d.used)} used` : ''}${d.class ? ', ' + d.class : ''}${d.status && d.status !== 'Bound' ? ', ' + d.status : ''}</small>${d.used != null && html`<${Meter} used=${d.used} size=${d.size} />`}</div>`)}
    </div></li>`)}</ol>
    ${l.images.length > 0 && html`<p class="aside images">${l.images.map((i) => html`<code>${i}</code>`)}</p>`}`
}
export const Meter = ({ used, size }) => { const p = size ? Math.min(100, used / size * 100) : 0; return html`<span class=${'meter' + (p > 85 ? ' high' : '')} role="img" aria-label=${Math.round(p) + '% used'}><i style=${{ transform: `scaleX(${p / 100})` }}></i></span>` }

export function Logs({ c, ns, pods, cmd }) {
  const box = useRef(), lines = useRef([]), needle = useRef('')
  const [pod, pick] = useState('*'), [container, choose] = useState(''), [previous, back] = useState(false), [state, set] = useState('Connecting'), [follow, setFollow] = useState(true), [find, search] = useState('')
  const stick = useRef(true)
  const many = pod === '*' && pods.length > 1
  const chosen = pod === '*' ? pods[0] : pods.find((p) => p.name === pod) || pods[0]
  const names = chosen?.containers || []
  const inside = container || (names.length > 1 ? names[0] : '')
  const which = (pod === '*' ? pods.map((p) => p.name) : [pod]).join(',')
  const add = (e) => {
    const el = document.createElement('div'), m = /^(\S+Z) ?([\s\S]*)$/.exec(e.line || ''), text = e.error || (m ? m[2] : e.line)
    const t = document.createElement('time'); t.textContent = m ? new Date(m[1]).toLocaleTimeString([], { hour12: false }) : ''
    el.append(t)
    if (many) { const p = document.createElement('i'); p.textContent = e.pod.split('-').pop(); p.style.color = `var(--l${pods.findIndex((x) => x.name === e.pod) % 8})`; el.append(p) }
    const s = document.createElement('span'); s.textContent = text.replace(/\x1b\[[0-9;]*m/g, ''); el.append(s)
    if (e.error || /\b(error|fatal|panic|exception|refused|failed)\b/i.test(text)) el.className = 'bad'; else if (/\bwarn(ing)?\b/i.test(text)) el.className = 'warn'
    el.hidden = needle.current && !text.toLowerCase().includes(needle.current)
    return el
  }
  useEffect(() => {
    if (!which) return
    box.current.replaceChildren(); set('Connecting'); let wait = [], frame = 0
    const flush = () => { frame = 0; const f = document.createDocumentFragment(); wait.forEach((e) => f.append(add(e))); wait = []; const b = box.current; if (!b) return; b.append(f); while (b.childElementCount > 4000) b.firstChild.remove(); if (stick.current) b.scrollTop = b.scrollHeight }
    const es = c.id === 'demo' ? demoLogs(which.split(',')) : new EventSource(`/api/c/${c.id}/logs?` + query({ ns, pods: which, container: inside, previous: previous || '' }))
    es.onopen = () => set('Live')
    es.onmessage = (e) => { wait.push(JSON.parse(e.data)); if (!frame) frame = requestAnimationFrame(flush) }
    es.addEventListener('end', () => { es.close(); set('Ended') })
    es.onerror = () => { if (es.readyState === 2) set('Not connected') }
    return () => { es.close(); cancelAnimationFrame(frame) }
  }, [c.id, which, inside, previous])
  useEffect(() => { needle.current = find.toLowerCase(); for (const el of box.current?.children || []) el.hidden = needle.current && !el.lastChild.textContent.toLowerCase().includes(needle.current) }, [find])
  const scrolled = () => { const b = box.current; const at = b.scrollHeight - b.scrollTop - b.clientHeight < 30; stick.current = at; setFollow(at) }
  if (!pods.length) return html`<${Note} title="No logs">No copy is running, so nobody writes.<//>`
  return html`<div class="logs">
    <div class="bar"><label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Only lines with" value=${find} onInput=${(e) => search(e.target.value)} aria-label="Filter the logs" /></label>
      ${pods.length > 1 && html`<select aria-label="Copy" value=${pod} onChange=${(e) => pick(e.target.value)}><option value="*">All copies</option>${pods.map((p) => html`<option value=${p.name}>${p.name}</option>`)}</select>`}
      ${names.length > 1 && html`<select aria-label="Container" value=${inside} onChange=${(e) => choose(e.target.value)}>${names.map((n) => html`<option key=${n} value=${n} selected=${n === inside}>${n}</option>`)}</select>`}
      ${(previous || pods.some((p) => p.restarts)) && html`<label class="switch"><input type="checkbox" checked=${previous} onChange=${() => back(!previous)} /><i></i><span>Before the crash</span></label>`}</div>
    <div class="sheet"><div class="out" ref=${box} onScroll=${scrolled} tabindex="0" role="log" aria-label="Logs"></div>
      ${!follow && html`<button class="main float" onClick=${() => { stick.current = true; box.current.scrollTop = box.current.scrollHeight }}>Back to the newest</button>`}</div>
    <p class="aside" role="status">${state}</p>
    <${Command} text=${cmd || kubectl(c, 'logs', chosen.name, '-n', ns, ...(inside ? ['-c', inside] : []), previous ? '--previous' : '-f')} />
  </div>`
}

let term // loaded when the first shell opens
const loadTerm = () => term ||= new Promise((ok, no) => {
  const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/vendor/xterm.css' }); document.head.append(css)
  const js = (src) => new Promise((a, b) => document.head.append(Object.assign(document.createElement('script'), { src, onload: a, onerror: b })))
  js('/vendor/xterm.js').then(() => js('/vendor/fit.js')).then(() => ok([window.Terminal, window.FitAddon.FitAddon]), no)
})
function Shell({ c, l, refresh }) {
  const box = useRef(), pods = l.pods.filter((p) => p.phase === 'Running')
  const [pod, pick] = useState(''), [n, again] = useState(0)
  const on = pods.find((p) => p.name === pod) || pods[0]
  useEffect(() => {
    if (!on || !c.unlocked) return
    let t, ws, watch, gone = false
    loadTerm().then(([Terminal, Fit]) => {
      if (gone) return
      t = new Terminal({ fontFamily: 'Spline Sans Mono, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0B0D12', foreground: '#E9ECF1' } })
      const fit = new Fit(); t.loadAddon(fit); t.open(box.current); fit.fit(); t.focus()
      ws = new WebSocket(`ws://${location.host}/api/c/${c.id}/shell?` + query({ ns: l.ns, pod: on.name, container: on.containers[0] })); ws.binaryType = 'arraybuffer'
      const size = () => { fit.fit(); if (ws.readyState === 1) ws.send(`${t.cols}x${t.rows}`) }
      ws.onopen = size; ws.onmessage = (e) => t.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data)); ws.onclose = () => t.write('\r\nDisconnected.\r\n')
      const enc = new TextEncoder(); t.onData((d) => ws.readyState === 1 && ws.send(enc.encode(d)))
      watch = new ResizeObserver(size); watch.observe(box.current)
    })
    return () => { gone = true; watch?.disconnect(); ws?.close(); t?.dispose() }
  }, [on?.name, c.unlocked, n])
  if (c.id === 'demo') return html`<${Note} title="No shell">The example is not a real cluster, so there is nothing to go into.<//>`
  if (!on) return html`<${Note} title="No shell">No copy is running to go into.<//>`
  if (!c.unlocked) return html`<div class="note"><h3>${c.name} is locked</h3><p>A shell can change things inside the app, so it needs an unlocked cluster.</p><button class="main" onClick=${async () => { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: true }); refresh() }}>Unlock ${c.name}</button></div>`
  return html`<div class="shell"><div class="bar">${pods.length > 1 && html`<select aria-label="Copy" value=${on.name} onChange=${(e) => pick(e.target.value)}>${pods.map((p) => html`<option key=${p.name} value=${p.name} selected=${p.name === on.name}>${p.name}</option>`)}</select>`}<button class="text" onClick=${() => again(n + 1)}>Start again</button></div>
    <div class="term" ref=${box}></div><${Command} text=${kubectl(c, 'exec', '-it', on.name, '-n', l.ns, '--', 'sh')} /></div>`
}

function Settings({ c, l }) {
  const [got, set] = useState({}), [shown, show] = useState({})
  useEffect(() => { l.config.forEach((f) => api(`/c/${c.id}/config?` + query({ kind: f.kind, ns: l.ns, name: f.name })).then((d) => set((g) => ({ ...g, [f.kind + f.name]: d })), (e) => set((g) => ({ ...g, [f.kind + f.name]: { error: e.message, keys: [] } })))) }, [l.id])
  if (!l.config.length) return html`<${Note} title="No settings">This app reads no ConfigMap and no Secret.<//>`
  const reveal = async (f, key) => { const id = f.name + key; if (shown[id] != null) return show((s) => ({ ...s, [id]: null })); const r = await api(`/c/${c.id}/reveal`, 'POST', { ns: l.ns, name: f.name, key }).catch((e) => ({ value: e.message })); show((s) => ({ ...s, [id]: r.value })) }
  return l.config.map((f) => { const d = got[f.kind + f.name]; return html`<section class="config" key=${f.kind + f.name}><h3>${f.name} <span>${f.kind}</span></h3>
    ${!d ? html`<${Wait}>Reading<//>` : d.error ? html`<p class="why">${d.error}</p>` : html`<dl>${d.keys.map((k) => { const open = shown[f.name + k.key]; return html`<dt>${k.key}</dt><dd>${f.kind === 'Secret' ? html`${open != null ? html`<code>${open}</code><${Copy} text=${open} />` : html`<span class="aside">${count(k.size, 'character')}, hidden</span>`}<button class="text" onClick=${() => reveal(f, k.key)}>${open != null ? 'Hide' : 'Show'}</button>` : html`<code>${k.value}</code>`}</dd>` })}</dl>`}</section>` })
}

function Versions({ c, l, setAsk }) {
  const [list, set] = useState(null), [error, fail] = useState('')
  useEffect(() => { if (l.kind === 'Deployment') api(`/c/${c.id}/history?` + query({ ns: l.ns, name: l.name })).then(set, (e) => fail(e.message)) }, [l.id, l.ready])
  if (l.kind !== 'Deployment') return html`<${Note} title="No versions">Kubernetes keeps earlier versions only for deployments. This is a ${l.kind}.<//>`
  if (error) return html`<p class="why">${error}</p>`
  if (!list) return html`<${Wait}>Reading<//>`
  return html`<ul class="versions">${list.map((v, i) => html`<li key=${v.revision}><b class="num">${v.revision}</b><span>${v.images.map((x) => html`<code>${x}</code>`)}<small>${ago(v.created)} ago${i === 0 ? ', in use' : ''}</small></span>
    ${i > 0 && html`<button class="text" onClick=${() => setAsk({ title: `Go back to version ${v.revision}?`, text: 'The app starts with the image and the settings it had then. ConfigMaps, Secrets and the data on its disk do not go back.', command: kubectl(c, 'rollout', 'undo', obj(l), `--to-revision=${v.revision}`, '-n', l.ns), yes: 'Go back', run: () => api(`/c/${c.id}/act`, 'POST', { verb: 'undo', kind: l.kind, ns: l.ns, name: l.name, revision: v.revision }) })}>Go back</button>`}</li>`)}</ul>`
}

/** The lines that differ, after what is the same at both ends of every change. Good enough for an edit by hand. */
function Diff({ from, to }) {
  const a = from.split('\n'), b = to.split('\n'), out = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && a[i] === b[j]) { i++; j++; continue }
    let step = 1, x = a.length, y = b.length
    search: for (; step <= a.length - i + b.length - j; step++) for (let k = 0; k <= step; k++) if (i + k < a.length && j + step - k < b.length && a[i + k] === b[j + step - k]) { x = i + k; y = j + step - k; break search }
    while (i < x) out.push(html`<del>- ${a[i++]}</del>`)
    while (j < y) out.push(html`<ins>+ ${b[j++]}</ins>`)
  }
  return html`<div class="diff" role="region" aria-label="What changes" tabindex="0">${out}</div>`
}

export function Yaml({ c, at, refresh }) {
  const q = query(at)
  const [d, set] = useState(null), [text, edit] = useState(''), [say, tell] = useState(''), [busy, work] = useState(false), [look, review] = useState(false)
  const load = () => api(`/c/${c.id}/yaml?${q}`).then((d) => { set(d); edit(d.yaml) }, (e) => set({ error: e.message }))
  useEffect(() => { set(null); tell(''); load() }, [c.id, q])
  if (!d) return html`<${Wait}>Reading<//>`
  if (d.error) return html`<${Note} title="This could not be read">${d.error}<//>`
  const changed = text !== d.yaml
  const save = async () => { work(true); tell(''); try { await api(`/c/${c.id}/yaml?${q}`, 'PUT', text); await load(); review(false); tell('Saved'); refresh?.() } catch (e) { tell(e.message) } work(false) }
  if (look && changed) return html`<div class="ask"><h3>Save ${at.name} to ${c.name}?</h3><${Diff} from=${d.yaml} to=${text} />${say && html`<p class="why" role="alert">${say}</p>`}<div class="row"><button class="main" disabled=${busy} onClick=${save}>${busy ? 'Saving' : 'Save to the cluster'}</button><button class="text" onClick=${() => { review(false); tell('') }}>Keep editing</button></div></div>`
  return html`<div class="yaml"><textarea spellcheck="false" aria-label="YAML" readonly=${!d.editable || !c.unlocked} value=${text} onInput=${(e) => edit(e.target.value)}></textarea>
    <div class="row">${!d.editable ? html`<p class="aside">The values of a Secret are hidden here, so it cannot be edited as text.</p>` : !c.unlocked ? html`<p class="aside">Unlock ${c.name} to edit.</p>` : html`<button class="main" disabled=${!changed} onClick=${() => { tell(''); review(true) }}>Review the change</button>${changed && html`<button class="text" onClick=${() => edit(d.yaml)}>Undo my edits</button>`}`}${say && html`<p class=${say === 'Saved' ? 'aside' : 'why'} role="status">${say}</p>`}</div></div>`
}

export function Detail({ c, l, view, refresh, close }) {
  const [ask, setAsk] = useState(null)
  const top = useRef()
  useEffect(() => { top.current?.focus({ preventScroll: true }) }, [l.id])
  useEffect(() => { const k = (e) => { if (e.key === 'Escape' && !e.target.closest('.term, textarea, input')) ask ? setAsk(null) : close() }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [ask, close])
  useEffect(() => setAsk(null), [l.id, view])
  const [group, plural] = API[l.kind] || ['', '']
  const list = l.state === 'dead' ? VIEWS.filter(([k]) => !k || k === 'yaml' && plural) : VIEWS
  return html`<aside class="detail" style=${{ '--c': color(l.id) }} role="dialog" aria-label=${l.name} tabindex="-1" ref=${top}>
    <header><button class="mini back" aria-label="Back to the map" onClick=${close}><${Icon} name="back" /></button><div class="who"><${Logo} name=${tech(l)} size="36" /><span><h2>${title(l)}</h2><small>${STATE[l.state]}, ${l.kind} in ${l.ns}</small></span></div><button class="mini shut" aria-label="Close" onClick=${close}><${Icon} name="close" /></button></header>
    <${Tabs} label="Parts of this app" list=${list} at=${view} onPick=${(k) => history.replaceState(null, '', link(c.id, 'map', l.id, ...(k ? [k] : []))) || dispatchEvent(new HashChangeEvent('hashchange'))} />
    <div class=${'body ' + (view || 'line-view')}>
      ${ask ? html`<${Ask} c=${c} ask=${ask} close=${() => setAsk(null)} refresh=${refresh} />`
      : view === 'logs' ? html`<${Logs} c=${c} ns=${l.ns} pods=${l.pods} />`
      : view === 'shell' ? html`<${Shell} c=${c} l=${l} refresh=${refresh} />`
      : view === 'settings' ? html`<${Settings} c=${c} l=${l} />`
      : view === 'versions' ? html`<${Versions} c=${c} l=${l} setAsk=${setAsk} />`
      : view === 'yaml' ? html`<${Yaml} c=${c} refresh=${refresh} at=${{ group, version: 'v1', plural, ns: l.ns, name: l.name }} />`
      : html`<${Actions} c=${c} l=${l} refresh=${refresh} setAsk=${setAsk} /><${Route} c=${c} l=${l} refresh=${refresh} setAsk=${setAsk} />`}
    </div></aside>`
}
