// Drives the page against the demo shop on a local cluster, as a person would. Changes things there, and only there.
//   kubectl apply -f demo/demo.yaml
//   node tests/page.mjs [cluster id]        needs Playwright; PLAYWRIGHT_FROM=<a package.json that has it> if it lives elsewhere
import { createRequire } from 'module'
import { execFileSync } from 'child_process'
import assert from 'assert/strict'
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright')
const BASE = `http://127.0.0.1:${process.env.YARD_PORT || 3270}`, ID = process.argv[2] || 'local-docker-desktop'
const kubectl = (...a) => execFileSync('kubectl', ['--context', 'docker-desktop', '-n', 'shop', ...a], { encoding: 'utf8' }).trim()
const app = (kind, name, view) => `${BASE}/#/${ID}/map/${encodeURIComponent(`shop/${kind}/${name}`)}${view ? '/' + view : ''}`
const lock = (unlocked) => fetch(`${BASE}/api/clusters/${ID}`, { method: 'PATCH', headers: { 'X-Yard': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ unlocked }) })
const until = async (what, f, ms = 45000) => { const end = Date.now() + ms; for (;;) { if (await f()) return; if (Date.now() > end) throw new Error('Waited too long for: ' + what); await new Promise((r) => setTimeout(r, 500)) } }

const browser = await chromium.launch()
const errors = []
const open = async (url, size = { width: 1440, height: 900 }) => { const p = await (await browser.newContext({ viewport: size })).newPage(); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && !/400|403/.test(m.text()) && errors.push(m.text())); await p.goto(url); return p }
const tests = {
  async 'a stranger cannot change anything'() {
    const r = (h, url = '/api/clusters/' + ID) => fetch(BASE + url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...h }, body: '{"unlocked":true}' }).then((r) => r.status)
    assert.equal(await r({}), 403)
    assert.equal(await r({ Origin: 'https://evil.example', 'X-Yard': '1' }), 403)
  },
  async 'the map shows the shop and what is broken'() {
    const p = await open(`${BASE}/#/${ID}`)
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('.ring.wide i')].filter((i) => i.offsetWidth > 8).length), 0)
    for (const t of ['checkout is down', 'mailer is down', 'old.example.com leads nowhere', 'shop.example.com']) await p.getByText(t).first().waitFor()
  },
  async 'a service opens on this computer and closes again'() {
    const p = await open(app('Deployment', 'storefront'))
    await p.getByRole('button', { name: 'Open 80 here' }).click()
    const a = p.locator('.detail .way.on a'); await a.waitFor()
    const url = await a.getAttribute('href')
    assert.match(await (await fetch(url)).text(), /Welcome to nginx/)
    await p.locator('.detail').getByRole('button', { name: 'Close', exact: true }).last().click()
    await p.getByRole('button', { name: 'Open 80 here' }).waitFor()
    await assert.rejects(fetch(url))
  },
  async 'a secret stays hidden until somebody asks'() {
    const p = await open(app('StatefulSet', 'postgres', 'settings'))
    await p.getByText('POSTGRES_PASSWORD').waitFor(); await p.getByText('characters, hidden').waitFor()
    assert.equal(await p.getByText('demo-only').count(), 0)
    await p.getByRole('button', { name: 'Show' }).click(); await p.getByText('demo-only').waitFor()
    const y = await (await fetch(`${BASE}/api/c/${ID}/yaml?version=v1&plural=secrets&ns=shop&name=postgres-login`)).text()
    assert.ok(!y.includes(Buffer.from('demo-only').toString('base64')))
  },
  async 'the logs say why the checkout crashes'() { const p = await open(app('Deployment', 'checkout', 'logs')); await p.locator('.out .bad', { hasText: 'cannot reach payments' }).first().waitFor() },
  async 'copies, restart, an earlier version and YAML'() {
    const p = await open(app('Deployment', 'redis'))
    const replicas = () => kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.spec.replicas}')
    for (const [button, want] of [['One copy more', '2'], ['One copy less', '1']]) {
      await p.locator('.stepper span', { hasText: want === '2' ? '1 copy' : '2 copies' }).waitFor()
      await p.getByRole('button', { name: button }).click(); await p.getByRole('button', { name: 'Change', exact: true }).click(); await until('replicas ' + want, () => replicas() === want)
    }
    const before = kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.spec.template.metadata.annotations}')
    await p.getByRole('button', { name: 'Restart' }).click(); await p.locator('.ask').getByRole('button', { name: 'Restart' }).click()
    await until('a restart', () => kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.spec.template.metadata.annotations}') !== before)
    await p.getByRole('tab', { name: 'Versions' }).click(); await p.getByRole('button', { name: 'Go back' }).first().click()
    const now = kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.metadata.annotations.deployment\\.kubernetes\\.io/revision}')
    await p.locator('.ask .diff').waitFor(); await p.locator('.ask .main').click()
    await until('a new revision', () => kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.metadata.annotations.deployment\\.kubernetes\\.io/revision}') !== now)
    await p.goto(`${BASE}/#/${ID}/all/configmaps/shop/web-settings/yaml`)
    const t = p.locator('.cm-content[contenteditable=true]'); await t.waitFor(); const word = 'hello ' + Date.now()
    await p.locator('.cm-line', { hasText: 'GREETING' }).click(); await p.keyboard.press('End'); await p.keyboard.press('Shift+Home'); await p.keyboard.type(`GREETING: ${word}`); await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'Review the change' }).click(); await p.locator('.diff ins', { hasText: word }).waitFor(); assert.equal(await p.locator('.diff del').count(), 1); await p.getByRole('button', { name: 'Save to the cluster' }).click(); await p.getByText('Saved').waitFor()
    assert.equal(kubectl('get', 'cm', 'web-settings', '-o', 'jsonpath={.data.GREETING}'), word)
  },
  async 'a copy is replaced after holding the button'() {
    const p = await open(app('StatefulSet', 'postgres')); const uid = () => { try { return kubectl('get', 'pod', 'postgres-0', '-o', 'jsonpath={.metadata.uid}') } catch { return old } }
    const old = kubectl('get', 'pod', 'postgres-0', '-o', 'jsonpath={.metadata.uid}')
    await p.getByRole('button', { name: 'Replace' }).click(); const hold = p.locator('.hold'); await hold.hover()
    await p.mouse.down(); await p.waitForTimeout(250); await p.mouse.up(); await p.waitForTimeout(900); assert.equal(uid(), old, 'letting go early must change nothing')
    await p.mouse.down(); await p.waitForTimeout(1100); await p.mouse.up(); await until('a new pod', () => uid() !== old)
  },
  async 'a shell runs inside a pod'() {
    const p = await open(app('Deployment', 'storefront', 'shell')); await p.locator('.xterm-screen').waitFor(); assert.match(await p.locator('.shell select').inputValue(), /^storefront-/); await p.waitForTimeout(1500)
    await p.keyboard.type('echo $((6*7))-$GREETING\n'); await until('the answer of the shell', async () => /42-/.test(await p.locator('.xterm-rows').innerText()))
  },
  async 'a job runs now'() {
    const p = await open(`${BASE}/#/${ID}/jobs`); const jobs = () => kubectl('get', 'jobs', '-o', 'name').split('\n').filter((j) => j.includes('manual')).length; const n = jobs()
    await p.getByText('Every 5 minutes').waitFor(); await p.getByRole('button', { name: 'Run now' }).click(); await p.waitForTimeout(400); assert.equal(jobs(), n, 'it asks first'); await p.getByRole('button', { name: 'Run it' }).click(); await until('a new job', () => jobs() > n)
  },
  async 'the example cluster is full and stays in the browser'() {
    const p = await open(`${BASE}/#/demo`), asked = []; p.on('request', (r) => /demo/.test(r.url()) && !/demo\.js/.test(r.url()) && asked.push(r.url()))
    await p.getByText('checkout is down').waitFor(); assert.ok(await p.locator('.line').count() >= 30)
    await p.goto(`${BASE}/#/demo/all`); await p.locator('.board a', { hasText: 'Deployment' }).click(); await p.locator('td', { hasText: 'storefront' }).first().waitFor()
    await p.goto(`${BASE}/#/demo/all`); await p.getByLabel('Find anything').fill('redis'); await p.locator('.found a', { hasText: 'redis-0' }).first().waitFor()
    await p.goto(`${BASE}/#/demo/map/${encodeURIComponent('payments/Deployment/checkout')}/logs`); await p.locator('.out .bad').first().waitFor()
    assert.deepEqual(asked, [])
  },
  async 'a page that is open during an update loads the new one'() {
    const p = await open('about:blank'); let id = 'old', loads = 0
    await p.route('**/api/clusters', async (r) => { const a = await r.fetch(); await r.fulfill({ response: a, json: { ...(await a.json()), page: id } }) })
    p.on('load', () => loads++); await p.goto(`${BASE}/#/${ID}`); await p.getByText('checkout is down').waitFor(); await p.waitForTimeout(4500); assert.equal(loads, 1)
    id = 'new'; await until('a reload', () => loads === 2, 9000); await p.getByText('checkout is down').waitFor(); await p.waitForTimeout(4500); assert.equal(loads, 2)
  },
  async 'the log of a job opens in its place'() {
    const p = await open(`${BASE}/#/demo/jobs`, { width: 1366, height: 800 }); await p.locator('.dots button:not(:disabled)').first().click(); await p.locator('.joblog .command code').waitFor()
    const box = (s) => p.locator(s).first().boundingBox(); assert.ok((await box('.joblog .command')).height < 80, 'the command is one line'); assert.ok((await box('.jobs .job')).height < 70, 'a job is one line')
  },
  async 'a pod has a page of its own'() {
    const p = await open(`${BASE}/#/${ID}/all/pods`); await p.locator('td a', { hasText: 'storefront-' }).first().click()
    for (const t of ['Ready check', 'May use', 'Machine']) await p.getByText(t, { exact: true }).first().waitFor()
    await p.getByRole('tab', { name: 'Events' }).click(); await p.locator('.events li, .note').first().waitFor()
    await p.getByRole('tab', { name: 'Logs' }).click(); await p.locator('.out').waitFor(); await p.getByRole('tab', { name: 'Shell' }).click(); await p.locator('.xterm-screen').waitFor()
    await p.getByRole('tab', { name: 'YAML' }).click(); await p.locator('.cm-number').first().waitFor(); assert.ok(new Set(await p.locator('.cm-line span').evaluateAll((l) => l.map((e) => getComputedStyle(e).color))).size >= 4, 'the YAML is in colours')
    await p.getByRole('link', { name: 'Open app storefront' }).click(); await p.locator('.detail h2', { hasText: 'storefront' }).waitFor()
  },
  async 'new objects are checked, made, changed key by key and deleted'() {
    const p = await open(`${BASE}/#/${ID}/new`), name = 'made-' + Date.now(), has = (k) => { try { return kubectl('get', k, name, '-o', 'name') } catch { return '' } }
    const write = (t) => p.locator('.cm-content').fill(t)
    await p.locator('.cm-content').waitFor(); await write('apiVersion: v1\nkind: Nonsense\nmetadata: {name: x}'); await p.getByRole('button', { name: 'Check' }).click(); await p.getByText('does not know the kind Nonsense').waitFor()
    await write(`apiVersion: v1\nkind: ConfigMap\nmetadata: {name: ${name}, namespace: shop}\ndata: {COLOUR: red}\n---\napiVersion: v1\nkind: Secret\nmetadata: {name: ${name}, namespace: shop}\nstringData: {KEY: first-value}`)
    await p.getByRole('button', { name: 'Check' }).click(); await p.getByText('New', { exact: true }).nth(1).waitFor(); assert.equal(has('cm'), '', 'a check changes nothing')
    await p.getByRole('button', { name: 'Apply to' }).click(); await p.getByText('Done.').waitFor(); assert.ok(has('cm') && has('secret'))
    await p.goto(`${BASE}/#/${ID}/all/secrets/shop/${name}`); await p.getByRole('button', { name: 'Edit' }).click(); await p.getByLabel('New value').fill('second-value'); assert.ok(!(await p.locator('.keyform .command').innerText()).includes('second')); await p.getByRole('button', { name: 'Save to the cluster' }).click()
    await until('the new value', () => Buffer.from(kubectl('get', 'secret', name, '-o', 'jsonpath={.data.KEY}'), 'base64').toString() === 'second-value')
    for (const k of ['secrets', 'configmaps']) { await p.goto(`${BASE}/#/${ID}/all/${k}/shop/${name}`); await p.getByRole('button', { name: 'Delete' }).click(); await p.locator('.hold').hover(); await p.mouse.down(); await p.waitForTimeout(1100); await p.mouse.up(); await until('it is gone', () => !has(k)) }
  },
  async 'what prepares a pod, a failing check and broken YAML are told apart'() {
    const name = 'check-' + Date.now(), f = { input: JSON.stringify({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name }, spec: { selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec: { initContainers: [{ name: 'first', image: 'busybox', command: ['sh', '-c', 'echo prepared'] }], containers: [{ name: 'web', image: 'nginx:alpine', readinessProbe: { httpGet: { path: '/nope', port: 80 }, periodSeconds: 2 }, resources: { limits: { memory: '64Mi' } } }] } } } }) }
    try {
      execFileSync('kubectl', ['--context', 'docker-desktop', '-n', 'shop', 'apply', '-f', '-'], f)
      const p = await open(app('Deployment', name)); await p.getByText('64Mi memory, the same as its limit').waitFor({ timeout: 15000 }); const line = async () => (await (await fetch(`${BASE}/api/c/${ID}/map`)).json()).lines.find((l) => l.name === name)
      await until('its state', async () => (await line())?.pods[0]?.phase === 'Running', 20000); let l = await line(); assert.ok(['starting', 'down'].includes(l.state)); assert.notEqual(l.pods[0].reason, 'Completed'); assert.deepEqual(l.pods[0].init, ['first'])
      await p.getByRole('tab', { name: 'Logs' }).click(); await p.getByLabel('Container').selectOption('first'); await p.locator('.out', { hasText: 'prepared' }).waitFor()
      await p.getByRole('tab', { name: 'Shell' }).click(); await p.getByRole('button', { name: 'Add a helper' }).click(); await p.locator('.shell select option', { hasText: 'yard-debug' }).waitFor({ state: 'attached', timeout: 25000 }); await p.locator('.xterm-screen').waitFor(); await p.waitForTimeout(1200); await p.keyboard.type('wget -qO- localhost | grep -c Welcome\n'); await until('an answer', async () => /\n\s*[12]\s*\n/.test(await p.locator('.xterm-rows').innerText()), 8000)
      await p.getByRole('tab', { name: 'YAML' }).click(); await p.locator('.cm-content').click(); await p.keyboard.press('Control+Home'); await p.keyboard.type('broken: [ '); await p.getByRole('button', { name: 'Review the change' }).click(); await p.locator('.yaml .why').waitFor(); assert.equal(await p.locator('.diff').count(), 0)
    } finally { kubectl('delete', 'deploy', name, '--wait=false') }
  },
  async 'addresses nobody serves say so, and New keeps the namespace'() {
    const p = await open(`${BASE}/#/${ID}`); await p.getByText('no ingress controller').first().waitFor(); await p.getByLabel('Namespace').selectOption('shop'); await p.getByRole('link', { name: 'New', exact: true }).click(); assert.equal(await p.getByLabel('Namespace').inputValue(), 'shop')
  },
  async 'wide windows are used: one line for a machine, two halves for a pod'() {
    const p = await open(`${BASE}/#/${ID}/machines`); await p.locator('.nodes tbody tr').first().waitFor(); assert.ok((await p.locator('.nodes tbody tr').first().boundingBox()).height < 90)
    const pod = kubectl('get', 'pods', '-l', 'app=checkout', '-o', 'jsonpath={.items[0].metadata.name}'); await p.goto(`${BASE}/#/${ID}/all/pods/shop/${pod}`); await p.locator('.lastlog .out', { hasText: 'cannot reach payments' }).waitFor()
    const [a, b] = await p.locator('.half').evaluateAll((l) => l.map((x) => x.getBoundingClientRect())); assert.ok(b.left > a.right && b.top === a.top)
    await p.goto(`${BASE}/#/demo/all/pods`); await p.locator('td.named a').first().click(); await p.getByRole('tab', { name: 'Shell' }).click(); const h = await p.locator('.note h3').boundingBox(), t = await p.locator('.note p').boundingBox(); assert.ok(t.y - h.y < 60)
  },
  async 'the chosen namespace goes along to the other pages'() {
    const p = await open(`${BASE}/#/demo`); await p.getByLabel('Namespace').selectOption('payments'); await p.goto(`${BASE}/#/demo/jobs`); await p.locator('.job .jobname').first().waitFor(); assert.deepEqual([...new Set(await p.locator('.jobname small').allInnerTexts())], ['payments']); await p.goto(`${BASE}/#/demo/all/pods`); await p.locator('td.named').first().waitFor(); assert.equal(await p.getByLabel('Namespace').inputValue(), 'payments')
  },
  async 'a machine takes no new apps and then takes them again'() {
    const p = await open(`${BASE}/#/${ID}/all/nodes`), closed = () => kubectl('get', 'nodes', '-o', 'jsonpath={.items[0].spec.unschedulable}') === 'true'
    await p.locator('td a').first().click(); await p.getByRole('button', { name: 'No new apps' }).click(); await p.locator('.ask .main').click(); await until('closed', closed)
    await p.getByRole('button', { name: 'Take apps again' }).click(); await p.locator('.ask .main').click(); await until('open', () => !closed())
  },
  async 'a list sorts by its columns and keeps to one namespace'() {
    const p = await open(`${BASE}/#/demo/all/pods`), col = () => p.locator('td[data-label=Restarts]').allInnerTexts().then((l) => l.map(Number)); await p.locator('td').first().waitFor()
    const sort = p.locator('th button', { hasText: 'Restarts' }); await sort.click(); let l = await col(); assert.deepEqual(l, [...l].sort((a, b) => a - b)); await sort.click(); l = await col(); assert.ok(l[0] > 9); assert.deepEqual(l, [...l].sort((a, b) => b - a))
    await p.getByLabel('Namespace').selectOption('payments'); assert.deepEqual([...new Set(await p.locator('td[data-label=Namespace]').allInnerTexts())], ['payments'])
  },
  async 'the panel opens once and does not flash'() {
    const p = await open(`${BASE}/#/demo`, { width: 1600, height: 900 }); await p.locator('.line').nth(5).waitFor()
    await p.evaluate(() => { window.seen = []; addEventListener('animationstart', (e) => { if (e.target.classList?.contains('detail')) window.seen.push(e.animationName) }, true) })
    for (const n of [5, 8]) { await p.evaluate((n) => document.querySelectorAll('.line .stop')[n * 4 + 1].click(), n); await p.waitForTimeout(900); const o = await p.locator('.detail').evaluate((e) => getComputedStyle(e).opacity); assert.equal(o, '1') }
    assert.ok((await p.evaluate(() => window.seen)).length === 0, 'its entrance must not play again after the journey')
  },
  async 'servers of Dispatch can be picked and keep their picture'() {
    const p = await open('about:blank'), dot = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>'); let sent
    await p.route('**/api/servers', (r) => r.fulfill({ json: { servers: [{ id: 's1', name: 'Moon', host: '203.0.113.7', icon: dot }] } }))
    await p.route('**/api/clusters', async (r) => { if (r.request().method() === 'POST') { sent = r.request().postDataJSON(); return r.fulfill({ json: { ok: true, id: 'moon' } }) } const j = await (await r.fetch()).json(); if (sent) j.clusters.push({ id: 'moon', name: sent.name || 'Moon', group: sent.group, icon: dot, provider: 'k3s', phase: 'error', error: 'SSH: permission denied (publickey,password).', via: 'ssh', host: '203.0.113.7', context: '', version: '', unlocked: false, forwards: [] }); await r.fulfill({ json: j }) })
    await p.goto(`${BASE}/#/add`); await p.getByRole('button', { name: /Moon/ }).click(); assert.equal(sent, undefined); await p.getByLabel('Project').fill('Shop'); await p.getByRole('button', { name: 'Look for its cluster' }).click()
    await p.locator('.name .face').waitFor(); assert.deepEqual(sent, { server: 's1', name: '', group: 'Shop' }); await p.getByLabel('SSH password').waitFor(); await p.locator('.name').click(); await p.locator('.menu .face').waitFor(); await p.getByRole('button', { name: 'Rename Moon' }).waitFor()
  },
  async 'events come newest first'() {
    const t = await (await fetch(`${BASE}/api/c/${ID}/table?version=v1&plural=events`)).json(); const s = (x) => [...x.matchAll(/(\d+)([smhd])/g)].reduce((a, [, n, u]) => a + n * { s: 1, m: 60, h: 3600, d: 86400 }[u], 0)
    const l = t.rows.map((r) => s(r.cells[0])); assert.ok(l.length > 5); assert.deepEqual(l, [...l].sort((a, b) => a - b))
  },
  async 'one app after the other opens cleanly'() { const p = await open(`${BASE}/#/${ID}`, { width: 1900, height: 900 }); for (const n of ['redis', 'postgres']) { await p.locator('.line .who', { hasText: n }).click(); await p.locator('.detail h2', { hasText: n }).waitFor() } },
  async 'the resources are counted and found'() {
    const p = await open(`${BASE}/#/${ID}/all`); const n = kubectl('get', 'deploy', '-A', '-o', 'name').split('\n').length
    await p.locator('.board a', { hasText: 'Deployment' }).locator('b', { hasText: String(n) }).waitFor()
    await p.getByLabel('Find anything').fill('storefront'); await p.locator('.found a', { hasText: 'Deployment in shop' }).waitFor()
  },
  async 'the example fits every window'() {
    for (const width of [360, 768, 1081, 1280, 2200]) { const p = await open(`${BASE}/#/demo`, { width, height: 800 }); for (const h of ['map', 'jobs', 'machines', 'all', 'all/pods', 'new', 'all/nodes/-/ip-10-0-1-21', 'all/statefulsets.apps/data/postgres/yaml']) { await p.goto(`${BASE}/#/demo/${h}`); await p.waitForTimeout(350); const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(o <= 0, `${h} is ${o}px too wide at ${width}`) } }
  },
  async 'every page fits a phone'() {
    for (const width of [360, 390, 768]) { const p = await open(`${BASE}/#/${ID}`, { width, height: 800 }); for (const h of ['map', 'jobs', 'machines', 'all', 'all/pods', 'map/' + encodeURIComponent('shop/Deployment/storefront')]) { await p.goto(`${BASE}/#/${ID}/${h}`); await p.waitForTimeout(700); const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(o <= 0, `${h} is ${o}px too wide at ${width}`) } }
  },
}
let bad = 0
await lock(true)
const only = process.env.ONLY
await Promise.all(Object.entries(tests).filter(([n]) => !only || n.includes(only)).map(async ([name, f]) => { const t = Date.now(); try { await f(); console.log('ok  ', name, `${((Date.now() - t) / 1000).toFixed(1)}s`) } catch (e) { bad++; console.log('FAIL', name, '\n    ', String(e.message).slice(0, 600)) } }))
await lock(false)
const refused = await fetch(`${BASE}/api/c/${ID}/act`, { method: 'POST', headers: { 'X-Yard': '1', 'Content-Type': 'application/json' }, body: '{"verb":"restart","kind":"Deployment","ns":"shop","name":"redis"}' })
if (refused.status === 400 && /locked/.test(await refused.text())) console.log('ok   a locked cluster refuses changes'); else { bad++; console.log('FAIL a locked cluster refuses changes') }
if (errors.length) { bad++; console.log('FAIL errors in the page\n    ', [...new Set(errors)].join('\n     ')) }
await browser.close()
process.exit(bad ? 1 : 0)
