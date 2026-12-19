// One app, close up: its line from top to bottom, its logs, a shell, its settings, versions and YAML.
import { html, useState, useEffect, useRef, api, query, link, color, tech, Logo, Icon, Copy, Command, Hold, Wait, Note, reason, why, STATE, bytes, cores, ago, count, kubectl, obj, API, demoLogs, usePoll } from '/lib.js'
import { Editor, Diff } from '/editor.js'
import { erase, page } from '/object.js'
import { stations, Ring, Branch, url, title } from '/map.js'

const VIEWS = [['', 'Overview'], ['logs', 'Logs'], ['shell', 'Shell'], ['settings', 'Settings'], ['events', 'Events'], ['versions', 'Versions'], ['yaml', 'YAML']]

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
export function Ask({ c, ask, close, refresh }) {
  const [busy, set] = useState(false), [error, fail] = useState('')
  const run = async () => { set(true); fail(''); try { await ask.run(); await refresh(); close() } catch (e) { fail(e.message); set(false) } }
  const unlock = async () => { set(true); try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: true }); await refresh() } catch (e) { fail(e.message) } set(false) }
  return html`<div class="ask" role="group" aria-label=${ask.title}>
    <h3>${ask.title}</h3><p>${ask.text}</p>${ask.more}${ask.command && html`<${Command} text=${ask.command} />`}
    ${error && html`<p class="why" role="alert">${error}</p>`}
    <div class="row">${!c.unlocked ? html`<button class="main" disabled=${busy} onClick=${unlock}>Unlock ${c.name}</button>` : ask.hold ? html`<${Hold} busy=${busy} onDone=${run}>${busy ? 'Working' : 'Hold to ' + ask.hold}<//>` : html`<button class="main" disabled=${busy} onClick=${run}>${busy ? 'Working' : ask.yes}</button>`}
      <button class="text" onClick=${close}>Cancel</button></div>
    ${!c.unlocked && html`<p class="aside">The cluster is locked, so nothing can be changed by accident.</p>`}
  </div>`
}

function Actions({ c, m, l, setAsk, close }) {
  const at = { kind: l.kind, ns: l.ns, name: l.name }
  const act = (verb, more) => () => api(`/c/${c.id}/act`, 'POST', { verb, ...at, ...more })
  const scale = (n) => setAsk({ title: n === 0 ? `Switch ${l.name} off?` : `Run ${count(n, 'copy', 'copies')} of ${l.name}?`, text: n === 0 ? 'All copies stop. Its address gives an error until you switch it on again. The disk stays.' : `It runs ${l.want} now.${l.scaler ? ` An autoscaler (${l.scaler.min} to ${l.scaler.max}) may change this again.` : ''}`, command: kubectl(c, 'scale', obj(l), `--replicas=${n}`, '-n', l.ns), yes: n === 0 ? 'Switch off' : 'Change', run: act('scale', { replicas: n }) })
  const [group, plural] = API[l.kind] || []
  const others = l.state === 'dead' ? m.lines.filter((x) => x.id !== l.id && x.ns === l.ns).flatMap((x) => x.doors.filter((d) => d.name === l.name && d.via === l.kind).map((d) => d.host)) : []
  const remove = plural && html`<button class="plainbtn danger" onClick=${() => setAsk(erase(c, { group, version: 'v1', plural, ns: l.ns, name: l.name }, l.kind, group ? `${plural}.${group}` : plural, close, others.length ? `That includes ${others.join(', ')}. To remove only ${l.doors[0]?.host}, take its rule out of the YAML instead.` : ''))}>Delete</button>`
  if (l.state === 'dead') return plural && html`<div class="actions"><a class="plainbtn" href=${link(c.id, 'map', l.id, 'yaml')}>Edit the rule</a>${remove}</div>`
  if (!['Deployment', 'StatefulSet', 'DaemonSet'].includes(l.kind)) return remove && html`<div class="actions">${remove}</div>`
  return html`<div class="actions">
    <button class="plainbtn" onClick=${() => setAsk({ title: `Restart ${l.name}?`, text: l.want > 1 ? 'New copies start one after another, so it stays reachable.' : 'It has one copy, so it may be gone for a few seconds.', command: kubectl(c, 'rollout', 'restart', obj(l), '-n', l.ns), yes: 'Restart', run: act('restart') })}>Restart</button>
    ${l.kind !== 'DaemonSet' && html`<div class="stepper" role="group" aria-label="Copies"><button aria-label="One copy less" disabled=${l.want < 1} onClick=${() => scale(l.want - 1)}><${Icon} name="minus" size="18" /></button><span><b>${l.want}</b> ${l.want === 1 ? 'copy' : 'copies'}</span><button aria-label="One copy more" onClick=${() => scale(l.want + 1)}><${Icon} name="plus" size="18" /></button></div>`}${remove}
  </div>`
}

function Route({ c, l, refresh, setAsk }) {
  const st = stations(l)
  const TITLE = { address: ['Ingress', 'web address'], service: ['Service', 'name and port inside the cluster'], pods: ['Pods', 'running copies'], disk: ['Volume', 'disk'] }
  return html`<ol class="route">${st.map((s, i) => html`<li key=${s.kind} class=${(i < st.length - 1 ? 'on' : '') + (st[i + 1]?.bad ? ' cut' : '')} style=${{ '--i': i }}>
    <${Ring} s=${{ ...s, pods: [] }} l=${l} />
    <div><h3>${TITLE[s.kind][0]} <span>${TITLE[s.kind][1]}</span></h3>
    ${s.bad && html`<p class="why">${s.bad}</p>`}
    ${s.kind === 'address' && html`${s.doors.map((d) => html`<p class="item">${d.host ? html`<a href=${url(d)} target="_blank" rel="noreferrer">${d.host}${d.path === '/' ? '' : d.path}</a>` : html`<b>Every address</b>`}<small class=${d.idle ? 'bad' : ''}>${d.idle ? 'Nobody serves it: this cluster has no ingress controller' : d.tls ? d.cert ? 'Encrypted' : 'Encrypted with the standard certificate of the controller' : 'Not encrypted'}, ${d.via} ${d.name}</small></p>`)}${s.open.map((o) => html`<p class="item"><b>${o.ip}:${o.port}</b><small>Public port of the load balancer</small></p>`)}`}
    ${s.kind === 'service' && html`${s.services.map((v) => html`<p class="item"><b>${v.name}</b><small>${v.ports.map((p) => `${p.port}${p.target && p.target !== p.port ? ' to ' + p.target : ''}${p.node ? ', machine port ' + p.node : ''}`).join('; ') || 'No port'}${v.type && v.type !== 'ClusterIP' ? ', ' + v.type : ''}</small></p>`)}${l.state !== 'dead' && html`<${Branch} c=${c} l=${l} refresh=${refresh} />`}`}
    ${s.kind === 'pods' && (l.pods.length ? l.pods.map((p) => html`<div class="pod" key=${p.name}><p class="item"><a href=${page(c, 'Pod', l.ns, p.name)}>${p.name}</a><small class=${p.reason ? 'bad' : ''}>${p.reason ? why(p.reason) : p.ready ? 'Ready' : p.phase}${p.restarts ? `, restarted ${count(p.restarts, 'time')}` : ''}, ${ago(p.created)} old</small>
        ${p.message && html`<small class="msg">${p.message}</small>`}
        ${p.mem != null && html`<small>${cores(p.cpu)} CPU, ${bytes(p.mem)}${p.memLimit ? ` of ${bytes(p.memLimit)}` : ''} memory${p.node ? ', on ' + p.node : ''}</small>`}</p>
        <button class="text" onClick=${() => setAsk({ title: 'Delete this copy?', text: l.kind === 'Pod' ? 'Nothing starts it again: this pod stands alone.' : 'Kubernetes starts a fresh one in its place right away.', command: kubectl(c, 'delete', 'pod', p.name, '-n', l.ns), hold: 'delete', run: () => api(`/c/${c.id}/act`, 'POST', { verb: 'delete', kind: 'Pod', ns: l.ns, name: p.name }) })}>Replace</button></div>`) : html`<p class="item"><small>None is running.</small></p>`)}
    ${s.kind === 'disk' && s.disks.map((d) => html`<div class="item"><b>${d.name}</b><small>${bytes(d.size)}${d.used != null ? `, ${bytes(d.used)} used` : ''}${d.class ? ', ' + d.class : ''}${d.status && d.status !== 'Bound' ? ', ' + d.status : ''}</small>${d.used != null && html`<${Meter} used=${d.used} size=${d.size} />`}</div>`)}
    </div></li>`)}</ol>`
}
export const Meter = ({ used, size }) => { const p = size ? Math.min(100, used / size * 100) : 0; return html`<span class=${'meter' + (p > 85 ? ' high' : '')} role="img" aria-label=${Math.round(p) + '% used'}><i style=${{ transform: `scaleX(${p / 100})` }}></i></span>` }

export function Logs({ c, ns, pods, cmd, brief }) {
  const box = useRef(), lines = useRef([]), needle = useRef('')
  const [pod, pick] = useState('*'), [container, choose] = useState(''), [previous, back] = useState(false), [state, set] = useState('Connecting'), [follow, setFollow] = useState(true), [find, search] = useState(''), [since, reach] = useState('')
  const stick = useRef(true)
  const many = pod === '*' && pods.length > 1
  const chosen = pod === '*' ? pods[0] : pods.find((p) => p.name === pod) || pods[0]
  const names = [...(chosen?.containers || []), ...(chosen?.init || [])]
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
    const es = c.id === 'demo' ? demoLogs(which.split(',')) : new EventSource(`/api/c/${c.id}/logs?` + query({ ns, pods: which, container: inside, previous: previous || '', since: previous ? '' : since, tail: since ? 5000 : brief ? 40 : '' }))
    es.onopen = () => set('Live')
    es.onmessage = (e) => { wait.push(JSON.parse(e.data)); if (!frame) frame = requestAnimationFrame(flush) }
    es.addEventListener('end', () => { es.close(); setTimeout(() => set(box.current?.childElementCount ? 'Ended' : 'It wrote nothing.'), 120) })
    es.onerror = () => { if (es.readyState === 2) set('Not connected') }
    return () => { es.close(); cancelAnimationFrame(frame) }
  }, [c.id, which, inside, previous, since])
  useEffect(() => { needle.current = find.toLowerCase(); for (const el of box.current?.children || []) el.hidden = needle.current && !el.lastChild.textContent.toLowerCase().includes(needle.current) }, [find])
  const scrolled = () => { const b = box.current; const at = b.scrollHeight - b.scrollTop - b.clientHeight < 30; stick.current = at; setFollow(at) }
  const keep = () => {
    const text = [...box.current.children].filter((e) => !e.hidden).map((e) => [...e.children].map((x) => x.textContent).join(' ')).join('\n')
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' })), download: `${many ? pods[0].name.replace(/-[^-]+$/, '') : chosen.name}.log` })
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  if (!pods.length) return html`<${Note} title="No logs">No copy is running, so nobody writes.<//>`
  return html`<div class="logs">
    ${!brief && html`<div class="bar"><label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Only lines with" value=${find} onInput=${(e) => search(e.target.value)} aria-label="Filter the logs" /></label>
      ${pods.length > 1 && html`<select aria-label="Copy" value=${pod} onChange=${(e) => pick(e.target.value)}><option value="*">All copies</option>${pods.map((p) => html`<option value=${p.name}>${p.name}</option>`)}</select>`}
      ${names.length > 1 && html`<select aria-label="Container" value=${inside} onChange=${(e) => choose(e.target.value)}>${names.map((n) => html`<option key=${n} value=${n} selected=${n === inside}>${n}${chosen.init?.includes(n) ? ' (runs first)' : ''}</option>`)}</select>`}
      ${!previous && html`<select aria-label="Time" value=${since} onChange=${(e) => reach(e.target.value)}>${[['', 'Last 300 lines'], ['600', '10 minutes'], ['3600', '1 hour'], ['86400', '1 day']].map(([v, w]) => html`<option key=${v} value=${v}>${w}</option>`)}</select>`}
      ${(previous || pods.some((p) => p.restarts)) && html`<label class="switch"><input type="checkbox" checked=${previous} onChange=${() => back(!previous)} /><i></i><span>Before the crash</span></label>`}</div>`}
    <div class="sheet"><div class="out" ref=${box} onScroll=${scrolled} tabindex="0" role="log" aria-label="Logs"></div>
      ${!follow && html`<button class="main float" onClick=${() => { stick.current = true; box.current.scrollTop = box.current.scrollHeight }}>Back to the newest</button>`}</div>
    ${brief ? html`<p class="aside" role="status">${state}</p>` : html`<div class="row between"><p class="aside" role="status">${state}</p><button class="text" onClick=${keep}>Save as a file</button></div>
    <${Command} text=${cmd || kubectl(c, 'logs', chosen.name, '-n', ns, ...(inside ? ['-c', inside] : []), previous ? '--previous' : '-f', ...(since && !previous ? [`--since=${since}s`] : []))} />`}
  </div>`
}

let term // loaded when the first shell opens
const loadTerm = () => term ||= new Promise((ok, no) => {
  const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/vendor/xterm.css' }); document.head.append(css)
  const js = (src) => new Promise((a, b) => document.head.append(Object.assign(document.createElement('script'), { src, onload: a, onerror: b })))
  js('/vendor/xterm.js').then(() => js('/vendor/fit.js')).then(() => ok([window.Terminal, window.FitAddon.FitAddon]), no)
})
export function Shell({ c, l, refresh }) {
  const box = useRef(), pods = l.pods.filter((p) => p.phase === 'Running')
  const [pod, pick] = useState(''), [room, choose] = useState(''), [n, again] = useState(0), [extra, add] = useState({}), [say, tell] = useState(''), [busy, work] = useState(false)
  const on = pods.find((p) => p.name === pod) || pods[0], rooms = [...(on?.containers || []), ...(extra[on?.name] ? [extra[on.name]] : [])], inside = rooms.includes(room) ? room : rooms[0]
  const help = async () => { work(true); tell(''); try { const r = await api(`/c/${c.id}/debug`, 'POST', { ns: l.ns, name: on.name, key: on.containers.includes(inside) ? inside : on.containers[0] }); add((x) => ({ ...x, [on.name]: r.container })); choose(r.container) } catch (e) { tell(e.message) } work(false) }
  useEffect(() => {
    if (!on || !c.unlocked) return
    let t, ws, watch, gone = false
    loadTerm().then(([Terminal, Fit]) => {
      if (gone) return
      t = new Terminal({ fontFamily: 'Spline Sans Mono, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0B0D12', foreground: '#E9ECF1' } })
      const fit = new Fit(); t.loadAddon(fit); t.open(box.current); fit.fit(); t.focus()
      ws = new WebSocket(`ws://${location.host}/api/c/${c.id}/shell?` + query({ ns: l.ns, pod: on.name, container: inside })); ws.binaryType = 'arraybuffer'
      const size = () => { fit.fit(); if (ws.readyState === 1) ws.send(`${t.cols}x${t.rows}`) }
      ws.onopen = size; ws.onmessage = (e) => t.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data)); ws.onclose = () => t.write('\r\nDisconnected.\r\n')
      const enc = new TextEncoder(); t.onData((d) => ws.readyState === 1 && ws.send(enc.encode(d)))
      watch = new ResizeObserver(size); watch.observe(box.current)
    })
    return () => { gone = true; watch?.disconnect(); ws?.close(); t?.dispose() }
  }, [on?.name, inside, c.unlocked, n])
  if (c.id === 'demo') return html`<${Note} title="No shell">The example is not a real cluster, so there is nothing to go into.<//>`
  if (!on) return html`<${Note} title="No shell">No copy is running to go into.<//>`
  if (!c.unlocked) return html`<div class="note"><h3>${c.name} is locked</h3><p>A shell can change things inside the app, so it needs an unlocked cluster.</p><button class="main" onClick=${async () => { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: true }); refresh() }}>Unlock ${c.name}</button></div>`
  return html`<div class="shell"><div class="bar">${pods.length > 1 && html`<select aria-label="Copy" value=${on.name} onChange=${(e) => pick(e.target.value)}>${pods.map((p) => html`<option key=${p.name} value=${p.name} selected=${p.name === on.name}>${p.name}</option>`)}</select>`}${rooms.length > 1 && html`<select aria-label="Container" value=${inside} onChange=${(e) => choose(e.target.value)}>${rooms.map((x) => html`<option key=${x} value=${x} selected=${x === inside}>${x}</option>`)}</select>`}<button class="text" onClick=${() => again(n + 1)}>Start again</button>${!extra[on.name] && html`<button class="text" disabled=${busy} title="kubectl debug: adds a small container with a shell and tools to this pod. It stays until the pod is replaced." onClick=${help}>${busy ? 'Starting the helper' : 'No shell in there? Add a helper'}</button>`}${say && html`<p class="why" role="alert">${say}</p>`}</div>
    <div class="term" ref=${box}></div><${Command} text=${kubectl(c, 'exec', '-it', on.name, '-n', l.ns, ...(rooms.length > 1 ? ['-c', inside] : []), '--', 'sh')} /></div>`
}

/** The keys of one ConfigMap or Secret, to read and to change one by one. */
export function Keys({ c, f, ns, setAsk }) {
  const [d, set] = useState(null), [shown, show] = useState({}), [edit, open] = useState(null)
  const load = () => api(`/c/${c.id}/config?` + query({ kind: f.kind, ns, name: f.name })).then(set, (e) => set({ error: e.message, keys: [] }))
  useEffect(() => { set(null); show({}); open(null); load() }, [f.kind, f.name, ns])
  const secret = f.kind === 'Secret', put = (key, value) => api(`/c/${c.id}/config`, 'PUT', { kind: f.kind, ns, name: f.name, key, value })
  const reveal = async (key) => { if (shown[key] != null) return show((s) => ({ ...s, [key]: null })); const v = await api(`/c/${c.id}/reveal`, 'POST', { ns, name: f.name, key }).then((r) => r.value, (e) => e.message); show((s) => ({ ...s, [key]: v })) }
  const form = html`<${KeyForm} key=${edit?.key} c=${c} secret=${secret} start=${edit} close=${() => open(null)} cmd=${(k, v) => kubectl(c, 'patch', secret ? 'secret' : 'configmap', f.name, '-n', ns, '--type=merge', '-p', `'${JSON.stringify({ [secret ? 'stringData' : 'data']: { [k]: secret ? '...' : v } })}'`)} save=${async (k, v) => { await put(k, v); await load(); show({}); open(null) }} />`
  const remove = (key) => setAsk({ title: `Remove ${key}?`, text: `It is taken out of ${f.name}. Apps that need it may fail at their next start.`, hold: 'remove', command: kubectl(c, 'patch', secret ? 'secret' : 'configmap', f.name, '-n', ns, '--type=merge', '-p', `'{"data":{"${key}":null}}'`), run: () => put(key) })
  return html`<section class="config"><h3>${f.name} <span>${f.kind}</span></h3>
    ${!d ? html`<${Wait}>Reading<//>` : d.error ? html`<p class="why">${d.error}</p>` : html`<dl>${d.keys.map((k) => { const seen = shown[k.key]; return html`<dt key=${k.key}>${k.key}</dt><dd key=${k.key + '='}>${edit?.key === k.key ? form : html`${!secret ? html`<code>${k.value}</code>` : seen != null ? html`<code>${seen}</code><${Copy} text=${seen} />` : html`<span class="aside">${count(k.size, 'character')}, hidden</span>`}
        <span class="row">${secret && html`<button class="text" onClick=${() => reveal(k.key)}>${seen != null ? 'Hide' : 'Show'}</button>`}<button class="text" onClick=${() => open({ key: k.key, value: secret ? '' : k.value })}>Edit</button><button class="text" onClick=${() => remove(k.key)}>Remove</button></span>`}</dd>` })}</dl>
      ${edit?.key === '' ? form : html`<button class="text" onClick=${() => open({ key: '', value: '' })}>Add a key</button>`}<p class="aside">Apps read changes when they start again, so restart the app afterwards.</p>`}</section>`
}
function KeyForm({ c, secret, start, save, close, cmd }) {
  const [key, name] = useState(start?.key || ''), [value, set] = useState(start?.value || ''), [say, tell] = useState(''), [busy, work] = useState(false)
  const go = async (e) => { e.preventDefault(); work(true); tell(''); try { await save(key.trim(), value) } catch (x) { tell(x.message); work(false) } }
  return html`<form class="keyform" onSubmit=${go}>${!start?.key && html`<label class="field"><span>Key</span><input required value=${key} spellcheck="false" onInput=${(e) => name(e.target.value)} /></label>`}<label class="field"><span>${secret && start?.key ? 'New value' : 'Value'}</span><textarea rows=${Math.min(12, Math.max(2, value.split('\n').length))} spellcheck="false" value=${value} onInput=${(e) => set(e.target.value)}></textarea></label>
    ${say && html`<p class="why" role="alert">${say}</p>`}<div class="row"><button class="main" disabled=${busy || !c.unlocked}>${busy ? 'Saving' : 'Save to the cluster'}</button><button type="button" class="text" onClick=${close}>Cancel</button>${!c.unlocked && html`<p class="aside">Unlock ${c.name} to save.</p>`}</div>
    ${key && html`<${Command} text=${cmd(key.trim(), value)} />`}</form>`
}
function Settings({ c, l, setAsk }) {
  if (!l.config.length) return html`<${Note} title="No settings">This app reads no ConfigMap and no Secret.<//>`
  return l.config.map((f) => html`<${Keys} key=${f.kind + f.name} c=${c} f=${f} ns=${l.ns} setAsk=${setAsk} />`)
}

export const Facts = ({ list }) => html`<dl class="facts">${list.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`

/** What Kubernetes said about these objects. */
export function Events({ c, ns, names, most = 100 }) {
  const [list, error] = usePoll(`/c/${c.id}/events?` + query({ ns, names: names.join(',') }), 6000)
  if (error && !list) return html`<p class="why">${error}</p>`
  if (!list) return html`<${Wait}>Reading<//>`
  if (!list.length) return html`<${Note} title="No events">Kubernetes keeps them for about an hour, and nothing happened since then.<//>`
  return html`<ol class="events">${list.slice(0, most).map((e) => html`<li key=${e.name + e.reason + e.message}><small>${ago(e.at)} ago${e.count > 1 ? `, ${count(e.count, 'time')}` : ''}</small><span><b class=${e.type === 'Warning' ? 'bad' : ''}>${e.reason}</b> ${e.message}${names.length > 1 && html`<small>${e.kind} ${e.name}</small>`}</span></li>`)}</ol>`
}

const probe = (p) => p && `${p.httpGet ? `asks ${p.httpGet.path || '/'} on port ${p.httpGet.port}` : p.tcpSocket ? `opens port ${p.tcpSocket.port}` : p.grpc ? `asks gRPC on port ${p.grpc.port}` : `runs ${(p.exec?.command || []).join(' ')}`}, every ${p.periodSeconds || 10} s, ${p.failureThreshold || 3} misses allowed`
/** Kubernetes asks for as much as the limit when nothing else is said. */
const asks = (r) => { const own = amount(r?.requests), rest = Object.fromEntries(Object.entries(r?.limits || {}).filter(([k]) => !r.requests?.[k])), more = Object.keys(rest).length ? `${amount(rest)}, the same as its limit` : ''; return [own, more].filter(Boolean).join(', ') }
const amount = (r) => r && Object.entries(r).map(([k, v]) => `${v} ${k === 'cpu' ? 'CPU' : k}`).join(', ')
const stateOf = (s) => { const [k, v] = Object.entries(s?.state || {})[0] || []; return !k ? '' : k === 'running' ? `Running for ${ago(v.startedAt)}` : v.reason === 'Completed' ? 'Done' : `${reason(v.reason)}${v.exitCode != null ? `, exit code ${v.exitCode}` : ''}` }
/** Image, limits and health checks of every container, so nobody needs the YAML for them. */
export function Containers({ spec, status }) {
  const seen = [...(status?.containerStatuses || []), ...(status?.initContainerStatuses || [])]
  const row = (x, first) => { const s = seen.find((s) => s.name === x.name), last = s?.lastState?.terminated
    return html`<li key=${x.name}><h4>${x.name}${first && html` <small>runs before the others</small>`}</h4><${Facts} list=${[
      ['Image', html`<code>${x.image}</code>`], s && ['State', html`<span class=${s.ready || stateOf(s) === 'Done' ? '' : 'bad'}>${stateOf(s)}</span>`],
      s?.restartCount > 0 && ['Restarts', `${s.restartCount}${last ? `, the last time: ${last.reason}, exit code ${last.exitCode}, ${ago(last.finishedAt)} ago` : ''}`],
      x.command && ['Command', html`<code>${[...x.command, ...(x.args || [])].join(' ')}</code>`],
      ['Asks for', asks(x.resources) || 'Nothing, so it goes first when a machine is full'], ['May use', amount(x.resources?.limits) || 'No limit'],
      !first && ['Ready check', probe(x.readinessProbe) || 'None: it gets visitors as soon as it starts'], !first && ['Alive check', probe(x.livenessProbe) || 'None: a hanging app is not restarted'], x.startupProbe && ['Start check', probe(x.startupProbe)],
      ['Folders', (x.volumeMounts || []).filter((v) => !v.mountPath.includes('serviceaccount')).map((v) => `${v.mountPath} (${v.name})`).join(', ')],
    ].filter((f) => f && f[1])} /></li>` }
  return html`<section class="containers"><h3>Containers</h3><ul>${(spec.initContainers || []).map((x) => row(x, true))}${(spec.containers || []).map((x) => row(x))}</ul></section>`
}
function Built({ c, l }) {
  const [group, plural] = API[l.kind] || []
  const [o] = usePoll(plural ? `/c/${c.id}/object?` + query({ group, version: 'v1', plural, ns: l.ns, name: l.name }) : '', 30000)
  const spec = o && (l.kind === 'Pod' ? o.spec : o.spec?.template?.spec)
  return spec && html`<${Containers} spec=${spec} />`
}

/** Processor and memory of the last hours, one figure a minute since Yard started. */
export function Load({ c, ns, names }) {
  const [d] = usePoll(names.length ? `/c/${c.id}/load?` + query({ ns, names: names.join(',') }) : '', 60000), [on, point] = useState(null)
  if (!d?.length) return null
  const t0 = d[0][0], t1 = d.at(-1)[0], x = (k) => t1 === t0 ? 300 : (d[k][0] - t0) / (t1 - t0) * 300
  const move = (e) => { const b = e.currentTarget.getBoundingClientRect(), want = (e.clientX - b.left) / b.width * 300; point(d.reduce((best, _, k) => Math.abs(x(k) - want) < Math.abs(x(best) - want) ? k : best, 0)) }
  const part = (word, i, f) => {
    const v = d.map((p) => p[i]), top = Math.max(...v) || 1, n = on != null && on < d.length ? on : d.length - 1, y = (k) => 46 - v[k] / top * 42
    return html`<figure><figcaption><span>${word}</span><b>${f(v[n])}</b><small>${on == null ? 'now' : new Date(d[n][0] * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}, most ${f(top)}</small></figcaption>
      ${d.length > 1 && html`<svg viewBox="0 0 300 50" preserveAspectRatio="none" role="img" aria-label=${`${word} over ${ago(t0 * 1000)}, now ${f(v.at(-1))}, most ${f(top)}`} onPointerMove=${move} onPointerLeave=${() => point(null)}><path d=${'M' + d.map((_, k) => `${x(k).toFixed(1)} ${y(k).toFixed(1)}`).join('L')} />${on != null && html`<path class="at" d=${`M${x(n)} 0V50`} />`}</svg>`}</figure>`
  }
  return html`<section class="loads" aria-label="Load">${part('Processor', 1, cores)}${part('Memory', 2, bytes)}${d.length > 1 && html`<p class="aside">The last ${ago(t0 * 1000)}</p>`}</section>`
}

function Versions({ c, l, setAsk }) {
  const [list, set] = useState(null), [error, fail] = useState(''), [look, open] = useState(0)
  useEffect(() => { if (l.kind === 'Deployment') api(`/c/${c.id}/history?` + query({ ns: l.ns, name: l.name })).then(set, (e) => fail(e.message)) }, [l.id, l.ready])
  if (l.kind !== 'Deployment') return html`<${Note} title="No versions">Kubernetes keeps earlier versions only for deployments. This is a ${l.kind}.<//>`
  if (error) return html`<p class="why">${error}</p>`
  if (!list) return html`<${Wait}>Reading<//>`
  const diff = (v) => html`<${Diff} from=${list[0].template} to=${v.template} />`
  const undo = (v) => setAsk({ title: `Go back to version ${v.revision}?`, text: 'The app starts with the image and the settings it had then. ConfigMaps, Secrets and the data on its disk do not go back.', more: diff(v), command: kubectl(c, 'rollout', 'undo', obj(l), `--to-revision=${v.revision}`, '-n', l.ns), yes: 'Go back', run: () => api(`/c/${c.id}/act`, 'POST', { verb: 'undo', kind: l.kind, ns: l.ns, name: l.name, revision: v.revision }) })
  return html`<ul class="versions">${list.map((v, i) => html`<li key=${v.revision}><b class="num">${v.revision}</b><span>${v.images.map((x) => html`<code>${x}</code>`)}<small>${ago(v.created)} ago${v.ready > 0 ? ', in use' : i === 0 ? l.want ? ', wanted, but no copy of it is ready' : ', switched off' : ''}</small></span>
    ${i > 0 && html`<button class="text" aria-expanded=${look === v.revision} onClick=${() => open(look === v.revision ? 0 : v.revision)}>${look === v.revision ? 'Close' : 'What differs'}</button><button class="text" onClick=${() => undo(v)}>Go back</button>`}${look === v.revision && i > 0 && diff(v)}</li>`)}</ul>`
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
  const look1 = async () => { work(true); tell(''); try { await api(`/c/${c.id}/yaml?${q}&dry=true`, 'PUT', text); review(true) } catch (e) { tell(e.message) } work(false) }
  if (look && changed) return html`<div class="ask"><h3>Save ${at.name} to ${c.name}?</h3><${Diff} from=${d.yaml} to=${text} />${say && html`<p class="why" role="alert">${say}</p>`}<div class="row"><button class="main" disabled=${busy} onClick=${save}>${busy ? 'Saving' : 'Save to the cluster'}</button><button class="text" onClick=${() => { review(false); tell('') }}>Keep editing</button></div></div>`
  return html`<div class="yaml"><${Editor} readonly=${!d.editable || !c.unlocked} value=${text} onChange=${edit} />
    <div class="row">${!d.editable ? html`<p class="aside">The values of a Secret are hidden here, so it cannot be edited as text. Its overview changes single keys.</p>` : !c.unlocked ? html`<p class="aside">Unlock ${c.name} to edit.</p>` : html`<button class="main" disabled=${!changed || busy} onClick=${look1}>${busy ? 'Checking' : 'Review the change'}</button>${changed && html`<button class="text" onClick=${() => edit(d.yaml)}>Undo my edits</button>`}`}${say && html`<p class=${say === 'Saved' ? 'aside' : 'why'} role="status">${say}</p>`}</div></div>`
}

export function Lock({ c, refresh }) {
  const [busy, set] = useState(false)
  const flip = async () => { set(true); try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: !c.unlocked }); await refresh() } finally { set(false) } }
  return html`<button class=${'lock' + (c.unlocked ? ' open' : '')} disabled=${busy} onClick=${flip} title=${c.unlocked ? 'Changes are allowed. Press to lock. It locks by itself after an hour without a change.' : 'Read-only. Press to allow changes.'}><${Icon} name=${c.unlocked ? 'unlock' : 'lock'} size="18" /><span>${c.unlocked ? 'Changes on' : 'Read-only'}</span></button>`
}

/** Everything Kubernetes may have said something about, that belongs to this app. */
const family = (l) => [...new Set([l.name, ...l.pods.flatMap((p) => l.kind === 'Deployment' ? [p.name, p.name.replace(/-[^-]+$/, '')] : [p.name]), ...l.disks.map((d) => d.name)])]

export function Detail({ c, m, l, view, refresh, close }) {
  const [ask, setAsk] = useState(null)
  const top = useRef()
  useEffect(() => { top.current?.focus({ preventScroll: true }) }, [l.id])
  useEffect(() => { const k = (e) => { if (e.key === 'Escape' && !e.target.closest('.term, .cm-editor, textarea, input')) ask ? setAsk(null) : close() }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [ask, close])
  useEffect(() => setAsk(null), [l.id, view])
  const [group, plural] = API[l.kind] || ['', '']
  const list = l.state === 'dead' ? VIEWS.filter(([k]) => !k || k === 'yaml' && plural) : VIEWS
  return html`<aside class="detail" style=${{ '--c': color(l.id) }} role="dialog" aria-label=${l.name} tabindex="-1" ref=${top}>
    <header><button class="mini back" aria-label="Back to the map" onClick=${close}><${Icon} name="back" /></button><div class="who"><${Logo} name=${tech(l)} size="36" /><span><h2>${title(l)}</h2><small>${STATE[l.state]}, ${l.kind} in ${l.ns}</small></span></div><${Lock} c=${c} refresh=${refresh} /><button class="mini shut" aria-label="Close" onClick=${close}><${Icon} name="close" /></button></header>
    <${Tabs} label="Parts of this app" list=${list} at=${view} onPick=${(k) => history.replaceState(null, '', link(c.id, 'map', l.id, ...(k ? [k] : []))) || dispatchEvent(new HashChangeEvent('hashchange'))} />
    <div class=${'body ' + (view || 'line-view')}>
      ${ask ? html`<${Ask} c=${c} ask=${ask} close=${() => setAsk(null)} refresh=${refresh} />`
      : view === 'logs' ? html`<${Logs} c=${c} ns=${l.ns} pods=${l.pods} />`
      : view === 'shell' ? html`<${Shell} c=${c} l=${l} refresh=${refresh} />`
      : view === 'settings' ? html`<${Settings} c=${c} l=${l} setAsk=${setAsk} />`
      : view === 'events' ? html`<${Events} c=${c} ns=${l.ns} names=${family(l)} />`
      : view === 'versions' ? html`<${Versions} c=${c} l=${l} setAsk=${setAsk} />`
      : view === 'yaml' ? html`<${Yaml} c=${c} refresh=${refresh} at=${{ group, version: 'v1', plural, ns: l.ns, name: l.name }} />`
      : html`<${Actions} c=${c} m=${m} l=${l} setAsk=${setAsk} close=${close} /><${Route} c=${c} l=${l} refresh=${refresh} setAsk=${setAsk} />${l.state !== 'dead' && html`<${Load} c=${c} ns=${l.ns} names=${l.pods.map((p) => p.name)} /><${Built} c=${c} l=${l} />`}`}
    </div></aside>`
}
