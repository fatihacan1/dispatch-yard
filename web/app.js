// The frame: which cluster, which page, and the pages that are not the map.
import { render } from '/vendor/preact.js'
import { html, useState, useEffect, useRef, api, query, route, link, usePoll, Icon, Logo, DEMO, CLOUD, CLOUD_NAME, Copy, Command, Wait, Note, KNOWN, ago, bytes, cores, count, kubectl } from '/lib.js'
import { MapView } from '/map.js'
import { Detail, Tabs, Yaml, Logs, Meter } from '/detail.js'

const PAGES = [['map', 'Apps', 'map'], ['jobs', 'Jobs', 'clock'], ['machines', 'Machines', 'machine'], ['all', 'Resources', 'all']]
const PHASE = { ready: 'Connected', connecting: 'Connecting', error: 'Not connected' }

/** The big name is the switch between clusters. The list unrolls from it. motion-source: micro-24 */
function Switcher({ list, c }) {
  const [open, set] = useState(false), box = useRef()
  useEffect(() => {
    const out = (e) => { if (!box.current?.contains(e.target)) set(false) }, key = (e) => { if (e.key === 'Escape') { set(false) } }
    addEventListener('pointerdown', out); addEventListener('keydown', key)
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', key) }
  }, [])
  list = [...list, DEMO]
  const groups = [...new Set(list.map((x) => x.group || 'This computer'))]
  return html`<div class="switcher" ref=${box}>
    <button class="name" aria-expanded=${open} aria-haspopup="true" onClick=${() => set(!open)}>${c && html`<${Logo} name=${CLOUD[c.provider]} size="34" />`}<h1>${c ? c.name : 'Yard'}</h1><${Icon} name="down" size="20" /></button>
    <div class="menu" inert=${!open}>${groups.map((g) => html`<section key=${g}><h3>${g}</h3>${list.filter((x) => (x.group || 'This computer') === g).map((x) => html`<a key=${x.id} href=${link(x.id)} aria-current=${x.id === c?.id ? 'page' : null} onClick=${() => set(false)}><${Logo} name=${CLOUD[x.provider]} size="26" /><span><b>${x.name}</b><small>${CLOUD_NAME[x.provider]}${x.version ? ' ' + x.version.replace(/[+-].*/, '') : ''}${x.phase !== 'ready' ? ', ' + PHASE[x.phase].toLowerCase() : ''}</small></span></a>`)}</section>`)}
      <a class="add" href=${link('add')} onClick=${() => set(false)}><${Icon} name="plus" size="22" /><b>Add a cluster</b></a></div>
  </div>`
}

function Lock({ c, refresh }) {
  const [busy, set] = useState(false)
  const flip = async () => { set(true); try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: !c.unlocked }); await refresh() } finally { set(false) } }
  return html`<button class=${'lock' + (c.unlocked ? ' open' : '')} disabled=${busy} onClick=${flip} aria-pressed=${c.unlocked} title=${c.unlocked ? 'Changes are possible. Press to lock.' : 'Read-only. Press to allow changes.'}><${Icon} name=${c.unlocked ? 'unlock' : 'lock'} size="18" /><span>${c.unlocked ? 'Changes on' : 'Read-only'}</span></button>`
}

function Broken({ c, refresh }) {
  const key = /publickey/i.test(c.error)
  const [path, set] = useState(''), [say, tell] = useState('')
  const save = async (e) => { e.preventDefault(); tell(''); try { await api(`/clusters/${c.id}`, 'PATCH', { sshKey: path }); await refresh() } catch (x) { tell(x.message) } }
  return html`<div class="note big"><h2>${c.name} does not answer</h2><p>${key ? `The server ${c.host} does not accept the SSH keys of this computer. Choose the key that opens it.` : c.error}</p>
    ${key && html`<form onSubmit=${save}><label class="field"><span>Path of the private key</span><input value=${path} onInput=${(e) => set(e.target.value)} placeholder="~/.ssh/id_ed25519" required /></label><button class="main">Use this key</button></form>`}
    ${say && html`<p class="why" role="alert">${say}</p>`}
    <div class="row"><button class=${key ? 'text' : 'main'} onClick=${() => api(`/clusters/${c.id}/retry`, 'POST').then(refresh)}>Try again now</button><${Forget} c=${c} refresh=${refresh} /></div></div>`
}
function Forget({ c, refresh }) {
  const [sure, set] = useState(false)
  return sure ? html`<button class="text bad" onClick=${async () => { await api(`/clusters/${c.id}`, 'DELETE'); location.hash = '#/'; refresh() }}>Yes, take ${c.name} off this list</button>` : html`<button class="text" onClick=${() => set(true)}>Remove from the list</button>`
}

function Add({ refresh }) {
  const [kind, pick] = useState('server'), [f, set] = useState({ name: '', ssh: '', sshKey: '', group: '' }), [say, tell] = useState(''), [x, put] = useState({ a: '', b: '', c: '' })
  const KINDS = [['server', 'Own server', 'k3s'], ['aws', 'AWS', 'aws'], ['azure', 'Azure', 'azure'], ['gcp', 'Google Cloud', 'gcp']]
  const CLI = {
    aws: { ask: ['Cluster', 'Region'], cmd: (a, b) => `aws eks update-kubeconfig --name ${a || 'CLUSTER'} --region ${b || 'eu-central-1'}`, need: 'the AWS CLI, signed in' },
    azure: { ask: ['Cluster', 'Resource group'], cmd: (a, b) => `az aks get-credentials --name ${a || 'CLUSTER'} --resource-group ${b || 'GROUP'}`, need: 'the Azure CLI, signed in' },
    gcp: { ask: ['Cluster', 'Region', 'Project'], cmd: (a, b, c) => `gcloud container clusters get-credentials ${a || 'CLUSTER'} --region ${b || 'europe-west1'}${c ? ' --project ' + c : ''}`, need: 'gcloud with the gke-gcloud-auth-plugin' },
  }[kind]
  const save = async (e) => { e.preventDefault(); tell(''); const [, host, port] = /^(.*?)(?::(\d+))?$/.exec(f.ssh.trim()); try { const r = await api('/clusters', 'POST', { ...f, ssh: host, sshPort: port ? +port : null }); await refresh(); location.hash = link(r.id) } catch (x) { tell(x.message) } }
  const field = (k, label, more) => html`<label class="field"><span>${label}</span><input value=${f[k]} onInput=${(e) => set({ ...f, [k]: e.target.value })} ...${more} /></label>`
  return html`<section class="addpage"><h2>Where does the cluster run?</h2><p class="aside">No cluster at hand? <a href=${link('demo')}>Look at the example</a>.</p>
    <div class="kinds" role="radiogroup" aria-label="Where the cluster runs">${KINDS.map(([k, w, logo]) => html`<label key=${k}><input type="radio" name="kind" checked=${kind === k} onChange=${() => pick(k)} /><${Logo} name=${logo} size="40" /><b>${w}</b></label>`)}</div>
    ${kind === 'server' ? html`<form onSubmit=${save}><p>Yard goes in over SSH and finds the cluster by itself. The Kubernetes port stays closed to the internet.</p>
      ${field('name', 'Name', { placeholder: 'Shop', required: true })}${field('ssh', 'SSH address', { placeholder: 'root@203.0.113.10', required: true, autocapitalize: 'off', spellcheck: false })}${field('sshKey', 'Private key, if not your usual one', { placeholder: '~/.ssh/id_ed25519', spellcheck: false })}${field('group', 'Group, if you like', { placeholder: 'Work' })}
      ${say && html`<p class="why" role="alert">${say}</p>`}<button class="main">Connect</button></form>`
    : html`<div class="cli"><p>Run this once in a terminal. The cluster then appears in the list by itself. You need ${CLI.need}.</p>
      ${CLI.ask.map((w, i) => html`<label class="field"><span>${w}</span><input spellcheck="false" value=${x['abc'[i]]} onInput=${(e) => put({ ...x, ['abc'[i]]: e.target.value })} /></label>`)}<${Command} text=${CLI.cmd(x.a, x.b, x.c)} /></div>`}
  </section>`
}

const CRON = (s = '') => {
  const [m, h, d, mo, w] = s.split(/\s+/), two = (n) => String(n).padStart(2, '0'), num = /^\d+$/
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  if (s.startsWith('@')) return 'Every ' + s.slice(1).replace('ly', '').replace('dai', 'day')
  if ([d, mo, w].every((x) => x === '*')) {
    if (m === '*' && h === '*') return 'Every minute'
    if (/^\*\/\d+$/.test(m) && h === '*') return `Every ${m.slice(2)} minutes`
    if (num.test(m) && h === '*') return `Every hour at :${two(m)}`
    if (num.test(m) && /^\*\/\d+$/.test(h)) return `Every ${h.slice(2)} hours`
    if (num.test(m) && num.test(h)) return `Every day at ${two(h)}:${two(m)}`
  }
  if (num.test(m) && num.test(h) && d === '*' && mo === '*' && num.test(w)) return `Every ${days[w]} at ${two(h)}:${two(m)}`
  return s
}
function Jobs({ c, m, refresh }) {
  const [system, show] = useState(false), [log, read] = useState(null), [busy, set] = useState(''), [say, tell] = useState('')
  const list = m.jobs.filter((j) => system || !j.system)
  const act = async (j, verb) => { set(j.ns + j.name); tell(''); try { await api(`/c/${c.id}/act`, 'POST', { verb, kind: j.kind, ns: j.ns, name: j.name }); await refresh() } catch (e) { tell(e.message) } set('') }
  const RUN = { done: 'Done', failed: 'Failed', running: 'Running' }
  return html`<div class="bar"><h2>${count(list.length, 'job')}${!c.unlocked && list.length > 0 && html`<small>Unlock the cluster to run or pause one</small>`}</h2>${m.jobs.some((j) => j.system) && html`<label class="switch"><input type="checkbox" checked=${system} onChange=${() => show(!system)} /><i></i><span>System jobs</span></label>`}</div>
    ${say && html`<p class="why" role="alert">${say}</p>`}
    ${!list.length ? html`<${Note} title="No jobs">A CronJob or a Job shows up here with its last runs.<//>` : html`<ul class="jobs">${list.map((j) => html`<li key=${j.ns + j.name}><div class="top"><span><b>${j.name}</b><small>${j.kind === 'CronJob' ? (j.paused ? 'Paused. ' : '') + CRON(j.schedule) + (j.zone ? ` (${j.zone})` : '') : 'Runs once'}, in ${j.ns}</small></span>
        ${j.kind === 'CronJob' && (c.unlocked && html`<span class="row"><button class="plainbtn" disabled=${!!busy} onClick=${() => act(j, 'run')}>${busy === j.ns + j.name ? 'Working' : 'Run now'}</button><button class="text" disabled=${!!busy} onClick=${() => act(j, j.paused ? 'resume' : 'pause')}>${j.paused ? 'Resume' : 'Pause'}</button></span>`)}</div>
      ${j.runs.length ? html`<ol class="runs">${j.runs.slice(0, 5).map((r) => html`<li key=${r.name}><button disabled=${!r.pods.length} aria-expanded=${log === r.name} onClick=${() => read(log === r.name ? null : r.name)}><b class=${r.state}>${RUN[r.state]}</b><span>${ago(r.started)} ago${r.ended ? `, took ${ago(new Date(Date.now() - (new Date(r.ended) - new Date(r.started))))}` : ''}</span></button>${log === r.name && html`<${Logs} c=${c} ns=${j.ns} pods=${r.pods.map((name) => ({ name, containers: [] }))} cmd=${kubectl(c, 'logs', 'job/' + r.name, '-n', j.ns)} />`}</li>`)}</ol>` : html`<p class="aside">It has not run yet.</p>`}</li>`)}</ul>`}`
}

function Machines({ c, m }) {
  const bar = (word, used, size, f) => html`<div class="load"><span>${word}</span><b>${used == null ? 'Unknown' : `${f(used)} of ${f(size)}`}</b>${used != null && html`<${Meter} used=${used} size=${size} />`}</div>`
  return html`<div class="bar"><h2>${count(m.nodes.length, 'machine')}</h2></div>
    <ul class="machines">${m.nodes.map((n) => html`<li key=${n.name}><div class="top"><${Logo} name=${CLOUD[c.provider]} size="36" /><span><b>${n.name}</b><small>${n.ready ? 'Ready' : 'Does not answer'}${n.cordoned ? ', takes no new apps' : ''}, ${n.kubelet}</small></span></div>
      ${bar('Processor', n.cpu, n.cpuTotal, (x) => cores(x))}${bar('Memory', n.mem, n.memTotal, bytes)}${bar('Disk', n.disk?.used, n.disk?.size, bytes)}${bar('Pods', n.pods, n.podsMax, (x) => x)}
      <p class="aside">${[n.os, n.machine, n.zone, n.ip].filter(Boolean).join(', ')}</p></li>`)}</ul>
    ${!m.metrics && html`<p class="aside">This cluster has no metrics-server, so processor and memory use are unknown.</p>`}
    <div class="bar"><h2>${count(m.disks.length, 'disk')}</h2></div>
    ${m.disks.length > 0 && html`<ul class="disks">${m.disks.map((d) => html`<li key=${d.ns + d.name}><span><b>${d.name}</b><small>${d.ns}${d.class ? ', ' + d.class : ''}${d.inUse ? '' : ', no app uses it'}</small></span><span class="num">${d.used != null ? `${bytes(d.used)} of ` : ''}${bytes(d.size)}</span>${d.used != null && html`<${Meter} used=${d.used} size=${d.size} />`}</li>`)}</ul>`}`
}

function Table({ c, m, kind, rest }) {
  const [ns, name] = rest
  const path = `/c/${c.id}/table?` + query({ group: kind.group, version: kind.version, plural: kind.plural })
  const [t, error] = usePoll(path, 8000), [find, set] = useState('')
  const base = [c.id, 'all', kind.group ? `${kind.plural}.${kind.group}` : kind.plural]
  const app = name && (kind.kind === 'Pod' ? m.lines.find((l) => l.ns === ns && l.pods.some((p) => p.name === name)) : m.lines.find((l) => l.kind === kind.kind && l.ns === ns && l.name === name))
  if (name) return html`<a class="crumb" href=${link(...base)}><${Icon} name="back" size="18" />${kind.kind}</a><h2 class="objname">${name}</h2>${app && html`<nav class="row toapp" aria-label="Its app">${[['', `Open ${app.name}`], ['logs', 'Logs'], ['shell', 'Shell']].map(([v, w]) => html`<a class="plainbtn" key=${w} href=${link(c.id, 'map', app.id, ...(v ? [v] : []))}>${w}</a>`)}</nav>`}<${Yaml} c=${c} at=${{ group: kind.group, version: kind.version, plural: kind.plural, ns: ns === '-' ? '' : ns, name }} /><${Command} text=${kubectl(c, 'get', base[2], name, ...(ns === '-' ? [] : ['-n', ns]), '-o', 'yaml')} />`
  const rows = (t?.rows || []).filter((r) => !find || (r.ns + ' ' + r.cells.join(' ')).toLowerCase().includes(find.toLowerCase()))
  return html`<div class="bar"><h2>${kind.kind}</h2><label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder=${kind.namespaced ? 'Name or namespace' : 'Name'} value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find in this list" /></label></div>
    ${KNOWN.find(([k]) => k === kind.kind) && html`<p class="aside">${KNOWN.find(([k]) => k === kind.kind)[1]}</p>`}
    ${error && !t ? html`<${Note} title="This list could not be read">${error}<//>` : !t ? html`<${Wait}>Reading<//>` : !rows.length ? html`<${Note} title=${find ? 'No match' : 'None'}>${find ? 'Try a shorter word.' : 'The cluster has none of these.'}<//>` : html`<div class="scroll" tabindex="0" role="region" aria-label=${kind.kind}><table><thead><tr>${kind.namespaced && html`<th>Namespace</th>`}${t.columns.map((x) => html`<th>${x}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr key=${r.ns + '/' + r.name}>${kind.namespaced && html`<td>${r.ns}</td>`}${r.cells.map((x, i) => html`<td class=${/^(CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Error|Failed|Pending|Degraded|OutOfSync|NotReady|Lost)$/.test(x) || /^(\d+)\/(\d+)$/.test(x) && x.split('/')[0] !== x.split('/')[1] ? 'bad' : ''}>${i === 0 ? html`<a href=${link(...base, r.ns || '-', r.name)}>${String(x)}</a>` : /^\d{4}-\d\d-\d\dT/.test(x) ? ago(x) : String(x ?? '')}</td>`)}</tr>`)}</tbody></table></div>`}
    ${t?.more > 0 && html`<p class="aside">${t.more} more are not shown.</p>`}<${Command} text=${kubectl(c, 'get', base[2], ...(kind.namespaced ? ['-A'] : []))} />`
}
/** The kinds worth finding fast, sorted by what they are for. Every group is one line, every kind a stop with its count. */
const GROUPS = [
  ['Workloads', '--l0', ['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob', 'HorizontalPodAutoscaler']],
  ['Network', '--l1', ['Ingress', 'Service', 'NetworkPolicy', 'Gateway', 'HTTPRoute', 'IngressClass']],
  ['Configuration', '--l2', ['ConfigMap', 'Secret', 'ResourceQuota', 'LimitRange']],
  ['Storage', '--l4', ['PersistentVolumeClaim', 'PersistentVolume', 'StorageClass', 'VolumeSnapshot']],
  ['Access', '--l3', ['ServiceAccount', 'Role', 'RoleBinding', 'ClusterRole', 'ClusterRoleBinding']],
  ['Cluster', '--l5', ['Node', 'Namespace', 'Event', 'CustomResourceDefinition', 'PriorityClass']],
]
const SHORT = { HorizontalPodAutoscaler: 'Autoscaler', PersistentVolumeClaim: 'Volume claim', PersistentVolume: 'Volume', CustomResourceDefinition: 'Custom kinds', ClusterRoleBinding: 'Cluster role binding', ClusterRole: 'Cluster role', RoleBinding: 'Role binding', ServiceAccount: 'Service account', StorageClass: 'Storage class', PriorityClass: 'Priority class', IngressClass: 'Ingress class', NetworkPolicy: 'Network policy', ResourceQuota: 'Resource quota', LimitRange: 'Limit range', VolumeSnapshot: 'Snapshot' }
const idOf = (k) => k.group ? `${k.plural}.${k.group}` : k.plural
const builtin = (k) => !k.group.includes('.') || k.group.endsWith('.k8s.io')
function sorted(kinds) {
  const seen = new Set()
  const groups = GROUPS.map(([name, color, list]) => ({ name, color, kinds: list.map((n) => kinds.find((k) => k.kind === n && builtin(k) && k.group !== 'events.k8s.io')).filter(Boolean) }))
  groups.forEach((g) => g.kinds.forEach((k) => seen.add(idOf(k))))
  const rest = kinds.filter((k) => !seen.has(idOf(k)))
  return { groups: groups.filter((g) => g.kinds.length), addons: rest.filter((k) => !builtin(k)), rare: rest.filter(builtin) }
}
function Board({ c, groups, counts }) {
  return html`<div class="board">${groups.map((g) => html`<section key=${g.name} style=${{ '--c': `var(${g.color})` }}><h3>${g.name}</h3><ul>${g.kinds.map((k) => { const n = counts?.[idOf(k)]; return html`<li key=${idOf(k)} class=${n === 0 ? 'none' : ''}><a href=${link(c.id, 'all', idOf(k))} title=${(KNOWN.find(([x]) => x === k.kind) || [])[1] || k.group}><span class="ring"></span><span>${SHORT[k.kind] || k.kind}</span><b>${n ?? ''}</b></a></li>` })}</ul></section>`)}</div>`
}
function Everything({ c, m, rest }) {
  const [kinds, error] = usePoll(`/c/${c.id}/kinds`, 0), [find, set] = useState(''), [more, show] = useState(false)
  const [helm] = usePoll(`/c/${c.id}/helm`, 0), [counts] = usePoll(`/c/${c.id}/counts`, 30000)
  if (error) return html`<${Note} title="The kinds could not be read">${error}<//>`
  if (!kinds) return html`<${Wait}>Asking the cluster what it has<//>`
  const { groups, addons, rare } = sorted(kinds)
  if (rest[0]) {
    const k = kinds.find((k) => idOf(k) === rest[0]); if (!k) return html`<${Note} title="This cluster does not know that kind" />`
    const near = groups.find((g) => g.kinds.includes(k)) || { name: 'Add-ons', color: '--l6', kinds: addons.includes(k) ? addons.slice(0, 10) : [k] }
    return html`<nav class="near" aria-label=${near.name} style=${{ '--c': `var(${near.color})` }}><a class="up" href=${link(c.id, 'all')}><${Icon} name="back" size="18" />All</a>${near.kinds.map((x) => html`<a key=${idOf(x)} href=${link(c.id, 'all', idOf(x))} aria-current=${x === k ? 'page' : null}>${SHORT[x.kind] || x.kind}<b>${counts?.[idOf(x)] ?? ''}</b></a>`)}</nav><${Table} key=${rest[0]} c=${c} m=${m} kind=${k} rest=${rest.slice(1)} />`
  }
  const word = find.trim().toLowerCase(), fits = (...w) => w.join(' ').toLowerCase().includes(word)
  const used = addons.filter((k) => counts?.[idOf(k)] > 0).sort((a, b) => counts[idOf(b)] - counts[idOf(a)])
  const board = used.length ? [...groups, { name: 'Add-ons', color: '--l6', kinds: used.slice(0, 8) }] : groups
  const hidden = [...rare, ...addons.filter((k) => !used.slice(0, 8).includes(k))]
  const at = (plural, ns, name) => link(c.id, 'all', plural, ns, name)
  const found = !word ? [] : [
    ...kinds.filter((k) => fits(k.kind, SHORT[k.kind] || '')).map((k) => [k.kind, 'All of them', link(c.id, 'all', idOf(k))]),
    ...m.lines.filter((l) => fits(l.name, l.ns)).map((l) => [l.name, `${l.kind} in ${l.ns}`, link(c.id, 'map', l.id)]),
    ...m.lines.flatMap((l) => l.pods.filter((p) => fits(p.name)).map((p) => [p.name, `Pod in ${l.ns}`, at('pods', l.ns, p.name)])),
    ...m.lines.flatMap((l) => l.doors.filter((d) => fits(d.host, d.name)).map((d) => [d.host || d.name, `${d.via} in ${l.ns}`, link(c.id, 'map', l.id)])),
    ...m.disks.filter((d) => fits(d.name)).map((d) => [d.name, `Volume claim in ${d.ns}`, at('persistentvolumeclaims', d.ns, d.name)]),
  ]
  return html`<div class="bar first"><label class="find big"><${Icon} name="search" size="20" /><input type="search" placeholder="Find a pod, an app, an address, a volume" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find anything" /></label></div>
    ${word ? (found.length ? html`<ul class="found">${found.slice(0, 40).map(([n, t, to], i) => html`<li key=${i}><a href=${to}><b>${n}</b><small>${t}</small></a></li>`)}</ul>${found.length > 40 && html`<p class="aside">${found.length - 40} more. Type a longer word.</p>`}` : html`<${Note} title="Nothing found">Try a shorter word.<//>`)
    : html`<${Board} c=${c} groups=${board} counts=${counts} />
      ${hidden.length > 0 && html`<button class="text" aria-expanded=${more} onClick=${() => show(!more)}>${more ? 'Hide the rare kinds' : `Show ${hidden.length} rare kinds`}</button>${more && html`<p class="rare">${hidden.map((k) => html`<a key=${idOf(k)} href=${link(c.id, 'all', idOf(k))} title=${k.group}>${k.kind}${counts?.[idOf(k)] ? html`<b>${counts[idOf(k)]}</b>` : ''}</a>`)}</p>`}`}
      <div class="pair">
        ${helm?.length > 0 && html`<section><h2>Installed with Helm</h2><table><thead><tr><th>Release</th><th>Version</th><th>Namespace</th><th>Status</th></tr></thead><tbody>${helm.map((h) => html`<tr key=${h.ns + h.name}><td><b>${h.name}</b></td><td>${h.version}</td><td>${h.ns}</td><td class=${h.status === 'deployed' ? '' : 'bad'}>${h.status}</td></tr>`)}</tbody></table></section>`}
        ${m.events.length > 0 && html`<section><h2>Latest warnings</h2><table class="warns"><thead><tr><th>When</th><th>Object</th><th>What happened</th><th>Times</th></tr></thead><tbody>${m.events.slice(0, 10).map((e, i) => html`<tr key=${i}><td>${ago(e.at)}</td><td><b title=${e.name}>${e.name}</b></td><td title=${e.message}>${e.message}</td><td>${e.count || 1}</td></tr>`)}</tbody></table></section>`}
      </div>`}`
}

function Cluster({ c, r, refreshList }) {
  const [m, error, again] = usePoll(c.phase === 'ready' ? `/c/${c.id}/map` : '', 5000, [c.phase])
  const refresh = () => Promise.all([again(), refreshList()])
  const open = r.tab === 'map' && r.rest[0]
  const l = open && m?.lines.find((l) => l.id === r.rest[0])
  if (c.phase === 'connecting') return html`<${Wait}>Connecting to ${c.name}${c.via === 'ssh' ? ' over SSH' : ''}<//>`
  if (c.phase === 'error') return html`<${Broken} c=${c} refresh=${refreshList} />`
  if (!m) return error ? html`<${Note} title="The cluster could not be read">${error}<//>` : html`<${Wait}>Reading ${c.name}<//>`
  const cc = { ...c, provider: m.provider && CLOUD[m.provider] ? m.provider : c.provider }
  return html`${error && html`<p class="why">${error}</p>`}
    ${r.tab === 'jobs' ? html`<${Jobs} c=${cc} m=${m} refresh=${refresh} />` : r.tab === 'machines' ? html`<${Machines} c=${cc} m=${m} />` : r.tab === 'all' ? html`<${Everything} c=${cc} m=${m} rest=${r.rest} />` : html`<${MapView} c=${cc} m=${m} refresh=${refresh} />`}
    ${open && (l ? html`<${Detail} c=${cc} l=${l} view=${r.rest[1] || ''} refresh=${refresh} close=${() => { location.hash = link(c.id, 'map') }} />` : html`<aside class="detail"><header><span><h2>This app is gone</h2></span><a class="mini shut" href=${link(c.id, 'map')} aria-label="Close"><${Icon} name="close" /></a></header></aside>`)}`
}

function App() {
  const [r, set] = useState(route()), [d, error, refresh] = usePoll('/clusters', 4000)
  useEffect(() => { const f = () => set(route()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const first = useRef('')
  // Yard was updated while this page was open: load the new page, unless somebody is typing in it.
  useEffect(() => { if (!d?.page) return; first.current ||= d.page; if (first.current !== d.page && !document.querySelector('.term, textarea')) location.reload() }, [d])
  const list = d?.clusters || []
  const adding = r.cluster === 'add'
  const c = adding ? null : r.cluster === 'demo' ? DEMO : list.find((x) => x.id === r.cluster) || list.find((x) => x.phase === 'ready') || list[0]
  const tab = PAGES.some(([k]) => k === r.tab) ? r.tab : 'map'
  useEffect(() => { document.title = c ? `${c.name} on Yard` : 'Yard'; document.body.classList.toggle('detailed', tab === 'map' && !!r.rest[0]) }, [c?.name, tab, r.rest[0]])
  useEffect(() => { scrollTo(0, 0) }, [c?.id, tab, r.tab === 'all' && r.rest.join('/')])
  if (!d) return html`<main>${error ? html`<${Note} title="No connection">${error}<//>` : html`<${Wait}>Starting<//>`}</main>`
  return html`<header class="top"><${Switcher} list=${list} c=${c} />${c?.phase === 'ready' && html`<nav class="pages" aria-label="Pages">${PAGES.map(([k, w, i]) => html`<a key=${k} href=${link(c.id, k)} aria-current=${k === tab ? 'page' : null}><${Icon} name=${i} size="22" /><span>${w}</span></a>`)}</nav><${Lock} c=${c} refresh=${refresh} />`}</header>
    <main>${adding || !c ? html`<${Add} refresh=${refresh} />` : html`<${Cluster} key=${c.id} c=${c} r=${{ ...r, tab }} refreshList=${refresh} />`}</main>`
}
render(html`<${App} />`, document.getElementById('app'))
