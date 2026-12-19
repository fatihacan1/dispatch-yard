// Shared parts: the server, the address bar, small words and pictures.
import { html, useState, useEffect, useRef } from '/vendor/preact.js'
import { DEMO, answer, demoLogs } from '/demo.js'
export { html, useState, useEffect, useRef, DEMO, demoLogs }

export async function api(path, method = 'GET', body) {
  if (/^\/(c|clusters)\/demo(\/|$)/.test(path)) return answer(path, method, body)
  const raw = typeof body === 'string'
  const r = await fetch('/api' + path, {
    method,
    headers: { 'X-Yard': '1', ...(body && { 'Content-Type': raw ? 'text/plain' : 'application/json' }) },
    body: body && (raw ? body : JSON.stringify(body)),
  }).catch(() => { throw new Error('Yard itself does not answer. Is it still running?') })
  const j = await r.json().catch(() => ({ error: 'The answer could not be read.' }))
  if (!r.ok || j.ok === false) throw new Error(j.error || 'That did not work.')
  return j
}
export const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null)).toString()

// ---- the address bar: #/cluster/tab/rest. The back button of a phone works by itself then.
export const route = () => {
  const [cluster = '', tab = 'map', ...rest] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent)
  return { cluster, tab: tab || 'map', rest }
}
export const link = (...p) => '#/' + p.map(encodeURIComponent).join('/')
const still = matchMedia('(prefers-reduced-motion: reduce)')
/** Changes the page. With an element, that element grows into the new view (motion-source: R26). */
export function go(to, from) {
  const set = () => { location.hash = to; return new Promise((r) => setTimeout(r, 30)) }
  if (!document.startViewTransition || still.matches || !from || document.querySelector('.detail')) return void (location.hash = to)
  from.style.viewTransitionName = 'line'
  document.documentElement.dataset.travel = 'in'
  const t = document.startViewTransition(() => { from.style.viewTransitionName = ''; return set() })
  t.ready.catch(() => {}); t.finished.catch(() => {}).finally(() => { const d = document.querySelector('.detail'); if (d) d.style.animation = 'none'; delete document.documentElement.dataset.travel })
}

/** The chosen namespace of a cluster. Every page shares it, and it is still there tomorrow. */
export function useSpace(c, known) {
  const key = `ns:${c.id}`, [ns, set] = useState(() => localStorage[key] || '')
  return [known && !known.includes(ns) ? '' : ns, (v) => { if (v) localStorage[key] = v; else delete localStorage[key]; set(v) }]
}
export const Space = ({ ns, pick, list }) => html`<select class="keep" aria-label="Namespace" value=${ns} onChange=${(e) => pick(e.target.value)}><option value="">All namespaces</option>${list.map((s) => html`<option key=${s} value=${s}>${s}</option>`)}</select>`

/** Asks again and again while the page is visible. Keeps the old answer when one attempt fails. */
export function usePoll(path, every, deps = []) {
  const [s, set] = useState({ data: null, error: '' })
  const again = useRef(() => {})
  useEffect(() => {
    let on = true, timer
    set({ data: null, error: '' })
    const ask = async () => {
      clearTimeout(timer)
      if (!path) return
      if (!document.hidden) {
        try { const data = await api(path); if (on) set({ data, error: '' }) }
        catch (e) { if (on) set((o) => ({ data: o.data, error: e.message })) }
      }
      if (on && every) timer = setTimeout(ask, every)
    }
    again.current = ask
    const seen = () => { if (!document.hidden) ask() }
    document.addEventListener('visibilitychange', seen)
    ask()
    return () => { on = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen) }
  }, [path, ...deps])
  return [s.data, s.error, () => again.current()]
}

// ---- numbers and time
export const bytes = (n) => {
  if (n == null) return ''
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0
  while (n >= 1000 && i < 4) { n /= 1024; i++ }
  return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i]
}
export const cores = (n) => n == null ? '' : n < 1 ? Math.round(n * 1000) + 'm' : n.toFixed(1)
export const ago = (t) => {
  if (!t) return ''
  const s = Math.max(0, (Date.now() - new Date(t)) / 1000)
  for (const [n, w] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']]) if (s >= n) { const v = Math.floor(s / n); return `${v} ${w}${v > 1 ? 's' : ''}` }
  return Math.floor(s) + ' seconds'
}
export const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

// ---- plain words for what Kubernetes says
const REASON = {
  CrashLoopBackOff: 'Starts and crashes, again and again', Error: 'Stopped with an error', OOMKilled: 'Ran out of memory and was stopped',
  ImagePullBackOff: 'The image cannot be downloaded', ErrImagePull: 'The image cannot be downloaded', InvalidImageName: 'The image name is wrong',
  CreateContainerConfigError: 'A setting or secret it needs is missing', CreateContainerError: 'The container could not be made', RunContainerError: 'The container could not be started',
  Unschedulable: 'No machine has room for it', NotReady: 'Runs, but says it is not ready', Evicted: 'Was removed because the machine was full', Failed: 'Failed', Completed: 'Ends by itself, though it should keep running', ReplicaFailure: 'Kubernetes may not start more copies',
}
export const reason = (r) => REASON[r] || r || 'Not running'
/** The same with the word of Kubernetes, for whoever looks it up. */
export const why = (r) => REASON[r] && r !== 'Failed' ? `${REASON[r]} (${r})` : reason(r)
export const STATE = { ok: 'Running', warn: 'Needs a look', down: 'Down', starting: 'Starting', off: 'Switched off', dead: 'Leads nowhere' }

/** The kinds worth knowing, in one sentence each. The order is the order of the list. */
export const KNOWN = [
  ['Pod', 'One running copy of an app.'], ['Deployment', 'Keeps a number of copies of an app running and replaces them on an update.'],
  ['StatefulSet', 'Like a deployment, but every copy keeps its own name and disk. Made for databases.'], ['DaemonSet', 'Runs one copy on every machine.'],
  ['ReplicaSet', 'One version of a deployment. Kubernetes makes these by itself.'], ['Job', 'Runs once until it is done.'], ['CronJob', 'Starts a job on a timetable.'],
  ['Ingress', 'Sends a web address to a service.'], ['Service', 'A fixed name and port in front of the copies of an app.'], ['NetworkPolicy', 'Says which apps may talk to each other.'],
  ['ConfigMap', 'Settings an app reads.'], ['Secret', 'Passwords and keys an app reads.'], ['HorizontalPodAutoscaler', 'Changes the number of copies with the load.'],
  ['PersistentVolumeClaim', 'An app asking for a disk.'], ['PersistentVolume', 'The disk it got.'], ['StorageClass', 'Where new disks come from.'],
  ['Namespace', 'A folder for apps.'], ['Node', 'A machine of the cluster.'], ['Event', 'What Kubernetes did and what went wrong.'],
  ['ServiceAccount', 'Who an app is when it talks to Kubernetes.'], ['Role', 'A list of things that are allowed in one namespace.'], ['ClusterRole', 'A list of things that are allowed everywhere.'],
]

// ---- the kubectl command behind a button
export const kubectl = (c, ...p) => ['kubectl', ...(c.context && c.via === 'kubeconfig' ? ['--context', c.context] : []), ...p].join(' ')
const SHORT = { Deployment: 'deployment', StatefulSet: 'statefulset', DaemonSet: 'daemonset', Pod: 'pod', Job: 'job', CronJob: 'cronjob' }
export const obj = (a) => `${SHORT[a.kind] || a.kind.toLowerCase()}/${a.name}`
export const API = { Deployment: ['apps', 'deployments'], StatefulSet: ['apps', 'statefulsets'], DaemonSet: ['apps', 'daemonsets'], Pod: ['', 'pods'], CronJob: ['batch', 'cronjobs'], Job: ['batch', 'jobs'], Ingress: ['networking.k8s.io', 'ingresses'],
  Service: ['', 'services'], ReplicaSet: ['apps', 'replicasets'], ConfigMap: ['', 'configmaps'], Secret: ['', 'secrets'], PersistentVolumeClaim: ['', 'persistentvolumeclaims'], PersistentVolume: ['', 'persistentvolumes'], Node: ['', 'nodes'], Namespace: ['', 'namespaces'], HorizontalPodAutoscaler: ['autoscaling', 'horizontalpodautoscalers'] }

// ---- pictures
const TECH = [[/postgres|pgvector|timescale|cnpg|pgbouncer/, 'postgresql'], [/redis|valkey/, 'redis'], [/n8n/, 'n8n'], [/traefik|klipper-lb/, 'traefikproxy'], [/minio/, 'minio'], [/mariadb/, 'mariadb'], [/mysql/, 'mysql'], [/mongo/, 'mongodb'], [/rabbitmq/, 'rabbitmq'],
  [/nginx/, 'nginx'], [/grafana|loki|promtail|tempo/, 'grafana'], [/prometheus|alertmanager|node-exporter/, 'prometheus'], [/elasticsearch|kibana/, 'elasticsearch'], [/kafka|strimzi/, 'apachekafka'], [/cert-manager|jetstack/, 'letsencrypt'], [/argo/, 'argocd'],
  [/cilium/, 'cilium'], [/keycloak/, 'keycloak'], [/gitea/, 'gitea'], [/gitlab/, 'gitlab'], [/sentry/, 'sentry'], [/metabase/, 'metabase'], [/clickhouse/, 'clickhouse'], [/influxdb/, 'influxdb'], [/etcd/, 'etcd'], [/istio/, 'istio'], [/envoy/, 'envoyproxy'], [/caddy/, 'caddy'],
  [/vault/, 'vault'], [/ghost/, 'ghost'], [/wordpress/, 'wordpress'], [/supabase/, 'supabase'], [/cloudflared?/, 'cloudflare'], [/jenkins/, 'jenkins'], [/rancher\/|local-path/, 'rancher'], [/httpd|apache/, 'apache'], [/registry\.k8s\.io|kube-|coredns|metrics-server|kindest/, 'kubernetes'],
  [/(^|\/)node(:|$)/, 'nodejs'], [/(^|\/)python/, 'python'], [/(^|\/)golang/, 'go'], [/php/, 'php'], [/openjdk|temurin|(^|\/)java/, 'java'], [/dotnet|aspnet/, 'dotnetcore'], [/(^|\/)ruby/, 'ruby'], [/(^|\/)rust/, 'rust']]
const DARK = ['ghost', 'rust', 'apachekafka', 'sentry', 'vault'] // black marks, turned light on a dark ground
export const tech = (l) => { const s = (l.images || []).join(' ').toLowerCase(); return (TECH.find(([r]) => r.test(s)) || [])[1] }
export const Logo = ({ name, size = 28 }) => name
  ? html`<img class=${'logo' + (DARK.includes(name) ? ' flip' : '')} src=${`/icons/${name}.svg?2`} width=${size} height=${size} alt="" loading="lazy" />`
  : html`<svg class="logo plain" width=${size} height=${size} viewBox="0 0 28 28" aria-hidden="true"><path d="M14 3 24 8.5v11L14 25 4 19.500v-11zM4 8.500l10 5.500 10-5.500M14 14v11" /></svg>`
export const CLOUD = { aws: 'aws', gcp: 'gcp', azure: 'azure', digitalocean: 'digitalocean', hetzner: 'hetzner', docker: 'docker', k3s: 'k3s', rancher: 'rancher', kubernetes: 'kubernetes' }
export const CLOUD_NAME = { aws: 'Amazon EKS', gcp: 'Google GKE', azure: 'Azure AKS', digitalocean: 'DigitalOcean', hetzner: 'Hetzner', docker: 'Docker Desktop', k3s: 'k3s', rancher: 'RKE2', kubernetes: 'Kubernetes' }

const PATHS = {
  map: 'M3 6h6l6 12h6M3 18h4', clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0', machine: 'M4 4h16v7H4zM4 13h16v7H4zM8 7.500h.01M8 16.500h.01', all: 'M4 6h16M4 12h16M4 18h10',
  lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3', unlock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 6.700-1.400', search: 'm20 20-4.500-4.500M17 10.500a6.500 6.500 0 1 1-13 0 6.500 6.500 0 0 1 13 0', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  forward: 'M4 5h16v11H4zM9 20h6M12 16v4M12 8v5M9.500 10.500 12 13l2.500-2.500', close: 'M6 6l12 12M18 6 6 18', copy: 'M9 9h11v11H9zM15 9V4H4v11h5', back: 'M14 6l-6 6 6 6', check: 'm5 12.500 4.500 4.500L19 7.500', down: 'm7 10 5 5 5-5', up: 'm7 14 5-5 5 5', pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', more: 'M5 12h.01M12 12h.01M19 12h.01',
}
export const Icon = ({ name, size = 20 }) => html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path d=${PATHS[name]} /></svg>`

/** A color for life: the same app always gets the same line. Red is kept for trouble. */
export const color = (id) => { let h = 7; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `var(--l${h % 8})` }

// ---- small parts
export function Copy({ text, label = 'Copy' }) {
  const [done, set] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text) }
    catch { const t = Object.assign(document.createElement('textarea'), { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove() }
    set(true); setTimeout(() => set(false), 1400)
  }
  return html`<button class=${'mini' + (done ? ' done' : '')} onClick=${copy} aria-label=${label} title=${label}><${Icon} name=${done ? 'check' : 'copy'} size="16" /></button>`
}
export const Command = ({ text }) => html`<div class="command"><code>${text}</code><${Copy} text=${text} label="Copy the command" /></div>`

/** Press and hold: for what cannot be taken back. motion-source: micro-15 */
export function Hold({ children, onDone, busy }) {
  const [on, set] = useState(false)
  const timer = useRef(0)
  const start = () => { if (timer.current || busy) return; set(true); timer.current = setTimeout(() => { timer.current = 0; set(false); onDone() }, 900) }
  const stop = () => { clearTimeout(timer.current); timer.current = 0; set(false) }
  const key = (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start() } }
  return html`<button class=${'hold' + (on ? ' on' : '')} disabled=${busy} onPointerDown=${start} onPointerUp=${stop} onPointerLeave=${stop} onPointerCancel=${stop} onBlur=${stop} onKeyDown=${key} onKeyUp=${stop}><span>${children}</span><span class="over" aria-hidden="true">${children}</span></button>`
}

/** Waits that take longer than a moment say what they wait for. */
export const Wait = ({ children }) => html`<p class="wait" role="status"><i></i>${children}</p>`
export const Note = ({ title, children }) => html`<div class="note"><h3>${title}</h3>${children && html`<p>${children}</p>`}</div>`
