// The frame: which cluster, which page, and the pages that are not the map.
import { render } from '/vendor/preact.js'
import { html, useState, useEffect, useRef, api, query, route, link, usePoll, Icon, Logo, CLOUD, CLOUD_NAME, Copy, Command, Wait, Note, KNOWN, ago, bytes, cores, count, kubectl } from '/lib.js'
import { MapView } from '/map.js'
import { Detail, Tabs, Yaml, Logs, Meter } from '/detail.js'

const PAGES = [['map', 'Map', 'map'], ['jobs', 'Jobs', 'clock'], ['machines', 'Machines', 'machine'], ['all', 'Everything', 'all']]
const PHASE = { ready: 'Connected', connecting: 'Connecting', error: 'Not connected' }

/** The big name is the switch between clusters. The list unrolls from it. motion-source: micro-24 */
function Switcher({ list, c }) {
  const [open, set] = useState(false), box = useRef()
  useEffect(() => {
    const out = (e) => { if (!box.current?.contains(e.target)) set(false) }, key = (e) => { if (e.key === 'Escape') { set(false) } }
    addEventListener('pointerdown', out); addEventListener('keydown', key)
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', key) }
  }, [])
  const groups = [...new Set(list.map((x) => x.group || 'This computer'))]
  return html`<div class="switcher" ref=${box}>
    <button class="name" aria-expanded=${open} aria-haspopup="true" onClick=${() => set(!open)}>${c && html`<${Logo} name=${CLOUD[c.provider]} size="34" />`}<h1>${c ? c.name : 'Switchyard'}</h1><${Icon} name="down" size="24" /></button>
    <div class="menu" inert=${!open}>${groups.map((g) => html`<section key=${g}><h3>${g}</h3>${list.filter((x) => (x.group || 'This computer') === g).map((x) => html`<a key=${x.id} href=${link(x.id)} aria-current=${x.id === c?.id ? 'page' : null} onClick=${() => set(false)}><${Logo} name=${CLOUD[x.provider]} size="26" /><span><b>${x.name}</b><small>${CLOUD_NAME[x.provider]}${x.version ? ' ' + x.version.replace(/[+-].*/, '') : ''}${x.phase !== 'ready' ? ', ' + PHASE[x.phase].toLowerCase() : ''}</small></span></a>`)}</section>`)}
      <a class="add" href=${link('add')} onClick=${() => set(false)}><${Icon} name="plus" size="22" /><b>Add a cluster</b></a></div>
  </div>`
}

function Lock({ c, refresh }) {
  const [busy, set] = useState(false)
  const flip = async () => { set(true); try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: !c.unlocked }); await refresh() } finally { set(false) } }
  return html`<button class=${'lock' + (c.unlocked ? ' open' : '')} disabled=${busy} onClick=${flip} aria-pressed=${c.unlocked} title=${c.unlocked ? 'Changes are possible. Press to lock.' : 'Only looking. Press to allow changes.'}><${Icon} name=${c.unlocked ? 'unlock' : 'lock'} size="18" /><span>${c.unlocked ? 'Changes on' : 'Only looking'}</span></button>`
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
  return html`<section class="addpage"><h2>Where does the cluster run?</h2>
    <div class="kinds" role="radiogroup" aria-label="Where the cluster runs">${KINDS.map(([k, w, logo]) => html`<label key=${k}><input type="radio" name="kind" checked=${kind === k} onChange=${() => pick(k)} /><${Logo} name=${logo} size="40" /><b>${w}</b></label>`)}</div>
    ${kind === 'server' ? html`<form onSubmit=${save}><p>Switchyard goes in over SSH and finds the cluster by itself. The Kubernetes port stays closed to the internet.</p>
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
  return html`<div class="bar"><h2>${count(list.length, 'job')}</h2>${m.jobs.some((j) => j.system) && html`<label class="switch"><input type="checkbox" checked=${system} onChange=${() => show(!system)} /><i></i><span>System jobs</span></label>`}</div>
    ${say && html`<p class="why" role="alert">${say}</p>`}
    ${!list.length ? html`<${Note} title="No jobs">A CronJob or a Job shows up here with its last runs.<//>` : html`<ul class="jobs">${list.map((j) => html`<li key=${j.ns + j.name}><div class="top"><span><b>${j.name}</b><small>${j.kind === 'CronJob' ? (j.paused ? 'Paused. ' : '') + CRON(j.schedule) + (j.zone ? ` (${j.zone})` : '') : 'Runs once'}, in ${j.ns}</small></span>
        ${j.kind === 'CronJob' && (c.unlocked ? html`<span class="row"><button class="plainbtn" disabled=${!!busy} onClick=${() => act(j, 'run')}>${busy === j.ns + j.name ? 'Working' : 'Run now'}</button><button class="text" disabled=${!!busy} onClick=${() => act(j, j.paused ? 'resume' : 'pause')}>${j.paused ? 'Resume' : 'Pause'}</button></span>` : html`<small class="aside">Unlock to run it</small>`)}</div>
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

function Table({ c, kind, rest, kinds }) {
  const [ns, name] = rest
  const path = `/c/${c.id}/table?` + query({ group: kind.group, version: kind.version, plural: kind.plural })
  const [t, error] = usePoll(path, 8000), [find, set] = useState('')
  const base = [c.id, 'all', kind.group ? `${kind.plural}.${kind.group}` : kind.plural]
  if (name) return html`<a class="crumb" href=${link(...base)}><${Icon} name="back" size="18" />${kind.kind}</a><h2 class="objname">${name}</h2><${Yaml} c=${c} at=${{ group: kind.group, version: kind.version, plural: kind.plural, ns: ns === '-' ? '' : ns, name }} /><${Command} text=${kubectl(c, 'get', base[2], name, ...(ns === '-' ? [] : ['-n', ns]), '-o', 'yaml')} />`
  const rows = (t?.rows || []).filter((r) => !find || (r.ns + ' ' + r.cells.join(' ')).toLowerCase().includes(find.toLowerCase()))
  return html`<a class="crumb" href=${link(c.id, 'all')}><${Icon} name="back" size="18" />Everything</a>
    <div class="bar"><h2>${kind.kind}</h2><label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Find in this list" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find in this list" /></label></div>
    ${KNOWN.find(([k]) => k === kind.kind) && html`<p class="aside">${KNOWN.find(([k]) => k === kind.kind)[1]}</p>`}
    ${error && !t ? html`<${Note} title="This list could not be read">${error}<//>` : !t ? html`<${Wait}>Reading<//>` : !rows.length ? html`<${Note} title=${find ? 'No match' : 'None'}>${find ? 'Try a shorter word.' : 'The cluster has none of these.'}<//>` : html`<div class="scroll" tabindex="0" role="region" aria-label=${kind.kind}><table><thead><tr>${kind.namespaced && html`<th>Namespace</th>`}${t.columns.map((x) => html`<th>${x}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr key=${r.ns + '/' + r.name}>${kind.namespaced && html`<td>${r.ns}</td>`}${r.cells.map((x, i) => html`<td>${i === 0 ? html`<a href=${link(...base, r.ns || '-', r.name)}>${String(x)}</a>` : /^\d{4}-\d\d-\d\dT/.test(x) ? ago(x) : String(x ?? '')}</td>`)}</tr>`)}</tbody></table></div>`}
    ${t?.more > 0 && html`<p class="aside">${t.more} more are not shown.</p>`}<${Command} text=${kubectl(c, 'get', base[2], ...(kind.namespaced ? ['-A'] : []))} />`
}
function Everything({ c, m, rest }) {
  const [kinds, error] = usePoll(`/c/${c.id}/kinds`, 0), [find, set] = useState('')
  const [helm] = usePoll(`/c/${c.id}/helm`, 0)
  if (error) return html`<${Note} title="The kinds could not be read">${error}<//>`
  if (!kinds) return html`<${Wait}>Asking the cluster what it knows<//>`
  if (rest[0]) { const k = kinds.find((k) => (k.group ? `${k.plural}.${k.group}` : k.plural) === rest[0]); return k ? html`<${Table} key=${rest[0]} c=${c} kind=${k} rest=${rest.slice(1)} />` : html`<${Note} title="This cluster does not know that kind" />` }
  const to = (k) => link(c.id, 'all', k.group ? `${k.plural}.${k.group}` : k.plural)
  const hit = (k) => !find || (k.kind + k.group).toLowerCase().includes(find.toLowerCase())
  const builtin = (k) => !k.group.includes('.') || k.group.endsWith('.k8s.io')
  const known = KNOWN.map(([n, text]) => { const k = kinds.find((k) => k.kind === n && builtin(k)); return k && { ...k, text } }).filter((k) => k && hit(k))
  const other = kinds.filter((k) => hit(k) && !known.some((x) => x.kind === k.kind && x.group === k.group)).sort((a, b) => builtin(a) - builtin(b) || a.group.localeCompare(b.group) || a.kind.localeCompare(b.kind))
  return html`<div class="bar"><h2>Everything in ${c.name}</h2><label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Find a kind" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find a kind" /></label></div>
    <ul class="known">${known.map((k) => html`<li key=${k.kind}><a href=${to(k)}><b>${k.kind}</b><span>${k.text}</span></a></li>`)}</ul>
    ${other.length > 0 && html`<h2>Rarely needed</h2><ul class="other">${other.map((k) => html`<li key=${k.group + k.kind}><a href=${to(k)}><b>${k.kind}</b><small>${k.group || 'core'}</small></a></li>`)}</ul>`}
    ${helm?.length > 0 && !find && html`<h2>Installed with Helm</h2><ul class="disks">${helm.map((h) => html`<li key=${h.ns + h.name}><span><b>${h.name}</b><small>${h.chart} ${h.version} in ${h.ns}, ${h.status}</small></span><span class="num">Revision ${h.revision}</span></li>`)}</ul>`}
    ${m.events.length > 0 && !find && html`<h2>Latest warnings</h2><ul class="events">${m.events.slice(0, 15).map((e, i) => html`<li key=${i}><b>${e.name}</b><span>${e.message}</span><small>${e.reason}, ${ago(e.at)} ago${e.count > 1 ? `, ${e.count} times` : ''}</small></li>`)}</ul>`}`
}

function Cluster({ c, r, refreshList }) {
  const [m, error, again] = usePoll(c.phase === 'ready' ? `/c/${c.id}/map` : '', 5000, [c.phase])
  const refresh = () => Promise.all([again(), refreshList()])
  const open = r.tab === 'map' && r.rest[0]
  const l = open && m?.lines.find((l) => l.id === r.rest[0])
  if (c.phase === 'connecting') return html`<${Wait}>Connecting to ${c.name}${c.via === 'ssh' ? ' over SSH' : ''}<//>`
  if (c.phase === 'error') return html`<${Broken} c=${c} refresh=${refreshList} />`
  if (!m) return error ? html`<${Note} title="The cluster could not be read">${error}<//>` : html`<${Wait}>Drawing the map of ${c.name}<//>`
  const cc = { ...c, provider: m.provider && CLOUD[m.provider] ? m.provider : c.provider }
  return html`${error && html`<p class="why">${error}</p>`}
    ${r.tab === 'jobs' ? html`<${Jobs} c=${cc} m=${m} refresh=${refresh} />` : r.tab === 'machines' ? html`<${Machines} c=${cc} m=${m} />` : r.tab === 'all' ? html`<${Everything} c=${cc} m=${m} rest=${r.rest} />` : html`<${MapView} c=${cc} m=${m} refresh=${refresh} />`}
    ${open && (l ? html`<${Detail} c=${cc} l=${l} view=${r.rest[1] || ''} refresh=${refresh} close=${() => { location.hash = link(c.id, 'map') }} />` : html`<aside class="detail"><header><span><h2>This app is gone</h2></span><a class="mini shut" href=${link(c.id, 'map')} aria-label="Close"><${Icon} name="close" /></a></header></aside>`)}`
}

function App() {
  const [r, set] = useState(route()), [d, error, refresh] = usePoll('/clusters', 4000)
  useEffect(() => { const f = () => set(route()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const list = d?.clusters || []
  const adding = r.cluster === 'add'
  const c = adding ? null : list.find((x) => x.id === r.cluster) || list.find((x) => x.phase === 'ready') || list[0]
  const tab = PAGES.some(([k]) => k === r.tab) ? r.tab : 'map'
  useEffect(() => { document.title = c ? `${c.name} on Switchyard` : 'Switchyard'; document.body.classList.toggle('detailed', tab === 'map' && !!r.rest[0]) }, [c?.name, tab, r.rest[0]])
  useEffect(() => { scrollTo(0, 0) }, [c?.id, tab, r.tab === 'all' && r.rest.join('/')])
  if (!d) return html`<main>${error ? html`<${Note} title="No connection">${error}<//>` : html`<${Wait}>Starting<//>`}</main>`
  return html`<header class="top"><${Switcher} list=${list} c=${c} />${c?.phase === 'ready' && html`<nav class="pages" aria-label="Pages">${PAGES.map(([k, w, i]) => html`<a key=${k} href=${link(c.id, k)} aria-current=${k === tab ? 'page' : null}><${Icon} name=${i} size="22" /><span>${w}</span></a>`)}</nav><${Lock} c=${c} refresh=${refresh} />`}</header>
    <main>${adding || !c ? html`<${Add} refresh=${refresh} />` : html`<${Cluster} key=${c.id} c=${c} r=${{ ...r, tab }} refreshList=${refresh} />`}</main>`
}
render(html`<${App} />`, document.getElementById('app'))
