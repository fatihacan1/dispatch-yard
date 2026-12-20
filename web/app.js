// The frame: which cluster, which page, and the pages that are not the map.
import { render } from '/vendor/preact.js'
import { html, useState, useEffect, useRef, api, query, route, link, usePoll, Icon, Logo, DEMO, CLOUD, CLOUD_NAME, Copy, Command, Wait, Note, Space, useSpace, KNOWN, ago, bytes, cores, count, kubectl } from '/lib.js'
import { MapView, Warnings } from '/map.js'
import { ObjectPage, New } from '/object.js'
import { Detail, Logs, Meter, Ask, Lock } from '/detail.js'

const PAGES = [['map', 'Apps', 'map'], ['jobs', 'Jobs', 'clock'], ['machines', 'Machines', 'machine'], ['all', 'Resources', 'all']]
const PHASE = { ready: 'Connected', connecting: 'Connecting', error: 'Not connected' }

/** A cluster on an own server shows the picture of that server, every other one the mark of its cloud. */
const Face = ({ c, size }) => c.icon ? html`<img class="logo face" src=${c.icon} width=${size} height=${size} alt="" />` : html`<${Logo} name=${CLOUD[c.provider]} size=${size} />`
function Rename({ c, refresh, close }) {
  const [name, set] = useState(c.name), [group, put] = useState(c.group || ''), [say, tell] = useState('')
  const save = async (e) => { e.preventDefault(); try { await api(`/clusters/${c.id}`, 'PATCH', { name, group }); await refresh(); close() } catch (x) { tell(x.message) } }
  return html`<form class="rename" onSubmit=${save}><label class="field"><span>Name</span><input required value=${name} onInput=${(e) => set(e.target.value)} /></label><label class="field"><span>Project: clusters with the same one stand together</span><input value=${group} onInput=${(e) => put(e.target.value)} /></label>${say && html`<p class="why">${say}</p>`}<div class="row"><button class="main">Save</button><button type="button" class="text" onClick=${close}>Cancel</button></div></form>`
}

/** The big name is the switch between clusters. The list unrolls from it. motion-source: micro-24 */
function Switcher({ list, c, refresh }) {
  const [open, set] = useState(false), box = useRef()
  useEffect(() => {
    const out = (e) => { if (!box.current?.contains(e.target)) set(false) }, key = (e) => { if (e.key === 'Escape') { set(false) } }
    addEventListener('pointerdown', out); addEventListener('keydown', key)
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', key) }
  }, [])
  const [edit, rename] = useState(null)
  list = [...list, DEMO]
  const groups = [...new Set(list.map((x) => x.group || 'This computer'))]
  return html`<div class="switcher" ref=${box}>
    <button class="name" aria-expanded=${open} aria-haspopup="true" onClick=${() => set(!open)}>${c && html`<${Face} c=${c} size="34" />`}<h1>${c ? c.name : 'Yard'}</h1><${Icon} name="down" size="20" /></button>
    <div class="menu" inert=${!open}>${groups.map((g) => html`<section key=${g}><h3>${g}</h3>${list.filter((x) => (x.group || 'This computer') === g).map((x) => edit === x.id ? html`<${Rename} key=${x.id} c=${x} refresh=${refresh} close=${() => rename(null)} />` : html`<div class="entry" key=${x.id}><a href=${link(x.id)} aria-current=${x.id === c?.id ? 'page' : null} onClick=${() => set(false)}><${Face} c=${x} size="26" /><span><b>${x.name}</b><small>${CLOUD_NAME[x.provider]}${x.version ? ' ' + x.version.replace(/[+-].*/, '') : ''}${x.phase !== 'ready' ? ', ' + PHASE[x.phase].toLowerCase() : ''}</small></span></a>${x.id !== 'demo' && html`<button class="mini" aria-label=${`Rename ${x.name}`} title="Name and project" onClick=${() => rename(x.id)}><${Icon} name="pen" size="16" /></button>`}</div>`)}</section>`)}
      <a class="add" href=${link('add')} onClick=${() => set(false)}><${Icon} name="plus" size="22" /><b>Add a cluster</b></a></div>
  </div>`
}

function Broken({ c, refresh }) {
  const key = /publickey|password|permission denied/i.test(c.error), [pass, type] = useState(''), [busy, work] = useState(false)
  const enter = async (e) => { e.preventDefault(); work(true); await api(`/clusters/${c.id}`, 'PATCH', { password: pass }).catch((x) => tell(x.message)); type(''); await refresh(); work(false) }
  const [path, set] = useState(''), [say, tell] = useState('')
  const save = async (e) => { e.preventDefault(); tell(''); try { await api(`/clusters/${c.id}`, 'PATCH', { sshKey: path }); await refresh() } catch (x) { tell(x.message) } }
  return html`<div class="note big"><h2>${c.name} does not answer</h2><p>${key ? `The server ${c.host} does not let this computer in with its SSH keys. Give the password or choose another key.` : c.error}</p>
    ${key && html`<form onSubmit=${enter}><label class="field"><span>SSH password</span><input type="password" autocomplete="off" required value=${pass} onInput=${(e) => type(e.target.value)} /></label><div class="row"><button class="main" disabled=${busy}>Connect</button><p class="aside">It is kept in memory only, until Yard closes.</p></div></form>
    <form onSubmit=${save}><label class="field"><span>Path of the private key</span><input value=${path} onInput=${(e) => set(e.target.value)} placeholder="~/.ssh/id_ed25519" required /></label><button class="plainbtn">Use this key</button></form>`}
    ${say && html`<p class="why" role="alert">${say}</p>`}
    <div class="row"><button class=${key ? 'text' : 'main'} onClick=${() => api(`/clusters/${c.id}/retry`, 'POST').then(refresh)}>Try again now</button><${Forget} c=${c} refresh=${refresh} /></div></div>`
}
function Forget({ c, refresh }) {
  const [sure, set] = useState(false)
  return sure ? html`<button class="text bad" onClick=${async () => { await api(`/clusters/${c.id}`, 'DELETE'); location.hash = '#/'; refresh() }}>Yes, take ${c.name} off this list</button>` : html`<button class="text" onClick=${() => set(true)}>Remove from the list</button>`
}

/** The servers the user already has in Dispatch. Nothing is contacted before one is pressed. */
function Servers({ list, refresh }) {
  const [on, pick] = useState(''), [name, set] = useState(''), [group, put] = useState(''), [say, tell] = useState(''), [busy, work] = useState(false)
  const join = async (e) => { e.preventDefault(); work(true); tell(''); try { const r = await api('/clusters', 'POST', { server: on, name, group }); await refresh(); location.hash = link(r.id) } catch (x) { tell(x.message); work(false) } }
  return html`<p class="aside">Your servers in Dispatch. Yard connects to one only after you press <b>Look for its cluster</b>.</p><ul class="servers" aria-label="Your servers in Dispatch">${list.map((s) => html`<li key=${s.id} class=${on === s.id ? 'on' : ''}><button aria-expanded=${on === s.id} onClick=${() => { pick(on === s.id ? '' : s.id); set(''); tell('') }}>${s.icon ? html`<img class="logo face" src=${s.icon} width="40" height="40" alt="" />` : html`<${Logo} size="40" />`}<span><b>${s.name}</b><small>${s.host}</small></span></button>
    ${on === s.id && html`<form onSubmit=${join}><label class="field"><span>Name here, if it should differ</span><input placeholder=${s.name} value=${name} onInput=${(e) => set(e.target.value)} /></label><label class="field"><span>Project, if you like</span><input placeholder="Shop" value=${group} onInput=${(e) => put(e.target.value)} /></label>${say && html`<p class="why" role="alert">${say}</p>`}<button class="main" disabled=${busy}>${busy ? 'Looking' : 'Look for its cluster'}</button></form>`}</li>`)}</ul>`
}

function Add({ refresh }) {
  const [kind, pick] = useState('server'), [f, set] = useState({ name: '', ssh: '', sshKey: '', group: '' }), [say, tell] = useState(''), [x, put] = useState({ a: '', b: '', c: '' }), [mine] = usePoll('/servers', 0), [hand, byHand] = useState(false)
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
    ${kind === 'server' && mine?.servers.length > 0 && html`<${Servers} list=${mine.servers} refresh=${refresh} />${!hand && html`<button class="text" onClick=${() => byHand(true)}>Another server</button>`}`}
    ${kind === 'server' ? (hand || mine && !mine.servers.length) && html`<form onSubmit=${save}><p>Yard goes in over SSH and finds the cluster by itself. The Kubernetes port stays closed to the internet.</p>
      ${field('name', 'Name', { placeholder: 'Shop', required: true })}${field('ssh', 'SSH address', { placeholder: 'root@203.0.113.10', required: true, autocapitalize: 'off', spellcheck: false })}${field('sshKey', 'Private key, if not your usual one', { placeholder: '~/.ssh/id_ed25519', spellcheck: false })}${field('group', 'Group, if you like', { placeholder: 'Work' })}
      ${say && html`<p class="why" role="alert">${say}</p>`}<button class="main">Connect</button></form>`
    : html`<div class="cli"><p>Run this once in a terminal. The cluster then appears in the list by itself, and the pen next to it there gives it another name. You need ${CLI.need}.</p>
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
  const [system, show] = useState(false), [log, read] = useState(null), [ask, setAsk] = useState(null)
  const patch = (j, v) => kubectl(c, 'patch', 'cronjob', j.name, '-n', j.ns, '-p', `'{"spec":{"suspend":${v}}}'`)
  const ASK = {
    run: (j) => ({ title: `Run ${j.name} now?`, text: 'One more run starts right away. The timetable stays as it is.', command: kubectl(c, 'create', 'job', `--from=cronjob/${j.name}`, `${j.name}-manual`, '-n', j.ns), yes: 'Run it' }),
    pause: (j) => ({ title: `Pause ${j.name}?`, text: 'It does not start again until you resume it. A run that is under way goes on.', command: patch(j, true), yes: 'Pause it' }),
    resume: (j) => ({ title: `Resume ${j.name}?`, text: 'It follows its timetable again.', command: patch(j, false), yes: 'Resume it' }),
  }
  const pose = (j, verb) => setAsk({ id: id(j), ...ASK[verb](j), run: () => api(`/c/${c.id}/act`, 'POST', { verb, kind: j.kind, ns: j.ns, name: j.name }) })
  const spaces = [...new Set(m.jobs.map((j) => j.ns))].sort(), [ns, pick] = useSpace(c, spaces), [find, set] = useState('')
  const rank = (j) => ({ failed: 0, running: 1 })[j.runs[0]?.state] ?? 2
  const list = m.jobs.filter((j) => (system || !j.system || j.ns === ns) && (!ns || j.ns === ns) && j.name.toLowerCase().includes(find.toLowerCase())).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const bad = list.filter((j) => rank(j) === 0).length, id = (j) => `${j.ns}/${j.kind}/${j.name}`
  return html`<div class="bar"><h2>${count(list.length, 'job')}${bad > 0 && html`<small class="bad">${bad} failed the last time</small>`}</h2><${Space} ns=${ns} pick=${pick} list=${spaces} />
      <label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Job" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find a job" /></label>
      ${m.jobs.some((j) => j.system) && html`<label class="switch"><input type="checkbox" checked=${system} onChange=${() => show(!system)} /><i></i><span>System jobs</span></label>`}</div>
    ${!list.length ? html`<${Note} title=${m.jobs.length ? 'No match' : 'No jobs'}>${m.jobs.length ? 'Try a shorter word or all namespaces.' : 'A CronJob or a Job shows up here with its last runs.'}<//>` : html`
    <div class="job jobhead" aria-hidden="true"><b>Job</b><b>Runs</b><b>Last runs, the newest on the right</b><b>Result</b></div>
    <ul class="jobs">${list.map((j) => { const last = j.runs[0], open = j.runs.find((r) => log === r.name); return html`<li key=${id(j)}><div class="job">
        <span class="jobname"><a href=${link(c.id, 'all', j.kind === 'CronJob' ? 'cronjobs.batch' : 'jobs.batch', j.ns, j.name)}>${j.name}</a><small>${j.ns}</small></span>
        <span class="jobwhen" title=${j.schedule}>${j.kind !== 'CronJob' ? 'Once' : j.paused ? 'Paused' : CRON(j.schedule)}${j.zone && html`<small>${j.zone}</small>`}</span>
        <span class="dots">${j.runs.slice(0, 8).reverse().map((r) => html`<button key=${r.name} class=${r.state} disabled=${!r.pods.length} aria-expanded=${log === r.name} aria-label=${`${RUN[r.state]} ${ago(r.started)} ago, show the log`} title=${`${RUN[r.state]} ${ago(r.started)} ago${took(r)}${r.pods.length ? '. Press for its log.' : '. Its log is gone.'}`} onClick=${() => read(log === r.name ? null : r.name)}><i>${r.state === 'failed' && html`<${Icon} name="close" size="12" />`}</i></button>`)}</span>
        <span class=${'jobend ' + (last?.state || '')}>${!last ? 'Has not run yet' : last.state === 'running' ? last.pods.length ? html`<b>Running</b> for ${ago(last.started)}` : html`<span class="bad">Waits for a pod since ${ago(last.started)}. </span><a href=${link(c.id, 'all', 'jobs.batch', j.ns, last.name)}>Why</a>` : html`<b>${RUN[last.state]}</b> ${ago(last.started)} ago${took(last)}`}</span>
        <span class="jobacts">${last?.pods.length > 0 && html`<button class="text" aria-expanded=${log === last.name} onClick=${() => read(log === last.name ? null : last.name)}>${log === last.name ? 'Hide log' : 'Log'}</button>`}${j.kind === 'CronJob' && html`<button class="text" onClick=${() => pose(j, j.paused ? 'resume' : 'pause')}>${j.paused ? 'Resume' : 'Pause'}</button><button class="plainbtn" onClick=${() => pose(j, 'run')}>Run now</button>`}</span></div>
      ${open && html`<div class="joblog"><p class="aside">${RUN[open.state]}, started ${ago(open.started)} ago${took(open)}</p><${Logs} key=${open.name} c=${c} ns=${j.ns} pods=${open.pods.map((name) => ({ name, containers: [] }))} cmd=${kubectl(c, 'logs', 'job/' + open.name, '-n', j.ns)} /></div>`}
      ${ask?.id === id(j) && html`<${Ask} c=${c} ask=${ask} close=${() => setAsk(null)} refresh=${refresh} />`}</li>` })}</ul>`}`
}
const RUN = { done: 'Done', failed: 'Failed', running: 'Running' }
const took = (r) => r.ended ? `, took ${ago(new Date(Date.now() - (new Date(r.ended) - new Date(r.started))))}` : ''

/** Who or what may read nothing but some namespaces says which ones. */
function Scope({ c, m, refresh }) {
  const [text, set] = useState((m.scoped || []).join(', ')), [open, show] = useState(!!m.nothing), [say, tell] = useState('')
  const save = async (e) => { e.preventDefault(); tell(''); try { await api(`/clusters/${c.id}`, 'PATCH', { namespaces: text.split(/[\s,]+/).filter(Boolean) }); await refresh(); if (!m.nothing) show(false) } catch (x) { tell(x.message) } }
  if (!open) return html`<p class="aside scope">Your sign-in sees only ${m.scoped.length === 1 ? 'the namespace' : 'the namespaces'} ${m.scoped.join(', ')}. <button class="text" onClick=${() => show(true)}>Change</button></p>`
  return html`<form class="scopeform" onSubmit=${save}>${m.nothing && html`<h3>Which namespaces are yours?</h3><p class="aside">This sign-in may not read the whole cluster, and nothing in ${m.scoped.join(', ') || 'a namespace it knows'}. Write the namespaces of your team.</p>`}
    <label class="field"><span>Namespaces, with a comma between them</span><input required value=${text} spellcheck="false" onInput=${(e) => set(e.target.value)} /></label>${say && html`<p class="why" role="alert">${say}</p>`}<div class="row"><button class="main">Show them</button>${!m.nothing && html`<button type="button" class="text" onClick=${() => show(false)}>Cancel</button>`}</div></form>`
}

const full = (a, b) => b ? Math.min(1, a / b) : 0
function Machines({ c, m }) {
  const [find, set] = useState(''), [by, sort] = useState('state')
  if (!m.nodes.length) return html`<${Note} title="No machines to see">This sign-in may not look at the machines of the cluster. That is usual for an account of one team.<//>`
  const many = m.nodes.length > 6, ORDER = { state: (n) => (n.ready ? n.cordoned ? 1 : 2 : 0), cpu: (n) => -full(n.cpuAsked, n.cpuFree), memory: (n) => -full(n.memAsked, n.memFree), pods: (n) => -full(n.pods, n.podsMax), name: () => 0 }
  const list = m.nodes.filter((n) => [n.name, n.pool, n.machine, n.zone, n.ip].join(' ').toLowerCase().includes(find.toLowerCase())).sort((a, b) => ORDER[by](a) - ORDER[by](b) || a.name.localeCompare(b.name))
  // What is in use when somebody measures it, else what the pods have reserved.
  const cell = (label, used, size, f, kept, free) => { const n = used ?? kept; return html`<td data-label=${label}>${n == null ? html`<span class="aside">Unknown</span>` : html`<span class="amount">${f(n)} <small>of ${f(used == null ? free : size)}${used == null ? ' reserved' : ''}</small></span><${Meter} used=${n} size=${used == null ? free : size} />${used != null && kept != null && html`<small>${f(kept)} reserved</small>`}`}</td>` }
  return html`<div class="bar"><h2>${count(m.nodes.length, 'machine')}${m.nodes.some((n) => !n.ready) && html`<small class="bad">${m.nodes.filter((n) => !n.ready).length} do not answer</small>`}</h2>${many && html`
      <select class="keep" aria-label="Sort" value=${by} onChange=${(e) => sort(e.target.value)}><option value="state">Problems first</option><option value="cpu">Fullest processor first</option><option value="memory">Fullest memory first</option><option value="pods">Most pods first</option><option value="name">By name</option></select>
      <label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Name, pool, type or zone" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find a machine" /></label>`}</div>
    <div class="scroll"><table class="list nodes"><thead><tr><th>Machine</th><th>Type</th><th>Processor</th><th>Memory</th><th>Disk</th><th>Pods</th></tr></thead><tbody>${list.map((n) => html`<tr key=${n.name}>
        <td class="named"><a href=${link(c.id, 'all', 'nodes', '-', n.name)} title=${n.name}>${n.name.split('.')[0]}</a><small class=${n.ready ? '' : 'bad'}>${n.ready ? n.cordoned ? 'Takes no new apps' : 'Ready' : 'Does not answer'}, ${n.kubelet}</small></td>
        <td data-label="Type">${n.pool || n.machine || n.os}<small>${[n.pool && n.machine, n.zone, n.ip].filter(Boolean).join(', ')}</small></td>
        ${cell('Processor', n.cpu, n.cpuTotal, cores, n.cpuAsked, n.cpuFree)}${cell('Memory', n.mem, n.memTotal, bytes, n.memAsked, n.memFree)}${cell('Disk', n.disk?.used, n.disk?.size, bytes)}${cell('Pods', n.pods, n.podsMax, (x) => x)}</tr>`)}</tbody></table></div>${!list.length && html`<${Note} title="No match">Try a shorter word.<//>`}
    <p class="aside">Reserved is what the pods asked for. A new app starts only where enough is left of it.</p>
    ${!m.metrics && html`<p class="aside">This cluster has no metrics-server, so processor and memory use are unknown.</p>`}
    ${m.disks.length > 0 && html`<div class="bar"><h2>${count(m.disks.length, 'disk')}</h2></div><div class="scroll"><table class="list nodes"><thead><tr><th>Disk</th><th>Namespace</th><th>Class</th><th>Size</th></tr></thead><tbody>${m.disks.map((d) => html`<tr key=${d.ns + d.name}><td class="named"><a href=${link(c.id, 'all', 'persistentvolumeclaims', d.ns, d.name)}>${d.name}</a>${!d.inUse && html`<small>No app uses it</small>`}</td><td data-label="Namespace">${d.ns}</td><td data-label="Class">${d.class || '–'}</td>
      <td data-label="Size">${d.used != null ? html`<span class="amount">${bytes(d.used)} <small>of ${bytes(d.size)}</small></span><${Meter} used=${d.used} size=${d.size} />` : bytes(d.size)}</td></tr>`)}</tbody></table></div>`}`
}

/** "10m", "2d4h", "3/5", "128Mi" and plain numbers sort by what they mean. */
const weigh = (x) => {
  x = String(x ?? ''); let m
  if (/^-?[\d.]+$/.test(x) && !isNaN(x)) return +x
  if (/^(\d+[smhdy])+$/.test(x)) return [...x.matchAll(/(\d+)([smhdy])/g)].reduce((a, [, n, u]) => a + n * { s: 1, m: 60, h: 3600, d: 86400, y: 31536000 }[u], 0)
  if ((m = /^(\d+)\/(\d+)$/.exec(x))) return +m[2] ? m[1] / m[2] : 1
  if ((m = /^(\d+)([KMGT])i?$/.exec(x))) return m[1] * 1024 ** ('KMGT'.indexOf(m[2]) + 1)
  if ((m = /^(\d+) \(/.exec(x))) return +m[1]
  return /^\d{4}-\d\d-\d\dT/.test(x) ? (Date.now() - new Date(x)) / 1000 : x.toLowerCase()
}
const order = (a, b) => { a = weigh(a); b = weigh(b); return typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a === 'number' ? -1 : 1 }
const ILL = /^(CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Error|Failed|Pending|Degraded|OutOfSync|NotReady|Lost|Warning)$/
function Table({ c, kind, told }) {
  const [t, error] = usePoll(`/c/${c.id}/table?` + query({ group: kind.group, version: kind.version, plural: kind.plural }), 8000), [find, set] = useState(''), [chosen, pick] = useSpace(c), [by, sort] = useState(null), [most, grow] = useState(200)
  const id = idOf(kind), about = KNOWN.find(([k]) => k === kind.kind), ns = kind.namespaced ? chosen : '', spaces = [...new Set([...(t?.rows || []).map((r) => r.ns), ...(ns ? [ns] : [])])].sort(), named = Math.max(0, t?.columns.indexOf('Name') ?? 0)
  const rows = (t?.rows || []).filter((r) => (!ns || r.ns === ns) && (!find || (r.ns + ' ' + r.cells.join(' ') + ' ' + (r.labels || '')).toLowerCase().includes(find.toLowerCase())))
  useEffect(() => { if (t) told(id, t.rows.length + (t.more || 0)) }, [t])
  if (by) { const cell = (r) => by.col < 0 ? r.ns : r.cells[by.col]; rows.sort((a, b) => order(cell(a), cell(b)) * (by.down ? -1 : 1)) }
  const head = (word, col) => html`<th key=${col} aria-sort=${by?.col === col ? (by.down ? 'descending' : 'ascending') : null}><button title="Sort" onClick=${() => sort(by?.col !== col ? { col } : by.down ? null : { col, down: true })}>${word}${by?.col === col && html`<${Icon} name=${by.down ? 'down' : 'up'} size="14" />`}</button></th>`
  const ill = (r, x) => ILL.test(x) || /^(\d+)\/(\d+)$/.test(x) && x.split('/')[0] !== x.split('/')[1] && !r.cells.includes('Completed')
  return html`<div class="bar"><h2>${SHORT[kind.kind] || kind.kind}${t && html`<small>${rows.length}</small>`}</h2>${kind.namespaced && html`<${Space} ns=${ns} pick=${pick} list=${spaces} />`}<label class="find"><${Icon} name="search" size="18" /><input type="search" placeholder="Any word or label, like team=shop" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find in this list" /></label><a class="plainbtn" href=${link(c.id, 'new', ...(ns ? [ns] : []))}>New</a></div>
    ${about && html`<p class="aside">${about[1]}</p>`}
    ${error && !t ? html`<${Note} title="This list could not be read">${error}<//>` : !t ? html`<${Wait}>Reading<//>` : !rows.length ? html`<${Note} title=${find || ns ? 'No match' : 'None'}>${find || ns ? 'Try a shorter word or all namespaces.' : 'The cluster has none of these.'}<//>`
    : html`<div class="scroll" tabindex="0" role="region" aria-label=${kind.kind}><table class="list"><thead><tr>${kind.namespaced && head('Namespace', -1)}${t.columns.map(head)}</tr></thead><tbody>${rows.slice(0, most).map((r) => html`<tr key=${r.ns + '/' + r.name}>${kind.namespaced && html`<td data-label="Namespace">${r.ns}</td>`}${r.cells.map((x, i) => html`<td data-label=${t.columns[i]} class=${(i === named ? 'named ' : '') + (ill(r, String(x)) ? 'bad' : '')}>${i === named ? html`<a href=${link(c.id, 'all', id, r.ns || '-', r.name)}>${String(x)}</a>` : /^\d{4}-\d\d-\d\dT/.test(x) ? ago(x) : String(x ?? '')}</td>`)}</tr>`)}</tbody></table></div>`}
    ${rows.length > most && html`<button class="plainbtn more" onClick=${() => grow(most + 1000)}>Show ${Math.min(1000, rows.length - most)} more of ${rows.length}</button>`}
    ${t?.more > 0 && html`<p class="aside">${t.more} more are not shown.</p>`}<${Command} text=${kubectl(c, 'get', id, ...(!kind.namespaced ? [] : ns ? ['-n', ns] : ['-A']))} />`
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
function Everything({ c, m, rest, refresh }) {
  const [kinds, error] = usePoll(`/c/${c.id}/kinds`, 0), [find, set] = useState(''), [more, show] = useState(false)
  const [helm] = usePoll(`/c/${c.id}/helm`, 0), [asked] = usePoll(`/c/${c.id}/counts`, 30000), [known, know] = useState({}), counts = asked && { ...asked, ...known }
  useEffect(() => know({}), [asked])
  if (error) return html`<${Note} title="The kinds could not be read">${error}<//>`
  if (!kinds) return html`<${Wait}>Asking the cluster what it has<//>`
  const { groups, addons, rare } = sorted(kinds)
  if (rest[0]) {
    const k = kinds.find((k) => idOf(k) === rest[0]); if (!k) return html`<${Note} title="This cluster does not know that kind" />`
    if (rest[2]) return html`<${ObjectPage} key=${rest.slice(0, 3).join('/')} c=${c} m=${m} kind=${k} ns=${rest[1]} name=${rest[2]} view=${rest[3] || ''} refresh=${refresh} />`
    const near = groups.find((g) => g.kinds.includes(k)) || { name: 'Add-ons', color: '--l6', kinds: addons.includes(k) ? addons.slice(0, 10) : [k] }
    return html`<nav class="near" aria-label=${near.name} style=${{ '--c': `var(${near.color})` }}><a class="up" href=${link(c.id, 'all')}><${Icon} name="back" size="18" />All</a>${near.kinds.map((x) => html`<a key=${idOf(x)} href=${link(c.id, 'all', idOf(x))} aria-current=${x === k ? 'page' : null}>${SHORT[x.kind] || x.kind}<b>${counts?.[idOf(x)] ?? ''}</b></a>`)}</nav><${Table} key=${rest[0]} c=${c} kind=${k} told=${(id, n) => know((o) => o[id] === n ? o : { ...o, [id]: n })} />`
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
  return html`<div class="bar first"><label class="find big"><${Icon} name="search" size="20" /><input type="search" placeholder="Find a pod, an app, an address, a volume" value=${find} onInput=${(e) => set(e.target.value)} aria-label="Find anything" /></label><a class="plainbtn" href=${link(c.id, 'new')}>New</a></div>
    ${word ? (found.length ? html`<ul class="found">${found.slice(0, 40).map(([n, t, to], i) => html`<li key=${i}><a href=${to}><b>${n}</b><small>${t}</small></a></li>`)}</ul>${found.length > 40 && html`<p class="aside">${found.length - 40} more. Type a longer word.</p>`}` : html`<${Note} title="Nothing found">Try a shorter word.<//>`)
    : html`<${Board} c=${c} groups=${board} counts=${counts} />
      ${hidden.length > 0 && html`<button class="text" aria-expanded=${more} onClick=${() => show(!more)}>${more ? 'Hide the rare kinds' : `Show ${hidden.length} rare kinds`}</button>${more && html`<p class="rare">${hidden.map((k) => html`<a key=${idOf(k)} href=${link(c.id, 'all', idOf(k))} title=${k.group}>${k.kind}${counts?.[idOf(k)] ? html`<b>${counts[idOf(k)]}</b>` : ''}</a>`)}</p>`}`}
      <div class="pair">
        ${helm && !helm.length && html`<section><h2>Installed with Helm</h2><p class="aside">Nothing. A Helm release shows up here by itself.</p></section>`}${helm?.length > 0 && html`<section><h2>Installed with Helm</h2><table><thead><tr><th>Release</th><th>Version</th><th>Namespace</th><th>Status</th></tr></thead><tbody>${helm.map((h) => html`<tr key=${h.ns + h.name}><td><b>${h.name}</b></td><td>${h.version}</td><td>${h.ns}</td><td class=${h.status === 'deployed' ? '' : 'bad'}>${h.status}</td></tr>`)}</tbody></table></section>`}
        ${m.events.length > 0 && html`<section><h2>Latest warnings</h2><${Warnings} c=${c} list=${m.events.slice(0, 10)} /></section>`}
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
  if (m.nothing) return html`<${Scope} key=${(m.scoped || []).join()} c=${c} m=${m} refresh=${refresh} />`
  const cc = { ...c, provider: m.provider && CLOUD[m.provider] ? m.provider : c.provider }
  return html`${error && html`<p class="why">${error}</p>`}
    ${m.scoped && r.tab === 'map' && html`<${Scope} key=${m.scoped.join()} c=${cc} m=${m} refresh=${refresh} />`}
    ${r.tab === 'jobs' ? html`<${Jobs} c=${cc} m=${m} refresh=${refresh} />` : r.tab === 'machines' ? html`<${Machines} c=${cc} m=${m} />` : r.tab === 'all' ? html`<${Everything} c=${cc} m=${m} rest=${r.rest} refresh=${refresh} />` : r.tab === 'new' ? html`<${New} key=${r.rest[0] || ''} start=${r.rest[0] || ''} c=${cc} m=${m} refresh=${refresh} />` : html`<${MapView} c=${cc} m=${m} refresh=${refresh} />`}
    ${open && (l ? html`<${Detail} c=${cc} m=${m} l=${l} view=${r.rest[1] || ''} refresh=${refresh} close=${() => { location.hash = link(c.id, 'map') }} />` : html`<aside class="detail"><header><span><h2>This app is gone</h2></span><a class="mini shut" href=${link(c.id, 'map')} aria-label="Close"><${Icon} name="close" /></a></header></aside>`)}`
}

function App() {
  const [r, set] = useState(route()), [d, error, refresh] = usePoll('/clusters', 4000)
  useEffect(() => { const f = () => set(route()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const first = useRef('')
  // Yard was updated while this page was open: load the new page, unless somebody is typing in it.
  useEffect(() => { if (!d?.page) return; first.current ||= d.page; if (first.current !== d.page && !document.querySelector('.term, textarea, .cm-content[contenteditable=true]')) location.reload() }, [d])
  const list = d?.clusters || []
  const adding = r.cluster === 'add'
  const c = adding ? null : r.cluster === 'demo' ? DEMO : list.find((x) => x.id === r.cluster) || list.find((x) => x.phase === 'ready') || list[0]
  const tab = r.tab === 'new' || PAGES.some(([k]) => k === r.tab) ? r.tab : 'map'
  useEffect(() => { document.title = c ? `${c.name} on Yard` : 'Yard'; document.body.classList.toggle('detailed', tab === 'map' && !!r.rest[0]) }, [c?.name, tab, r.rest[0]])
  useEffect(() => { scrollTo(0, 0) }, [c?.id, tab, r.tab === 'all' && r.rest.slice(0, 3).join('/')])
  if (!d) return html`<main>${error ? html`<${Note} title="No connection">${error}<//>` : html`<${Wait}>Starting<//>`}</main>`
  return html`<header class="top"><${Switcher} list=${list} c=${c} refresh=${refresh} />${c?.phase === 'ready' && html`<nav class="pages" aria-label="Pages">${PAGES.map(([k, w, i]) => html`<a key=${k} href=${link(c.id, k)} aria-current=${k === tab ? 'page' : null}><${Icon} name=${i} size="22" /><span>${w}</span></a>`)}</nav><${Lock} c=${c} refresh=${refresh} />`}</header>
    <main>${adding || !c ? html`<${Add} refresh=${refresh} />` : html`<${Cluster} key=${c.id} c=${c} r=${{ ...r, tab }} refreshList=${refresh} />`}</main>`
}
// Dispatch closes a tool's page when another one comes to the front. This one wants to be as it was left: the open app, half-written YAML, a shell.
if (parent !== window) parent.postMessage({ type: 'dispatch:tool-status', status: { keep: true } }, '*')
render(html`<${App} />`, document.getElementById('app'))
