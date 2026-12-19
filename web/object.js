// One object of any kind: what it says about itself, its logs, a shell, its events, its text; and making new ones.
import { html, useState, useEffect, useRef, api, query, link, usePoll, API, Icon, Command, Wait, Note, reason, why, ago, kubectl } from '/lib.js'
import { Tabs, Yaml, Logs, Shell, Ask, Events, Keys, Containers, Load, Facts } from '/detail.js'
import { Editor, Diff } from '/editor.js'

/** What goes along when an object is deleted. */
const LOSS = {
  Namespace: 'Everything inside it is deleted too: apps, settings, secrets and disks.', CustomResourceDefinition: 'Every object of this kind is deleted too, in the whole cluster.',
  PersistentVolumeClaim: 'The data on this disk may be lost for good.', PersistentVolume: 'The data on this disk may be lost for good.', Node: 'The machine keeps running, but the cluster forgets it.',
  Pod: 'If an app owns it, a fresh copy starts right away. A pod that stands alone does not come back.', Secret: 'Apps that read it fail at their next start.', ConfigMap: 'Apps that read it fail at their next start.', Service: 'Apps that use this name no longer find it.', Ingress: 'All its web addresses stop working.',
  Deployment: 'All its copies stop. Services, settings and disks stay.', StatefulSet: 'All its copies stop. Their disks stay.', DaemonSet: 'Its copies on all machines stop.', Job: 'Its pods and their logs are deleted too.', CronJob: 'Its runs and their logs are deleted too.',
}
export const erase = (c, at, kind, plural, after, more = '') => ({
  title: `Delete ${kind} ${at.name}?`, text: `${LOSS[kind] || 'This cannot be taken back.'}${more ? ' ' + more : ''}`, hold: 'delete',
  command: kubectl(c, 'delete', plural, at.name, ...(at.ns ? ['-n', at.ns] : [])), run: async () => { await api(`/c/${c.id}/object?${query(at)}`, 'DELETE'); after?.() },
})
/** The page of an object, when its kind has a known place. */
export const page = (c, kind, ns, name, ...more) => { const [g, p] = API[kind] || []; return p && link(c.id, 'all', g ? `${p}.${g}` : p, ns || '-', name, ...more) }

const pairs = (o) => Object.entries(o || {}).map(([k, v]) => `${k}=${v}`)
const tags = (o) => Object.keys(o || {}).length > 0 && html`<span class="labels">${pairs(o).map((x) => html`<code key=${x}>${x.length > 160 ? x.slice(0, 160) + '…' : x}</code>`)}</span>`
function Overview({ c, m, o, at, kind, setAsk, pod: own }) {
  const meta = o.metadata || {}, s = o.status || {}, spec = o.spec || {}, owner = meta.ownerReferences?.[0], is = (...k) => k.includes(kind.kind)
  const bad = (s.conditions || []).filter((x) => x.message && (/Pressure|Unavailable|Failure|Failed/.test(x.type) ? x.status === 'True' : x.status === 'False'))
  const pod = is('Pod') && m.lines.flatMap((l) => l.pods).find((p) => p.name === at.name)
  const go = (k, ns, name) => { const to = page(c, k, ns, name); return to ? html`<a href=${to}>${name}</a>` : name }
  const template = is('Pod') ? spec : spec.template?.spec || spec.jobTemplate?.spec?.template?.spec
  const facts = [
    is('Pod') && ['Status', pod?.reason ? html`<span class="bad">${why(pod.reason)}${pod.message && !/back-off/i.test(pod.message) ? `: ${pod.message}` : ''}</span>` : meta.deletionTimestamp ? 'Ending' : s.phase],
    ['Created', meta.creationTimestamp && `${ago(meta.creationTimestamp)} ago`],
    owner && ['Made by', html`${owner.kind} ${go(owner.kind, at.ns, owner.name)}`],
    spec.nodeName && ['Machine', go('Node', '', spec.nodeName)], s.podIP && ['Address', s.podIP], s.qosClass && ['Memory class', s.qosClass],
    template?.serviceAccountName && ['Service account', template.serviceAccountName],
    spec.replicas != null && ['Copies', `${s.readyReplicas || 0} of ${spec.replicas} ready`],
    spec.strategy?.type && ['Update', spec.strategy.type === 'Recreate' ? 'Stops the old copies first' : 'One after another'],
    spec.schedule && ['Timetable', spec.schedule],
    is('Service') && ['Type', spec.type], is('Service') && ['Address', spec.clusterIP],
    is('Service') && spec.ports && ['Ports', spec.ports.map((p) => `${p.port} to ${p.targetPort}${p.nodePort ? ', machine port ' + p.nodePort : ''}`).join('; ')],
    is('Service') && spec.selector && ['Sends to pods with', tags(spec.selector)],
    is('Ingress') && ['Sends', html`<span class="labels">${(spec.rules || []).flatMap((r) => (r.http?.paths || []).map((p) => html`<span>${r.host || '*'}${p.path || '/'} to ${go('Service', at.ns, p.backend?.service?.name)}:${p.backend?.service?.port?.number || p.backend?.service?.port?.name}</span>`))}</span>`],
    is('PersistentVolumeClaim') && ['Size', s.capacity?.storage || spec.resources?.requests?.storage], is('PersistentVolume') && ['Size', spec.capacity?.storage],
    spec.storageClassName && ['Storage class', spec.storageClassName], is('PersistentVolumeClaim', 'PersistentVolume', 'Namespace') && ['Status', s.phase],
    is('Node') && ['Takes new apps', spec.unschedulable ? 'No' : 'Yes'], spec.taints && ['Taints', spec.taints.map((t) => `${t.key}${t.value ? '=' + t.value : ''}: ${t.effect}`).join(', ')],
    s.nodeInfo && ['System', `${s.nodeInfo.osImage}, ${s.nodeInfo.kubeletVersion}`],
    is('Secret') && ['Type', o.type], ['Labels', tags(meta.labels)], ['Annotations', tags(meta.annotations)],
  ].filter((f) => f && f[1])
  const here = is('Node') ? m.lines.flatMap((l) => l.pods.filter((p) => p.node === at.name).map((p) => ({ ...p, ns: l.ns }))) : []
  const said = [...new Set(bad.map((x) => x.message))]
  return html`<div class="half">${said.map((x) => html`<p class="why" key=${x}>${x}</p>`)}
    <${Facts} list=${facts} />
    ${template && html`<${Containers} spec=${template} status=${is('Pod') ? s : null} />`}</div>
    <div class="half">${is('ConfigMap', 'Secret') && html`<${Keys} c=${c} f=${{ kind: kind.kind, name: at.name }} ns=${at.ns} setAsk=${setAsk} />`}
    ${is('Pod', 'Node') && html`<${Load} c=${c} ns=${at.ns} names=${[at.name]} />`}
    <section><h3>What happened</h3><${Events} c=${c} ns=${is('Node') ? '' : at.ns} names=${[at.name]} most=${8} /></section>
    ${own && (s.containerStatuses || []).some((x) => x.containerID) && html`<section class="lastlog"><h3>Last log lines</h3><${Logs} brief c=${c} ns=${at.ns} pods=${[own]} /></section>`}
    ${here.length > 0 && html`<section><h3>Pods on this machine <span>${here.length}</span></h3><ul class="plain two">${here.map((p) => html`<li key=${p.name}><a href=${page(c, 'Pod', p.ns, p.name)}>${p.name}</a><small class=${p.ready ? '' : 'bad'}>${p.ns}, ${p.ready ? 'ready' : reason(p.reason)}</small></li>`)}</ul></section>`}</div>`
}

function MachineButtons({ c, o, setAsk }) {
  const name = o.metadata.name
  const go = (verb) => async () => { const r = await api(`/c/${c.id}/machine`, 'POST', { name, verb }); if (r.held?.length) throw new Error(`${r.moved} moved. These stay for now: ${r.held.join('; ')}`) }
  return html`${o.spec?.unschedulable
    ? html`<button class="plainbtn" onClick=${() => setAsk({ title: `Let ${name} take apps again?`, text: 'New copies may start here from now on. Nothing moves by itself.', command: kubectl(c, 'uncordon', name), yes: 'Take apps', run: go('uncordon') })}>Take apps again</button>`
    : html`<button class="plainbtn" onClick=${() => setAsk({ title: `Send no new apps to ${name}?`, text: 'What runs there stays. New copies start on other machines.', command: kubectl(c, 'cordon', name), yes: 'No new apps', run: go('cordon') })}>No new apps</button>`}
    <button class="plainbtn" onClick=${() => setAsk({ title: `Empty ${name}?`, text: 'It takes no new apps, and its pods move to other machines, for example before a restart. With only one machine they wait until it takes apps again.', command: kubectl(c, 'drain', name, '--ignore-daemonsets', '--delete-emptydir-data'), hold: 'empty it', run: go('drain') })}>Empty it</button>`
}

export function ObjectPage({ c, m, kind, ns, name, view, refresh }) {
  const at = { group: kind.group, version: kind.version, plural: kind.plural, ns: ns === '-' ? '' : ns, name }, id = kind.group ? `${kind.plural}.${kind.group}` : kind.plural
  const [o, error, again] = usePoll(`/c/${c.id}/object?${query(at)}`, 6000), [ask, setAsk] = useState(null)
  useEffect(() => setAsk(null), [view])
  const up = html`<a class="crumb" href=${link(c.id, 'all', id)}><${Icon} name="back" size="18" />${kind.kind}</a>`
  if (error && !o) return html`${up}<${Note} title=${`${name} is not here`}>${error}<//>`
  if (!o) return html`${up}<${Wait}>Reading ${name}<//>`
  const isPod = kind.kind === 'Pod', app = m.lines.find((l) => l.ns === ns && (isPod ? l.pods.some((p) => p.name === name) : l.kind === kind.kind && l.name === name))
  const states = [...(o.status?.initContainerStatuses || []), ...(o.status?.containerStatuses || [])]
  const pod = isPod && { name, phase: o.status?.phase, restarts: states.reduce((a, s) => a + s.restartCount, 0), containers: o.spec.containers.map((x) => x.name), init: (o.spec.initContainers || []).map((x) => x.name) }
  const tabs = [['', 'Overview'], ...(isPod ? [['logs', 'Logs'], ['shell', 'Shell']] : []), ['events', 'Events'], ['yaml', 'YAML']], on = tabs.some(([k]) => k === view) ? view : ''
  const after = () => Promise.all([again(), refresh()])
  return html`${up}<div class="objhead"><h2 class="objname">${name}<small>${kind.kind}${at.ns ? ` in ${at.ns}` : ''}</small></h2>
      <div class="row">${app && html`<a class="plainbtn" href=${link(c.id, 'map', app.id)}>Open app ${app.name}</a>`}${kind.kind === 'Node' && html`<${MachineButtons} c=${c} o=${o} setAsk=${setAsk} />`}<button class="plainbtn danger" onClick=${() => setAsk(erase(c, at, kind.kind, id, () => { location.hash = link(c.id, 'all', id) }))}>Delete</button></div></div>
    ${ask ? html`<div class="objask"><${Ask} c=${c} ask=${ask} close=${() => setAsk(null)} refresh=${after} /></div>` : html`
    <${Tabs} label="Parts of this object" list=${tabs} at=${on} onPick=${(k) => { history.replaceState(null, '', link(c.id, 'all', id, ns, name, ...(k ? [k] : []))); dispatchEvent(new HashChangeEvent('hashchange')) }} />
    <div class=${'objbody ' + (on || 'overview')}>${on === 'yaml' ? html`<${Yaml} c=${c} at=${at} refresh=${after} /><${Command} text=${kubectl(c, 'get', id, name, ...(at.ns ? ['-n', at.ns] : []), '-o', 'yaml')} />`
      : on === 'logs' ? html`<${Logs} c=${c} ns=${ns} pods=${[pod]} />` : on === 'shell' ? html`<${Shell} c=${c} l=${{ ns, pods: [pod] }} refresh=${refresh} />`
      : on === 'events' ? html`<${Events} c=${c} ns=${kind.kind === 'Node' ? '' : at.ns} names=${[name]} />`
      : html`<${Overview} c=${c} m=${m} o=${o} at=${at} kind=${kind} setAsk=${setAsk} pod=${pod} />`}</div>`}`
}

const START = {
  'App with a service': `apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-app
spec:
  replicas: 1
  selector:
    matchLabels: {app: my-app}
  template:
    metadata:
      labels: {app: my-app}
    spec:
      containers:
        - name: my-app
          image: nginx:alpine
          ports:
            - containerPort: 80
          readinessProbe:
            httpGet: {path: /, port: 80}
          resources:
            requests: {cpu: 50m, memory: 64Mi}
            limits: {memory: 128Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: my-app
spec:
  selector: {app: my-app}
  ports:
    - port: 80
      targetPort: 80
`,
  'Web address (Ingress)': `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
spec:
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: my-app
                port: {number: 80}
`,
  'Settings (ConfigMap)': `apiVersion: v1
kind: ConfigMap
metadata:
  name: my-settings
data:
  LOG_LEVEL: info
`,
  Secret: `apiVersion: v1
kind: Secret
metadata:
  name: my-secret
stringData:
  PASSWORD: change-me
`,
  'Job on a timetable': `apiVersion: batch/v1
kind: CronJob
metadata:
  name: my-job
spec:
  schedule: "0 3 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: my-job
              image: busybox
              command: [sh, -c, "echo hello"]
`,
  Namespace: `apiVersion: v1
kind: Namespace
metadata:
  name: my-space
`,
}
const WHAT = { new: 'New', change: 'Changes', same: 'Stays as it is', later: 'Can be checked only when the rest exists', error: 'Refused' }
/** New objects, like "kubectl apply": the cluster checks first, then everything is shown, then it happens. */
export function New({ c, m, start, refresh }) {
  const spaces = [...new Set(['default', ...m.lines.map((l) => l.ns), ...(m.namespaces || [])])].sort(), file = useRef()
  const [text, edit] = useState(START['App with a service']), [ns, pick] = useState(start || 'default'), [plan, set] = useState(null), [busy, work] = useState(false), [say, tell] = useState(''), [done, finish] = useState(false)
  const send = async (dry) => { work(true); tell(''); try { const r = await api(`/c/${c.id}/apply`, 'POST', { yaml: text, ns, dry }); set(r.objects); finish(!dry); if (!dry) await refresh() } catch (e) { tell(e.message); set(null) } work(false) }
  const unlock = async () => { try { await api(`/clusters/${c.id}`, 'PATCH', { unlocked: true }); await refresh() } catch (e) { tell(e.message) } }
  const again = () => { set(null); finish(false); tell('') }, type = (t) => { edit(t); again() }, wrong = plan?.some((o) => o.what === 'error')
  return html`<div class="bar"><h2>New<small>Write or paste YAML, as for kubectl apply</small></h2>
      <select class="keep" aria-label="Start from an example" onChange=${(e) => { if (START[e.target.value]) type(START[e.target.value]); e.target.value = '' }}><option value="">Start from an example</option>${Object.keys(START).map((k) => html`<option key=${k} value=${k}>${k}</option>`)}</select>
      <button class="plainbtn" onClick=${() => file.current.click()}>Open a file</button><input hidden type="file" accept=".yaml,.yml,.json" ref=${file} onChange=${async (e) => { const f = e.target.files[0]; if (f) type(await f.text()); e.target.value = '' }} /></div>
    <div class="new"><div class="yaml"><${Editor} value=${text} onChange=${type} /></div>
      <div class="plan"><label class="field"><span>Namespace, where the text names none</span><input list="spaces" value=${ns} onInput=${(e) => { pick(e.target.value.trim()); again() }} spellcheck="false" /><datalist id="spaces">${spaces.map((s) => html`<option key=${s} value=${s} />`)}</datalist></label>
        ${done ? html`<p role="status"><b>${wrong ? 'It stopped at an error.' : 'Done.'}</b></p>`
        : !plan ? html`<button class="main" disabled=${busy || !text.trim()} onClick=${() => send(true)}>${busy ? 'Checking' : 'Check'}</button><p class="aside">The cluster reads it and says what would happen. Nothing changes yet.</p>`
        : wrong ? html`<p class="why">The cluster refuses this. Correct the text and check again.</p>`
        : plan.every((o) => o.what === 'same') ? html`<p class="aside">Nothing to do: the cluster has exactly this.</p>`
        : !c.unlocked ? html`<button class="main" onClick=${unlock}>Unlock ${c.name}</button><p class="aside">The cluster is locked, so nothing can be changed by accident.</p>`
        : html`<button class="main" disabled=${busy} onClick=${() => send(false)}>${busy ? 'Working' : `Apply to ${c.name}`}</button>`}
        ${say && html`<p class="why" role="alert">${say}</p>`}
        ${plan && html`<ul class="plain">${plan.map((o) => { const to = done && o.what !== 'error' && page(c, o.kind, o.ns, o.name); return html`<li key=${o.kind + o.ns + o.name}><b>${to ? html`<a href=${to}>${o.name}</a>` : o.name}</b><small>${o.kind}${o.ns ? ` in ${o.ns}` : ''}</small><span class=${o.what === 'error' ? 'bad' : ''}>${done && o.what === 'new' ? 'Created' : done && o.what === 'change' ? 'Changed' : WHAT[o.what]}${o.error ? ': ' + o.error : ''}</span>${!done && o.what === 'change' && html`<${Diff} from=${o.from} to=${o.to} />`}</li>` })}</ul>`}</div></div>`
}
