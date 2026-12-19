// The example cluster: a busy made-up shop, so the page can be seen full without a cluster. Nothing here leaves the browser.
const NOW = Date.now(), GB = 1024 ** 3, MB = 1024 ** 2
const back = (minutes) => new Date(NOW - minutes * 60000).toISOString()
let seed = 11
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const hex = (n) => Array.from({ length: n }, () => 'bcdfghjklmnpqrstvwxz2456789'[Math.floor(rnd() * 27)]).join('')
const NODES = [['ip-10-0-1-21', 'm7i.xlarge', 'a', 4, 16, .46, .63], ['ip-10-0-1-48', 'm7i.xlarge', 'a', 4, 16, .38, .57], ['ip-10-0-2-17', 'm7i.xlarge', 'b', 4, 16, .71, .74], ['ip-10-0-2-90', 'm7i.xlarge', 'b', 4, 16, .29, .48], ['ip-10-0-3-12', 'r7i.xlarge', 'c', 4, 32, .55, .93], ['ip-10-0-3-66', 'm7i.xlarge', 'c', 4, 16, .33, .41]]

// namespace, kind, name, image, copies wanted, ready, address, port, disk GB, disk used, memory MB per copy, what is wrong
const APPS = [
  ['shop', 'Deployment', 'storefront', 'node:22', 6, 6, 'shop.example.com', 3000, 0, 0, 310],
  ['shop', 'Deployment', 'admin', 'nginx:1.29-alpine', 2, 2, 'admin.example.com', 80, 0, 0, 42],
  ['shop', 'Deployment', 'api', 'golang:1.25', 4, 3, 'api.example.com', 8080, 0, 0, 480, 'OOMKilled'],
  ['shop', 'Deployment', 'search', 'elasticsearch:9.1.0', 1, 1, '', 9200, 100, .58, 3900],
  ['shop', 'Deployment', 'images', 'minio/minio:2026', 2, 2, 'cdn.example.com', 9000, 500, .71, 620],
  ['shop', 'Deployment', 'recommendations', 'python:3.14-slim', 3, 3, '', 8000, 0, 0, 890],
  ['payments', 'Deployment', 'checkout', 'eclipse-temurin:25', 3, 0, 'pay.example.com', 8443, 0, 0, 0, 'CrashLoopBackOff'],
  ['payments', 'Deployment', 'invoices', 'mcr.microsoft.com/dotnet/aspnet:10.0', 2, 2, '', 8080, 0, 0, 240],
  ['payments', 'Deployment', 'fraud-check', 'python:3.14', 2, 2, '', 8000, 0, 0, 1150],
  ['payments', 'StatefulSet', 'ledger-db', 'postgres:18', 3, 3, '', 5432, 200, .44, 2100],
  ['data', 'StatefulSet', 'postgres', 'postgres:18', 3, 3, '', 5432, 250, .91, 3300],
  ['data', 'StatefulSet', 'redis', 'redis:8.2', 3, 3, '', 6379, 20, .35, 540],
  ['data', 'StatefulSet', 'kafka', 'bitnami/kafka:4.1', 3, 3, '', 9092, 300, .62, 2600],
  ['data', 'StatefulSet', 'clickhouse', 'clickhouse/clickhouse-server:26.3', 2, 2, '', 8123, 800, .49, 5200],
  ['data', 'Deployment', 'metabase', 'metabase/metabase:v0.58', 1, 1, 'reports.example.com', 3000, 0, 0, 1400],
  ['messaging', 'StatefulSet', 'rabbitmq', 'rabbitmq:4.2-management', 3, 3, '', 5672, 30, .22, 390],
  ['messaging', 'Deployment', 'mailer', 'registry.example.com/mailer:2.9.1', 2, 0, '', 8080, 0, 0, 0, 'ImagePullBackOff'],
  ['messaging', 'Deployment', 'notifications', 'node:22', 2, 2, 'push.example.com', 8080, 0, 0, 180],
  ['messaging', 'Deployment', 'n8n', 'n8nio/n8n:2.4', 1, 1, 'flows.example.com', 5678, 10, .31, 420],
  ['platform', 'Deployment', 'argocd-server', 'quay.io/argoproj/argocd:v3.3', 2, 2, 'deploy.example.com', 443, 0, 0, 160],
  ['platform', 'StatefulSet', 'gitea', 'gitea/gitea:1.26', 1, 1, 'git.example.com', 3000, 80, .67, 510],
  ['platform', 'Deployment', 'keycloak', 'quay.io/keycloak/keycloak:26.5', 2, 2, 'login.example.com', 8080, 0, 0, 980],
  ['platform', 'StatefulSet', 'vault', 'hashicorp/vault:1.21', 3, 3, '', 8200, 10, .12, 210],
  ['platform', 'Deployment', 'sentry', 'getsentry/sentry:26.3', 1, 1, 'errors.example.com', 9000, 40, .55, 1700],
  ['platform', 'Deployment', 'old-wiki', 'wordpress:6', 0, 0, 'wiki.example.com', 80, 15, .4, 0],
  ['monitoring', 'StatefulSet', 'prometheus', 'quay.io/prometheus/prometheus:v3.9', 2, 2, '', 9090, 150, .78, 2900],
  ['monitoring', 'Deployment', 'grafana', 'grafana/grafana:13.0', 1, 1, 'grafana.example.com', 3000, 5, .28, 230],
  ['monitoring', 'StatefulSet', 'loki', 'grafana/loki:3.8', 1, 1, '', 3100, 100, .66, 1300],
  ['monitoring', 'DaemonSet', 'node-exporter', 'quay.io/prometheus/node-exporter:v1.11', 6, 6, '', 9100, 0, 0, 24],
  ['kube-system', 'Deployment', 'coredns', 'registry.k8s.io/coredns:v1.13', 2, 2, '', 53, 0, 0, 32],
  ['kube-system', 'DaemonSet', 'cilium', 'quay.io/cilium/cilium:v1.19', 6, 6, '', 0, 0, 0, 240],
  ['kube-system', 'Deployment', 'metrics-server', 'registry.k8s.io/metrics-server:v0.9', 1, 1, '', 443, 0, 0, 58],
  ['cert-manager', 'Deployment', 'cert-manager', 'quay.io/jetstack/cert-manager-controller:v1.20', 1, 1, '', 9402, 0, 0, 66],
]
const SAYS = { OOMKilled: '', CrashLoopBackOff: 'back-off 5m0s restarting failed container', ImagePullBackOff: 'registry.example.com/mailer:2.9.1 was not found' }
const SCALE = { 'shop/storefront': { min: 3, max: 12 }, 'shop/api': { min: 2, max: 10 }, 'shop/recommendations': { min: 2, max: 6 } }

let turn = 0
const lines = APPS.map(([ns, kind, name, image, want, ready, host, port, gb, full, mem, sick]) => {
  const born = 1440 * (20 + rnd() * 300), set = hex(9)
  const pods = Array.from({ length: want }, (_, i) => {
    const ill = sick && i >= ready, m = ill ? null : mem * MB * (.85 + rnd() * .3)
    return {
      name: kind === 'StatefulSet' ? `${name}-${i}` : kind === 'DaemonSet' ? `${name}-${hex(5)}` : `${name}-${set}-${hex(5)}`,
      phase: sick === 'ImagePullBackOff' && ill ? 'Pending' : 'Running', ready: !ill, restarts: ill && sick !== 'ImagePullBackOff' ? 14 + i : rnd() > .85 ? 1 : 0, lastRestart: '',
      reason: ill ? sick : null, message: ill ? SAYS[sick] : null, node: NODES[turn++ % 6][0], created: back(60 + rnd() * 9000), containers: [name], init: [],
      cpu: ill ? null : .02 + rnd() * mem / 4000, mem: m, memLimit: ill ? null : mem * MB * 1.8,
    }
  })
  const sum = (k) => pods.some((p) => p[k] != null) ? pods.reduce((a, p) => a + (p[k] || 0), 0) : null
  const own = kind === 'StatefulSet'
  return {
    id: `${ns}/${kind}/${name}`, ns, kind, name, system: ['kube-system', 'cert-manager'].includes(ns), state: !want ? 'off' : !ready ? 'down' : ready < want ? 'warn' : 'ok', ready, want,
    created: back(born), images: [image], cpu: sum('cpu'), mem: sum('mem'), pods,
    services: port ? [{ name, type: 'ClusterIP', ip: `172.20.${40 + turn}.${10 + want}`, public: [], ports: [{ name: 'main', port, target: port, node: null, protocol: 'TCP' }] }] : [],
    doors: host ? [{ via: 'Ingress', name, host, path: '/', tls: name !== 'old-wiki', cert: true, idle: false, service: name, port, broken: '' }] : [],
    disks: gb ? Array.from({ length: own ? want : 1 }, (_, i) => ({ name: own ? `data-${name}-${i}` : `${name}-data`, status: 'Bound', size: gb * GB, used: gb * GB * (i ? full * .8 : full), class: 'gp3', mode: 'ReadWriteOnce' })) : [],
    config: [{ kind: 'ConfigMap', name: `${name}-settings` }, ...(own || host ? [{ kind: 'Secret', name: `${name}-login` }] : [])], scaler: SCALE[`${ns}/${name}`] || null,
  }
})
lines.push({ id: 'shop/Ingress/summer-sale/', ns: 'shop', kind: 'Ingress', name: 'summer-sale', system: false, state: 'dead', ready: 0, want: 0, images: [], pods: [], services: [], disks: [], config: [], cpu: null, mem: null, missing: 'landing-page', doors: [{ via: 'Ingress', name: 'summer-sale', host: 'sale.example.com', path: '/', tls: true, service: 'landing-page', port: 80, broken: 'service' }] })
const RANK = { dead: 0, down: 0, warn: 1, starting: 2, ok: 3, off: 4 }
lines.sort((a, b) => a.system - b.system || RANK[a.state] - RANK[b.state])

const JOBS = [['data', 'nightly-backup', '0 2 * * *', 1440, 'done', 14], ['data', 'report-emails', '30 7 * * *', 1440, 'done', 3], ['payments', 'settle-cards', '*/15 * * * *', 15, 'done', 1], ['payments', 'exchange-rates', '5 * * * *', 60, 'failed', 1], ['shop', 'sitemap', '0 */6 * * *', 360, 'done', 2], ['shop', 'reindex-search', '0 4 * * 0', 10080, 'done', 47], ['platform', 'clean-registry', '0 5 * * 1', 10080, 'done', 9], ['monitoring', 'trim-logs', '0 3 * * *', 1440, 'done', 6]]
const jobs = JOBS.map(([ns, name, schedule, every, state, took]) => ({
  ns, name, kind: 'CronJob', system: false, schedule, zone: null, paused: name === 'clean-registry', last: back(every / 3),
  runs: [0, 1, 2].map((i) => { const at = every / 3 + i * every, id = `${name}-${29961000 - i * every}`; return { name: id, state: i ? 'done' : state, started: back(at), ended: back(Math.max(0, at - took)), pods: [`${id}-${hex(5)}`] } }),
}))
const nodes = NODES.map(([name, machine, zone, cpu, mem, c, m], i) => ({
  name, ready: true, cordoned: false, control: false, os: 'Amazon Linux 2023', kubelet: 'v1.34.2', machine, zone: `eu-central-1${zone}`, ip: name.slice(3).replaceAll('-', '.'), cpuAsked: cpu * Math.min(.94, c + .22), cpuFree: cpu, memAsked: mem * GB * Math.min(.92, m + .08), memFree: mem * GB, pool: machine.startsWith('r') ? 'memory' : 'general', cpu: cpu * c, cpuTotal: cpu, mem: mem * GB * m, memTotal: mem * GB,
  disk: { size: 100 * GB, used: (32 + i * 7) * GB }, pods: lines.flatMap((l) => l.pods).filter((p) => p.node === name).length, podsMax: 58, created: back(86400),
}))
const pod = (name) => lines.find((l) => l.name === name).pods.at(-1).name
const alerts = [
  { code: 'app', level: 'down', ns: 'payments', app: 'checkout', kind: 'Deployment', reason: 'CrashLoopBackOff', message: '' },
  { code: 'app', level: 'down', ns: 'messaging', app: 'mailer', kind: 'Deployment', reason: 'ImagePullBackOff', message: '' },
  { code: 'dead-address', level: 'down', ns: 'shop', host: 'sale.example.com', name: 'summer-sale', via: 'Ingress', service: 'landing-page', broken: 'service' },
  { code: 'app', level: 'warn', ns: 'shop', app: 'api', kind: 'Deployment', reason: 'OOMKilled', message: '' },
  { code: 'disk', level: 'warn', ns: 'data', app: 'postgres', kind: 'StatefulSet', disk: 'data-postgres-0', percent: 91 },
  { code: 'node-memory', level: 'warn', node: 'ip-10-0-3-12', percent: 93 },
  { code: 'job', level: 'warn', ns: 'payments', name: 'exchange-rates', kind: 'CronJob' },
]
const events = [
  ['payments', pod('checkout'), 'BackOff', 'Back-off restarting failed container checkout', 212, 1], ['messaging', pod('mailer'), 'Failed', 'Failed to pull image "registry.example.com/mailer:2.9.1": not found', 96, 2],
  ['shop', pod('api'), 'OOMKilling', 'Memory cgroup out of memory: killed process 4121 (api)', 14, 9], ['payments', 'exchange-rates', 'BackoffLimitExceeded', 'Job has reached the specified backoff limit', 1, 20],
  ['shop', 'storefront', 'FailedGetResourceMetric', 'failed to get cpu utilization: no metrics known for one pod', 3, 44], ['data', 'postgres-0', 'Unhealthy', 'Readiness probe failed: the database system is starting up', 5, 130],
  ['platform', 'sentry', 'FailedScheduling', '0/6 nodes are available: 2 Insufficient memory', 2, 300],
].map(([ns, name, reason, message, count, at]) => ({ ns, kind: 'Pod', name, reason, message, count, at: back(at) }))
const map = () => ({ provider: 'aws', version: 'v1.34.2', metrics: true, unread: [], scoped: null, namespaces: [...new Set(lines.map((l) => l.ns))], nodes, lines: structuredClone(lines), jobs, events, alerts, disks: lines.flatMap((l) => l.disks.map((d) => ({ ...d, ns: l.ns, inUse: l.want > 0 }))) })

// ---- what "kubectl get" would print: kind, API group, columns, rows (namespace, name, the other cells)
const age = (t) => { const m = (NOW - new Date(t)) / 60000; return m > 2880 ? Math.floor(m / 1440) + 'd' : m > 120 ? Math.floor(m / 60) + 'h' : Math.floor(m) + 'm' }
const of = (k) => lines.filter((l) => l.kind === k), real = () => lines.filter((l) => l.config.length)
const RBAC = 'rbac.authorization.k8s.io', NET = 'networking.k8s.io'
const T = {
  pods: ['Pod', '', ['Name', 'Ready', 'Status', 'Restarts', 'Age', 'Node'], () => lines.flatMap((l) => l.pods.map((p) => [l.ns, p.name, p.ready ? '1/1' : '0/1', p.reason || p.phase, p.restarts, age(p.created), p.node]))],
  deployments: ['Deployment', 'apps', ['Name', 'Ready', 'Up-to-date', 'Available', 'Age'], () => of('Deployment').map((l) => [l.ns, l.name, `${l.ready}/${l.want}`, l.want, l.ready, age(l.created)])],
  statefulsets: ['StatefulSet', 'apps', ['Name', 'Ready', 'Age'], () => of('StatefulSet').map((l) => [l.ns, l.name, `${l.ready}/${l.want}`, age(l.created)])],
  daemonsets: ['DaemonSet', 'apps', ['Name', 'Desired', 'Ready', 'Age'], () => of('DaemonSet').map((l) => [l.ns, l.name, l.want, l.ready, age(l.created)])],
  replicasets: ['ReplicaSet', 'apps', ['Name', 'Desired', 'Ready', 'Age'], () => of('Deployment').filter((l) => l.want).map((l) => [l.ns, l.pods[0].name.replace(/-\w+$/, ''), l.want, l.ready, age(l.created)])],
  jobs: ['Job', 'batch', ['Name', 'Status', 'Age'], () => jobs.flatMap((j) => j.runs.map((r) => [j.ns, r.name, r.state === 'done' ? 'Complete' : 'Failed', age(r.started)]))],
  cronjobs: ['CronJob', 'batch', ['Name', 'Schedule', 'Suspend', 'Last schedule'], () => jobs.map((j) => [j.ns, j.name, j.schedule, String(j.paused), age(j.last)])],
  horizontalpodautoscalers: ['HorizontalPodAutoscaler', 'autoscaling', ['Name', 'Min', 'Max', 'Replicas'], () => lines.filter((l) => l.scaler).map((l) => [l.ns, l.name, l.scaler.min, l.scaler.max, l.want])],
  ingresses: ['Ingress', NET, ['Name', 'Class', 'Hosts', 'Ports'], () => lines.filter((l) => l.doors.length).map((l) => [l.ns, l.name, 'alb', l.doors[0].host, l.doors[0].tls ? '80, 443' : '80'])],
  services: ['Service', '', ['Name', 'Type', 'Cluster-IP', 'Ports', 'Age'], () => lines.flatMap((l) => l.services.map((s) => [l.ns, s.name, s.type, s.ip, `${s.ports[0].port}/TCP`, age(l.created)]))],
  networkpolicies: ['NetworkPolicy', NET, ['Name', 'Pod-selector', 'Age'], () => ['shop', 'payments', 'data'].map((n) => [n, 'default-deny', '<none>', '210d'])],
  ingressclasses: ['IngressClass', NET, ['Name', 'Controller'], () => [['', 'alb', 'ingress.k8s.aws/alb']]],
  configmaps: ['ConfigMap', '', ['Name', 'Data', 'Age'], () => real().map((l) => [l.ns, `${l.name}-settings`, 3, age(l.created)])],
  secrets: ['Secret', '', ['Name', 'Type', 'Data', 'Age'], () => real().filter((l) => l.config.length > 1).map((l) => [l.ns, `${l.name}-login`, 'Opaque', 2, age(l.created)])],
  resourcequotas: ['ResourceQuota', '', ['Name', 'Age'], () => []], limitranges: ['LimitRange', '', ['Name', 'Age'], () => []],
  persistentvolumeclaims: ['PersistentVolumeClaim', '', ['Name', 'Status', 'Capacity', 'Storage class'], () => lines.flatMap((l) => l.disks.map((d) => [l.ns, d.name, d.status, d.size / GB + 'Gi', d.class]))],
  persistentvolumes: ['PersistentVolume', '', ['Name', 'Capacity', 'Status', 'Claim'], () => lines.flatMap((l) => l.disks.map((d) => ['', `pvc-${d.name}`, d.size / GB + 'Gi', 'Bound', `${l.ns}/${d.name}`]))],
  storageclasses: ['StorageClass', 'storage.k8s.io', ['Name', 'Provisioner', 'Reclaim policy'], () => [['', 'gp3', 'ebs.csi.aws.com', 'Delete'], ['', 'io2', 'ebs.csi.aws.com', 'Retain']]],
  serviceaccounts: ['ServiceAccount', '', ['Name', 'Age'], () => real().map((l) => [l.ns, l.name, age(l.created)])],
  roles: ['Role', RBAC, ['Name', 'Age'], () => ['vault', 'argocd-server', 'sentry'].map((n) => ['platform', n, '210d'])],
  rolebindings: ['RoleBinding', RBAC, ['Name', 'Role'], () => ['vault', 'argocd-server', 'sentry'].map((n) => ['platform', n, 'Role/' + n])],
  clusterroles: ['ClusterRole', RBAC, ['Name', 'Age'], () => ['admin', 'cluster-admin', 'edit', 'view', 'cilium', 'cert-manager'].map((n) => ['', n, '320d'])],
  clusterrolebindings: ['ClusterRoleBinding', RBAC, ['Name', 'Role'], () => ['cluster-admin', 'cilium', 'cert-manager'].map((n) => ['', n, 'ClusterRole/' + n])],
  nodes: ['Node', '', ['Name', 'Status', 'Age', 'Version'], () => nodes.map((n) => ['', n.name, 'Ready', '60d', n.kubelet])],
  namespaces: ['Namespace', '', ['Name', 'Status', 'Age'], () => [...new Set(lines.map((l) => l.ns)), 'default'].map((n) => ['', n, 'Active', '320d'])],
  events: ['Event', '', ['Name', 'Reason', 'Message', 'Count'], () => events.map((e) => [e.ns, e.name, e.reason, e.message, e.count])],
  customresourcedefinitions: ['CustomResourceDefinition', 'apiextensions.k8s.io', ['Name', 'Age'], () => ['applications.argoproj.io', 'certificates.cert-manager.io', 'ciliumnetworkpolicies.cilium.io', 'servicemonitors.monitoring.coreos.com'].map((n) => ['', n, '320d'])],
  applications: ['Application', 'argoproj.io', ['Name', 'Sync status', 'Health status'], () => ['shop', 'payments', 'data', 'messaging', 'platform', 'monitoring'].map((n) => ['platform', n, n === 'messaging' ? 'OutOfSync' : 'Synced', ['payments', 'messaging'].includes(n) ? 'Degraded' : 'Healthy'])],
  certificates: ['Certificate', 'cert-manager.io', ['Name', 'Ready', 'Secret', 'Age'], () => lines.filter((l) => l.doors[0]?.tls).map((l) => [l.ns, l.name, 'True', `${l.name}-tls`, '64d'])],
  ciliumnetworkpolicies: ['CiliumNetworkPolicy', 'cilium.io', ['Name', 'Age'], () => [['payments', 'only-from-shop', '180d'], ['data', 'no-internet', '180d']]],
  servicemonitors: ['ServiceMonitor', 'monitoring.coreos.com', ['Name', 'Age'], () => real().slice(0, 12).map((l) => [l.ns, l.name, '120d'])],
  poddisruptionbudgets: ['PodDisruptionBudget', 'policy', ['Name', 'Min available'], () => ['storefront', 'api'].map((n) => ['shop', n, 2])],
  leases: ['Lease', 'coordination.k8s.io', ['Name', 'Holder'], () => nodes.map((n) => ['kube-node-lease', n.name, n.name])],
  priorityclasses: ['PriorityClass', 'scheduling.k8s.io', ['Name', 'Value'], () => [['', 'system-cluster-critical', 2000000000], ['', 'system-node-critical', 2000001000]]],
}
const ALONE = ['persistentvolumes', 'storageclasses', 'clusterroles', 'clusterrolebindings', 'nodes', 'namespaces', 'customresourcedefinitions', 'ingressclasses', 'priorityclasses']
const HELM = [['argocd', 'platform', 'argo-cd', '9.4.1', 12], ['cert-manager', 'cert-manager', 'cert-manager', '1.20.0', 5], ['cilium', 'kube-system', 'cilium', '1.19.2', 8], ['grafana', 'monitoring', 'grafana', '11.2.0', 21], ['prometheus', 'monitoring', 'kube-prometheus-stack', '82.1.0', 17], ['rabbitmq', 'messaging', 'rabbitmq', '17.0.3', 4], ['vault', 'platform', 'vault', '0.33.0', 3]]

// ---- the objects themselves, made up from the same shop
const podSpec = (l) => ({
  serviceAccountName: l.name,
  containers: [{
    name: l.name, image: l.images[0], ...(l.services.length && { ports: [{ name: 'main', containerPort: l.services[0].ports[0].port }] }),
    env: [{ name: 'LOG_LEVEL', valueFrom: { configMapKeyRef: { name: `${l.name}-settings`, key: 'LOG_LEVEL' } } }],
    resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '512Mi' } },
    ...(l.services.length && { readinessProbe: { httpGet: { path: '/healthz', port: 'main' }, periodSeconds: 10, failureThreshold: 3 }, livenessProbe: { httpGet: { path: '/healthz', port: 'main' }, periodSeconds: 20, failureThreshold: 5 } }),
    ...(l.disks.length && { volumeMounts: [{ name: 'data', mountPath: '/data' }] }),
  }],
})
function thing(plural, ns, name) {
  const [kind, group] = T[plural] || [], owner = lines.find((l) => l.pods.some((p) => p.name === name)), pod = owner?.pods.find((p) => p.name === name)
  const l = lines.find((l) => l.kind === kind && l.ns === ns && l.name === name) || lines.find((l) => l.ns === ns && (l.name === name || l.disks.some((d) => d.name === name) || `${l.name}-settings` === name)), n = nodes.find((n) => n.name === name), j = jobs.find((j) => j.name === name)
  const o = { apiVersion: (group ? group + '/' : '') + 'v1', kind, metadata: { name, ...(ns && { namespace: ns }), labels: { app: owner?.name || name }, creationTimestamp: pod?.created || l?.created || back(90000) } }
  if (plural === 'pods' && pod) {
    if (owner.kind !== 'Pod') o.metadata.ownerReferences = [{ kind: owner.kind === 'Deployment' ? 'ReplicaSet' : owner.kind, name: owner.kind === 'Deployment' ? name.replace(/-\w+$/, '') : owner.name, controller: true }]
    const ill = pod.reason && pod.reason !== 'OOMKilled', exit = { reason: pod.reason === 'OOMKilled' ? 'OOMKilled' : 'Error', exitCode: pod.reason === 'OOMKilled' ? 137 : 1, finishedAt: back(4) }
    o.spec = { nodeName: pod.node, ...podSpec(owner) }
    o.status = { phase: pod.phase, qosClass: 'Burstable', podIP: '10.0.2.' + (name.charCodeAt(name.length - 1) + 20), containerStatuses: [{ name: owner.name, ready: pod.ready, restartCount: pod.restarts, state: ill ? { waiting: { reason: pod.reason } } : { running: { startedAt: pod.created } }, ...(pod.restarts && { lastState: { terminated: exit } }) }] }
  } else if (l && ['deployments', 'statefulsets', 'daemonsets'].includes(plural)) {
    o.spec = { ...(plural !== 'daemonsets' && { replicas: l.want }), selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec: podSpec(l) } }; o.status = { readyReplicas: l.ready, replicas: l.want }
  } else if (l?.services[0] && plural === 'services') o.spec = { type: 'ClusterIP', clusterIP: l.services[0].ip, selector: { app: l.name }, ports: l.services[0].ports.map((p) => ({ name: p.name, port: p.port, targetPort: p.target, protocol: 'TCP' })) }
  else if (l?.doors[0] && plural === 'ingresses') o.spec = { ingressClassName: 'alb', rules: l.doors.map((d) => ({ host: d.host, http: { paths: [{ path: d.path, pathType: 'Prefix', backend: { service: { name: d.service, port: { number: d.port } } } }] } })) }
  else if (l?.disks[0] && plural === 'persistentvolumeclaims') { o.spec = { accessModes: ['ReadWriteOnce'], storageClassName: 'gp3', resources: { requests: { storage: l.disks[0].size / GB + 'Gi' } } }; o.status = { phase: 'Bound', capacity: { storage: l.disks[0].size / GB + 'Gi' } } }
  else if (plural === 'configmaps') o.data = { LOG_LEVEL: 'info', REGION: 'eu-central-1', FEATURE_FLAGS: 'new-checkout,fast-search' }
  else if (plural === 'secrets') { o.type = 'Opaque'; o.data = { PASSWORD: '(hidden)', USERNAME: '(hidden)' } }
  else if (n) { o.spec = { podCIDR: '10.0.0.0/24' }; o.status = { nodeInfo: { osImage: n.os, kubeletVersion: n.kubelet }, capacity: { cpu: String(n.cpuTotal), memory: n.memTotal / GB + 'Gi', pods: '58' } } }
  else if (j && plural === 'cronjobs') o.spec = { schedule: j.schedule, suspend: j.paused, concurrencyPolicy: 'Forbid', jobTemplate: { spec: { template: { spec: { restartPolicy: 'Never', containers: [{ name, image: 'busybox:1.37', command: ['sh', '-c', './run.sh'] }] } } } } }
  return o
}
const word = (v) => typeof v !== 'string' ? String(v) : v === '' || /^[\d*&!%@`{[]|: | #|^(true|false|null|yes|no)$/.test(v) ? JSON.stringify(v) : v
function yaml(v, pad = '') {
  if (Array.isArray(v)) return v.map((x) => x && typeof x === 'object' ? `${pad}- ${yaml(x, pad + '  ').trimStart()}` : `${pad}- ${word(x)}\n`).join('')
  return Object.entries(v).map(([k, x]) => x && typeof x === 'object' ? `${pad}${k}:\n${yaml(x, Array.isArray(x) ? pad : pad + '  ')}` : `${pad}${k}: ${word(x)}\n`).join('')
}
const CALM = [['Normal', 'Scheduled', 'Successfully assigned the pod to a machine', 1, 47], ['Normal', 'Pulled', 'Container image already present on machine', 1, 46], ['Normal', 'Started', 'Started container', 1, 46]]
const said = (names) => [...events.filter((e) => names.includes(e.name)).map((e) => ({ ...e, type: 'Warning' })), ...CALM.map(([type, reason, message, count, at]) => ({ type, reason, message, count, kind: 'Pod', name: names.find((n) => lines.some((l) => l.pods.some((p) => p.name === n))) || names[0], at: back(at) }))].sort((a, b) => a.at < b.at ? 1 : -1)
function usage(names) {
  const p = lines.flatMap((l) => l.pods).filter((p) => names.includes(p.name)), n = nodes.find((n) => n.name === names[0]), cpu = n ? n.cpu : p.reduce((a, p) => a + (p.cpu || 0), 0), mem = n ? n.mem : p.reduce((a, p) => a + (p.mem || 0), 0)
  return mem ? Array.from({ length: 120 }, (_, i) => { const w = Math.sin(i / 17) * .16 + Math.sin(i / 5.3) * .06; return [Math.floor(NOW / 1000) - (119 - i) * 60, cpu * (i === 119 ? 1 : 1 + w * 2), mem * (i === 119 ? 1 : 1 + w * .5 - (119 - i) * .0008)] }) : []
}

export const DEMO = { id: 'demo', name: 'Example', group: 'To look around', provider: 'aws', phase: 'ready', error: '', via: 'demo', context: '', host: '', version: 'v1.34.2', unlocked: false, forwards: [{ ns: 'data', service: 'postgres', port: 5432, local: 5432, error: '' }] }

/** Answers like the server would. */
export function answer(path, method, body) {
  const [where, search = ''] = path.split('?'), q = Object.fromEntries(new URLSearchParams(search)), what = where.replace(/^\/(c|clusters)\/demo\/?/, '')
  if (where === '/clusters/demo') { if (method === 'PATCH') DEMO.unlocked = !!body.unlocked; return { ok: true } }
  if (what === 'open') { DEMO.forwards = [...DEMO.forwards, { ...body, local: body.port < 1024 ? 8000 + body.port : body.port, error: '' }]; return { ok: true } }
  if (what.startsWith('open/')) { DEMO.forwards = DEMO.forwards.filter((f) => f.local !== +what.slice(5)); return { ok: true } }
  if (what === 'reveal') return { value: 'example-only' }
  if (what === 'apply' && body.dry) {
    const all = body.yaml.split(/^---\s*$/m).map((t) => ({ kind: /^kind:\s*(\S+)/m.exec(t)?.[1], name: /^metadata:[^\n]*\n(?:\s+.*\n)*?\s+name:\s*(\S+)/m.exec(t)?.[1], ns: /^\s+namespace:\s*(\S+)/m.exec(t)?.[1] || body.ns })).filter((o) => o.kind)
    if (!all.length) throw new Error('There is no object in this text.')
    return { total: all.length, objects: all.map((o) => ({ ...o, name: o.name || '?', what: 'new', from: '', to: '' })) }
  }
  if (method !== 'GET') throw new Error('This is the example cluster, so nothing happened.')
  if (what === 'map') return map()
  if (what === 'kinds') return Object.entries(T).map(([plural, [kind, group]]) => ({ group, version: 'v1', plural, kind, namespaced: !ALONE.includes(plural) }))
  if (what === 'counts') return Object.fromEntries(Object.entries(T).map(([p, t]) => [t[1] ? `${p}.${t[1]}` : p, t[3]().length]))
  if (what === 'table') { const t = T[q.plural]; return { columns: t[2], rows: t[3]().map(([ns, name, ...c]) => ({ ns, name, cells: [name, ...c] })), more: 0 } }
  if (what === 'helm') return HELM.map(([name, ns, chart, version, revision]) => ({ name, ns, chart, version, revision, status: 'deployed' }))
  if (what === 'object') return thing(q.plural, q.ns, q.name)
  if (what === 'events') return said(q.names.split(','))
  if (what === 'load') return usage(q.names.split(','))
  if (what === 'history') { const l = lines.find((l) => l.ns === q.ns && l.name === q.name); return [3, 2, 1].map((i) => { const t = structuredClone(thing('deployments', l.ns, l.name).spec.template); if (i < 3) t.spec.containers[0].resources.limits.memory = i === 2 ? '384Mi' : '256Mi'; if (i < 2) delete t.spec.containers[0].livenessProbe; return { revision: 39 + i, ready: i === 3 ? l.ready : 0, images: l.images, created: back(4000 * (4 - i)), template: yaml(t) } }) }
  if (what === 'config') return { keys: q.kind === 'Secret' ? [{ key: 'PASSWORD', size: 12 }, { key: 'USERNAME', size: 12 }] : [{ key: 'LOG_LEVEL', value: 'info' }, { key: 'REGION', value: 'eu-central-1' }, { key: 'FEATURE_FLAGS', value: 'new-checkout,fast-search' }] }
  if (what === 'yaml') return { editable: q.plural !== 'secrets', yaml: yaml(thing(q.plural, q.ns, q.name)) }
  throw new Error('The example does not have this.')
}

const CRASH = ['INFO starting checkout 7.3.0', 'INFO reading settings', 'ERROR cannot reach payment gateway: connection refused', 'FATAL giving up after 3 attempts']
const WAYS = ['/', '/products', '/cart', '/v2/prices', '/search?q=lamp', '/products/4711', '/healthz']
/** Looks like an EventSource, talks like an app. */
export function demoLogs(pods) {
  let n = 0
  const pick = (a) => a[Math.floor(Math.random() * a.length)]
  const write = (at) => {
    const p = pick(pods); if (p.startsWith('mailer')) return
    const text = p.startsWith('checkout') ? CRASH[n++ % 4] : Math.random() > .95 ? 'WARN slow answer from the database, 812 ms' : `INFO GET ${pick(WAYS)} 200 ${4 + Math.floor(Math.random() * 90)} ms`
    s.onmessage?.({ data: JSON.stringify({ pod: p, line: `${new Date(at).toISOString()} ${text}` }) })
  }
  const timer = setInterval(() => write(Date.now()), 900)
  const s = { readyState: 1, close: () => clearInterval(timer), addEventListener() {} }
  setTimeout(() => { s.onopen?.(); for (let i = 60; i; i--) write(Date.now() - i * 1700) })
  return s
}
