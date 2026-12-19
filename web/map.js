// The map: every app is a line, every Kubernetes object on its way is a station.
import { html, useState, useEffect, cores, api, go, link, color, tech, Logo, Icon, Copy, Note, Space, useSpace, reason, why, STATE, bytes, count, ago } from '/lib.js'
import { page } from '/object.js'

/** The stations of one app, in the order a visitor passes them. */
export function stations(l, forwards = []) {
  const out = []
  const open = l.services.flatMap((s) => s.public.length && s.type === 'LoadBalancer' ? s.ports.map((p) => ({ ip: s.public[0], port: p.port })) : [])
  if (l.doors.length || open.length) out.push({ kind: 'address', bad: l.doors.find((d) => d.broken === 'port') && l.state !== 'dead' ? 'Asks for a port the service does not have' : '', idle: l.doors.length > 0 && l.doors.every((d) => d.idle), doors: l.doors, open })
  if (l.state === 'dead') {
    const gone = l.doors[0].broken === 'service'
    out.push({ kind: 'service', bad: gone ? 'Does not exist' : '', services: gone ? [{ name: l.missing, ports: [] }] : l.services })
    if (!gone) out.push({ kind: 'pods', bad: 'No app stands behind this service', pods: [] })
    return out
  }
  if (l.services.length) out.push({ kind: 'service', services: l.services, forwards: forwards.filter((f) => f.ns === l.ns && l.services.some((s) => s.name === f.service)) })
  const sick = l.pods.find((p) => p.reason)
  out.push({ kind: 'pods', pods: l.pods, bad: l.state === 'down' ? reason(sick?.reason) : '', warn: l.state !== 'warn' ? '' : !sick ? 'Fewer copies than wanted' : l.ready >= l.want ? 'New one fails' : reason(sick.reason), code: sick?.reason })
  if (l.disks.length) out.push({ kind: 'disk', disks: l.disks, bad: l.disks.some((d) => d.status === 'Missing') ? 'This disk does not exist' : '' })
  return out
}
/** An address that leads nowhere has no app, so it goes by its address. */
export const title = (l) => l.state === 'dead' && l.doors[0].host || l.name
export const url = (d) => `${d.tls ? 'https' : 'http'}://${d.host}${d.path && d.path !== '/' ? d.path : ''}`
const COLUMNS = [['address', 'Ingress', 'web address'], ['service', 'Service', 'port inside'], ['pods', 'Pods', 'running copies'], ['disk', 'Volume', 'disk']]
const desk = matchMedia('(min-width: 1081px)')

const stop = (e) => e.stopPropagation()

export function Ring({ s, l }) {
  if (s.kind === 'pods' && s.pods.length > 1 && !s.bad) return html`<span class="ring wide">${s.pods.slice(0, 6).map((p) => html`<i class=${p.ready ? '' : 'gone'}></i>`)}</span>`
  return html`<span class=${'ring' + (s.bad ? ' bad' : '') + (l.state === 'off' ? ' off' : '')}>${s.bad && html`<${Icon} name="close" size="14" />`}</span>`
}

/** What stands under a station on the map. */
function Label({ s, l }) {
  if (s.kind === 'address') {
    const d = s.doors[0]
    const more = s.doors.length + s.open.length - 1
    return html`${d?.host ? html`<a href=${url(d)} target="_blank" rel="noreferrer" onClick=${stop}>${d.host}</a>` : html`<b>${d ? 'Every address' : `${s.open[0].ip}:${s.open[0].port}`}</b>`}
      <small class=${s.bad || s.idle || more > 0 || !d?.tls ? '' : 'plain'}>${s.bad || (s.idle ? 'Nobody serves it' : more > 0 ? `and ${more} more` : d ? (d.tls ? 'Encrypted' : 'Not encrypted') : 'Public port')}</small>`
  }
  if (s.kind === 'service') return html`<b>${s.services[0].name}</b><small>${s.bad || (s.services.length > 1 ? `and ${s.services.length - 1} more` : s.services[0].ports.length ? ':' + s.services[0].ports.map((p) => p.port).slice(0, 3).join(', ') : 'No port')}</small>`
  if (s.kind === 'pods') return html`<b>${l.state === 'dead' ? 'Nothing' : l.state === 'off' ? 'Switched off' : `${l.ready} of ${l.want} ready`}</b><small class=${!s.bad && !s.warn && l.state !== 'starting' ? 'plain' : ''}>${s.bad || s.warn || (l.state === 'starting' ? 'Starting' : l.mem ? bytes(l.mem) + ' memory' : '')}</small>`
  const d = s.disks[0]
  return html`<b>${bytes(d.size)}</b><small>${s.bad || (s.disks.length > 1 ? `and ${s.disks.length - 1} more` : d.used != null ? `${Math.round(d.used / d.size * 100)}% full` : d.name)}</small>`
}

/** The one move only this tool has: the line grows a branch to your own computer. */
export function Branch({ c, l, refresh, compact }) {
  const [busy, set] = useState('')
  const [error, fail] = useState(''), [local, set2] = useState('')
  const ports = l.services.flatMap((s) => s.ports.filter((p) => p.protocol !== 'UDP').map((p) => ({ service: s.name, port: p.port, name: p.name })))
  const on = (p) => c.forwards.find((f) => f.ns === l.ns && f.service === p.service && f.port === p.port)
  const flip = async (p) => {
    set(p.service + p.port); fail('')
    try { const f = on(p); await (f ? api(`/c/${c.id}/open/${f.local}`, 'DELETE') : api(`/c/${c.id}/open`, 'POST', { ns: l.ns, service: p.service, port: p.port, ...(local && { local: +local }) })); await refresh() }
    catch (e) { fail(e.message) }
    set('')
  }
  if (!ports.length) return null
  const shown = compact ? ports.filter(on).concat(ports.filter((p) => !on(p)).slice(0, ports.some(on) ? 0 : 1)) : ports
  return html`<div class="branch" onClick=${stop}>
    ${shown.map((p) => { const f = on(p); const web = ![5432, 6379, 3306, 27017, 1433, 5672, 9092].includes(p.port); return html`
      <div class=${'way' + (f ? ' on' : '')} key=${p.service + p.port}>
        <svg class="bend" width="52" height="92" aria-hidden="true"><path d="M9.5 0V62Q9.5 66 12.300 68.800L26 82.500Q29.500 86 34 86H50" pathLength="1" /></svg>
        ${f ? html`<span class="ring"></span><span class="local">${web ? html`<a href=${`http://localhost:${f.local}`} target="_blank" rel="noreferrer">localhost:${f.local}</a>` : html`<b>localhost:${f.local}</b>`}<small>${f.error || 'Open on this computer'}</small></span>
          <${Copy} text=${`localhost:${f.local}`} label="Copy the address" /><button class="text" disabled=${!!busy} onClick=${() => flip(p)}>Close</button>`
        : html`<button class="open" disabled=${!!busy} onClick=${() => flip(p)}>${busy === p.service + p.port ? 'Opening' : compact ? 'Open here' : `Open ${p.port} here`}</button><button class="mini fwd" disabled=${!!busy} onClick=${() => flip(p)} aria-label=${`Open ${p.service} on this computer`} title="Open on this computer (kubectl port-forward)"><${Icon} name="forward" size="16" /></button>`}
      </div>` })}
    ${!compact && ports.some((p) => !on(p)) && html`<label class="port">on localhost: <input type="number" min="1" max="65535" placeholder="any port" value=${local} onInput=${(e) => set2(e.target.value)} aria-label="Port on this computer" /></label>`}
    ${error && html`<p class="why" role="alert">${error}</p>`}
  </div>`
}

function App({ c, l, refresh, n }) {
  const st = stations(l, c.forwards)
  const at = (k) => st.find((s) => s.kind === k)
  const last = st[st.length - 1].kind
  const order = COLUMNS.map(([k]) => k)
  const open = (e) => go(link(c.id, 'map', l.id), e.currentTarget.closest('.line').querySelector('.who'))
  const branched = c.forwards.some((f) => f.ns === l.ns && l.services.some((s) => s.name === f.service))
  return html`<li class=${`line ${l.state}${branched ? ' branched' : ''}`} style=${{ '--c': color(l.id), '--n': Math.min(n, 12) }} onClick=${open}>
    <button class="who" onClick=${(e) => { stop(e); open(e) }}><${Logo} name=${tech(l)} /><span><b>${title(l)}</b><small>${l.ns}</small></span></button>
    ${COLUMNS.map(([k, word]) => {
      const s = at(k)
      const run = s && k !== last
      const next = run && st[st.indexOf(s) + 1]
      return html`<div class=${'stop ' + k} key=${k} style=${{ '--i': order.indexOf(k) }}>${s && html`
        ${run && html`<i class=${'track' + (next.bad || s.idle ? ' cut' : '')}></i>`}<${Ring} s=${s} l=${l} />
        <div class=${'label' + (s.bad ? ' bad' : s.warn || s.idle ? ' warn' : '')} title=${s.code ? (s.warn && l.ready >= l.want ? 'The old version still serves. The new one: ' : '') + why(s.code) : s.idle ? 'This cluster has no ingress controller' : null}><span class="sr">${word}: </span><${Label} s=${s} l=${l} /></div>
        ${k === 'service' && !s.bad && l.state !== 'dead' && html`<${Branch} c=${c} l=${l} refresh=${refresh} compact />`}`}</div>`
    })}
    <span class="use">${l.mem ? html`<b>${cores(l.cpu)}</b><b>${bytes(l.mem)}</b>` : ''}</span>
  </li>`
}

/** Every problem as one sentence a person would say. */
function say(a) {
  const app = html`<b>${a.app}</b>`
  switch (a.code) {
    case 'public-database': return [html`${app} can be reached from the internet on ${a.ip}:${a.port}`, a.reach === 'open' ? `This computer just got an answer there. ${a.what} should only be reachable inside the cluster; open it here when you need it.` : `${a.what} has a public door, but this computer got no answer. A firewall probably stops it.`]
    case 'dead-address': return [html`<b>${a.host || a.name}</b> leads nowhere`, a.broken === 'service' ? `It points at the service ${a.service}, which does not exist.` : `The service ${a.service} has no app behind it.`]
    case 'app': return [html`${app} ${a.level === 'down' ? 'is down' : 'has a problem'}`, (a.level !== 'down' && a.ready >= a.want ? 'The old version still serves. The new one: ' : '') + (a.reason ? why(a.reason) : 'Fewer copies run than wanted') + (a.message && a.message.length < 140 && !/back-off/.test(a.message) ? ': ' + a.message : '')]
    case 'no-controller': return [`Nobody serves ${count(a.count, 'web address', 'web addresses')}`, 'This cluster has no ingress controller, for example Traefik or NGINX. Without one an Ingress does nothing.']
    case 'disk': return [html`The disk of ${app} is ${a.percent}% full`, a.disk]
    case 'job': return [html`The job <b>${a.name}</b> failed the last time`, a.ns]
    case 'node-down': return [html`The machine <b>${a.node}</b> does not answer`, 'Its apps move to other machines if there are any.']
    case 'node-pressure': return [html`The machine <b>${a.node}</b> is under pressure`, a.what.replace('Pressure', '').toLowerCase() + ' is running out']
    case 'node-disk': return [html`The disk of the machine <b>${a.node}</b> is ${a.percent}% full`, 'Kubernetes starts to remove apps when it gets much fuller.']
    default: return [html`The memory of <b>${a.node}</b> is ${a.percent}% used`, 'A new app may not fit.']
  }
}
const where = (c, a) => a.code === 'job' ? link(c.id, 'jobs') : a.node ? link(c.id, 'machines') : a.code === 'dead-address' || a.code === 'no-controller' ? '' : link(c.id, 'map', `${a.ns}/${a.kind}/${a.app}`)

function Problems({ c, list, events }) {
  const [all, set] = useState(false), [more, show] = useState(false)
  const shown = all ? list : list.slice(0, 4)
  return html`<section class="problems"><h2>${list.length ? `${count(list.length, 'thing needs', 'things need')} a look` : 'Nothing is broken right now'}</h2>
    <ul>${shown.map((a, i) => { const [title, text] = say(a); const to = where(c, a); const body = html`<span class=${'mark ' + a.level}><${Icon} name=${a.level === 'down' ? 'close' : 'clock'} size="16" /></span><span><span class="said">${title}</span><small>${text}</small></span>`
      return html`<li key=${i}>${to ? html`<a href=${to}>${body}</a>` : html`<div>${body}</div>`}</li>` })}</ul>
    <div class="row">${list.length > 4 && html`<button class="text" onClick=${() => set(!all)}>${all ? 'Show fewer' : `Show all ${list.length}`}</button>`}${events.length > 0 && html`<button class="text" aria-expanded=${more} onClick=${() => show(!more)}>${more ? 'Hide the warnings' : 'Latest warnings from Kubernetes'}</button>`}</div>
    ${more && html`<${Warnings} c=${c} list=${events.slice(0, 12)} />`}
  </section>`
}

/** The whole cluster in five figures. */
function Pulse({ c, m, own }) {
  const sum = (k) => m.nodes.some((n) => n[k] != null) ? m.nodes.reduce((a, n) => a + (n[k] || 0), 0) : null
  const want = own.filter((l) => !['off', 'dead'].includes(l.state)), well = want.filter((l) => l.state === 'ok' || l.state === 'starting' && l.ready).length
  const up = m.nodes.filter((n) => n.ready).length, pods = own.reduce((a, l) => a + Math.min(l.ready, l.want), 0), asked = own.reduce((a, l) => a + l.want, 0)
  const share = (a, b) => a == null || !b ? null : a / b
  const cpu = share(sum('cpu'), sum('cpuTotal')), mem = share(sum('mem'), sum('memTotal'))
  const cell = (word, big, small, part, to, bad) => html`<a href=${to} class=${bad ? 'ill' : ''}><span>${word}</span><b>${big}<small>${small}</small></b>${part != null && html`<i class="gauge"><i style=${{ transform: `scaleX(${Math.min(1, part)})` }}></i></i>`}</a>`
  return html`<section class="pulse" aria-label="The cluster at a glance">
    ${cell('Apps running', well, ` of ${want.length}`, share(well, want.length), link(c.id, 'map'), well < want.length)}
    ${cell('Pods ready', pods, ` of ${asked}`, share(pods, asked), link(c.id, 'all', 'pods'), pods < asked)}
    ${m.nodes.length > 0 && html`${cell('Machines', up, ` of ${m.nodes.length}`, share(up, m.nodes.length), link(c.id, 'machines'), up < m.nodes.length)}
    ${cell('Processor', cpu == null ? '–' : Math.round(cpu * 100) + '%', cpu == null ? ' needs metrics-server' : ` of ${sum('cpuTotal')} cores`, cpu, link(c.id, 'machines'), cpu > .9)}
    ${cell('Memory', mem == null ? '–' : Math.round(mem * 100) + '%', mem == null ? ' needs metrics-server' : ` of ${bytes(sum('memTotal'))}`, mem, link(c.id, 'machines'), mem > .9)}`}
  </section>`
}

export function MapView({ c, m, refresh }) {
  const [wide, fit] = useState(desk.matches), every = [...new Set([...m.lines.map((l) => l.ns), ...(m.namespaces || [])])].sort(), [ns, pick] = useSpace(c, every)
  useEffect(() => { const f = () => fit(desk.matches); desk.addEventListener('change', f); return () => desk.removeEventListener('change', f) }, [])
  const [find, set] = useState('')
  const [system, show] = useState(false)
  const hit = (l) => !find || [l.name, l.ns, l.kind, ...l.images, ...l.doors.map((d) => d.host), ...l.services.map((s) => s.name), ...l.pods.map((p) => p.reason ? why(p.reason) : '')].join(' ').toLowerCase().includes(find.toLowerCase())
  const here = (x) => !ns || !x.ns || x.ns === ns, alerts = m.alerts.filter(here), events = m.events.filter(here)
  const own = m.lines.filter((l) => !l.system), mine = own.filter(here), theirs = m.lines.filter((l) => l.system)
  const all = system || ns && !own.some((l) => l.ns === ns) ? m.lines : own, spaces = [...new Set(all.map((l) => l.ns))].sort()
  const list = all.filter((l) => hit(l) && (!ns || l.ns === ns))
  const groups = wide ? spaces.map((s) => [s, list.filter((l) => l.ns === s)]).filter(([, l]) => l.length) : [['', list]]
  return html`
    <${Pulse} c=${c} m=${m} own=${mine} />
    ${alerts.length + events.length > 0 && html`<${Problems} key=${ns} c=${c} list=${alerts} events=${events} />`}
    <div class="bar"><h2>${count(mine.filter((l) => l.state !== 'dead').length, 'app')}${mine.some((l) => l.state === 'dead') && html`<small>and ${count(mine.filter((l) => l.state === 'dead').length, 'address', 'addresses')} that ${mine.filter((l) => l.state === 'dead').length === 1 ? 'leads' : 'lead'} nowhere</small>`}</h2>
      <${Space} ns=${ns} pick=${pick} list=${every} />
      <label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="App, address, image or error" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find an app" /></label>
      ${theirs.length > 0 && html`<label class="switch"><input type="checkbox" checked=${system} onChange=${() => show(!system)} /><i></i><span>System apps</span></label>`}
      <a class="plainbtn" href=${link(c.id, 'new', ...(ns ? [ns] : []))}>New</a>
    </div>
    <div class="head" aria-hidden="true"><span><b>App</b></span>${COLUMNS.map(([k, w, term]) => html`<span key=${k}><b>${w}</b> ${term}</span>`)}<span class="use"><b>CPU</b><b>Memory</b></span></div>
    ${list.length ? groups.map(([s, ls]) => html`<section class="space" key=${s}>${s && html`<h3>${s}<span>${ls.length}</span></h3>`}<ul class="lines">${ls.map((l, n) => html`<${App} key=${l.id} c=${c} l=${l} n=${n} refresh=${refresh} />`)}</ul></section>`)
      : html`<${Note} title=${find ? 'No app matches' : 'No apps yet'}>${find ? 'Try a shorter word.' : 'Apply something to this cluster and it appears here.'}<//>`}
    ${m.unread.length > 0 && html`<p class="aside">This sign-in may not read: ${m.unread.map((u) => u.kind).join(', ')}.</p>`}`
}
export { STATE }

export const Warnings = ({ c, list }) => html`<table class="warns list"><thead><tr><th>When</th><th>Object</th><th>What happened</th><th>Times</th></tr></thead><tbody>${list.map((e, i) => { const to = page(c, e.kind, e.kind === 'Node' ? '' : e.ns, e.name, 'events'); return html`<tr key=${i}><td data-label="When">${ago(e.at)} ago</td><td data-label="Object" class="named">${to ? html`<a href=${to} title=${e.name}>${e.name}</a>` : html`<b title=${e.name}>${e.name}</b>`}</td><td data-label="What happened" title=${e.message}>${e.message}</td><td data-label="Times">${e.count || 1}</td></tr>` })}</tbody></table>`
