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
    await p.locator('.ask .main').click()
    await until('a new revision', () => kubectl('get', 'deploy', 'redis', '-o', 'jsonpath={.metadata.annotations.deployment\\.kubernetes\\.io/revision}') !== now)
    await p.goto(`${BASE}/#/${ID}/all/configmaps/shop/web-settings`)
    const t = p.locator('textarea'); await t.waitFor(); const word = 'hello ' + Date.now()
    await t.fill((await t.inputValue()).replace(/GREETING: .*/, `GREETING: ${word}`)); await p.getByRole('button', { name: 'Review the change' }).click(); await p.locator('.diff ins', { hasText: word }).waitFor(); assert.equal(await p.locator('.diff del').count(), 1); await p.getByRole('button', { name: 'Save to the cluster' }).click(); await p.getByText('Saved').waitFor()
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
    await p.getByText('Every 5 minutes').waitFor(); await p.getByRole('button', { name: 'Run now' }).click(); await until('a new job', () => jobs() > n)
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
    const p = await open(`${BASE}/#/demo/jobs`, { width: 1366, height: 800 }); await p.locator('.runs > li > button').first().click(); await p.locator('.runs .command code').waitFor()
    const box = (s) => p.locator(s).first().boundingBox(); assert.ok((await box('.runs .command')).height < 80, 'the command is one line'); assert.ok((await box('.jobs .top b')).y < 200, 'the name stays at the top')
  },
  async 'a pod leads to the logs of its app'() {
    const p = await open(`${BASE}/#/${ID}/all/pods`); await p.locator('td a', { hasText: 'storefront-' }).first().click(); await p.locator('.toapp a', { hasText: 'Logs' }).click(); await p.locator('.detail .out').waitFor(); await p.locator('.detail h2', { hasText: 'storefront' }).waitFor()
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
    for (const width of [360, 768, 1081, 1280, 2200]) { const p = await open(`${BASE}/#/demo`, { width, height: 800 }); for (const h of ['map', 'jobs', 'machines', 'all', 'all/pods']) { await p.goto(`${BASE}/#/demo/${h}`); await p.waitForTimeout(350); const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(o <= 0, `${h} is ${o}px too wide at ${width}`) } }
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
