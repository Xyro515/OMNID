const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog, webContents } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['measure', 'lazy-restore'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

async function until(description, condition) {
  for (let i = 0; i < 180; i++) {
    if (await condition()) return
    await delay(25)
  }
  throw new Error('Timed out waiting for ' + description)
}

async function check() {
  app.on('session-created', partition => {
    partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      done({ cancel: new URL(details.url).origin !== origin })
    })
  })
  const errors = []
  dialog.showErrorBox = title => errors.push(title)
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  const chrome = win.webContents
  await once(chrome, 'did-finish-load')
  const evaluate = code => chrome.executeJavaScript(code)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const page = () => win.contentView.children.find(v => v.webContents)?.webContents
  const idle = url => page()?.getURL() === url && !page().isLoading()
  const go = async url => {
    assert.equal(await command('navigate', url), true)
    await until('page ' + url, () => idle(url))
  }
  const state = () => command('get')
  const start = Number(process.argv.at(-4))
  const loaded = () => webContents.getAllWebContents().filter(c => c.getURL().startsWith(origin + '/')).length
  await until('rendered tab strip', () => evaluate('!!document.querySelector(".tab.active")'))
  const [a, b] = (await state()).workspaces
  const round = value => Number(value.toFixed(2))

  // Use one sampling interval for all OMNID processes. Working sets can share pages.
  async function sample(label) {
    await delay(1000)
    app.getAppMetrics()
    await delay(3000)
    const metrics = app.getAppMetrics()
    const sum = get => metrics.reduce((total, process) => total + get(process), 0)
    console.log(JSON.stringify({
      label, loaded: loaded(), processes: metrics.length,
      workingSetMiB: round(sum(m => m.memory.workingSetSize) / 1024),
      idleCpuPercent: round(sum(m => m.cpu.percentCPUUsage))
    }))
  }

  if (step === 'measure') {
    console.log(JSON.stringify({
      startupMs: Date.now() - start, cpu: os.cpus()[0].model.trim(), threads: os.cpus().length,
      ramGiB: round(os.totalmem() / 2 ** 30), os: os.release(), electron: process.versions.electron
    }))
    await go(origin + '/')
    const first = page()
    assert.equal(await command('workspace', b.id), true)
    await go(origin + '/')
    for (let count = 3; count <= 50; count++) {
      assert.equal(await command('tab'), true)
      await go(origin + '/')
      if ([5, 20, 50].includes(count)) {
        assert.equal(loaded(), count)
        await sample(count + ' tabs')
      }
    }
    const last = page()
    const times = []
    for (let i = 0; i < 20; i++) {
      const workspace = i % 2 ? b : a
      const t = performance.now()
      assert.equal(await command('workspace', workspace.id), true)
      await until('workspace selection', () => page() === (i % 2 ? last : first) &&
        evaluate('document.querySelector("#workspace-' + workspace.id + '").classList.contains("active")'))
      times.push(performance.now() - t)
    }
    times.sort((x, y) => x - y)
    console.log(JSON.stringify({ switchMedianMs: round((times[9] + times[10]) / 2), switchP95Ms: round(times[18]) }))
    // Approve only the known, disposable loopback documents created above.
    dialog.showMessageBox = async (_parent, options) => {
      assert.deepEqual(options.buttons, ['Cancel', 'Suspend'])
      return { response: 1 }
    }
    const work = (await state()).workspaces.find(w => w.id === b.id)
    for (const tab of work.tabs.slice(0, 45)) {
      assert.equal(tab.url, origin + '/')
      assert.equal(await command('suspendTab', { workspaceId: b.id, tabId: tab.id }), true)
    }
    assert.equal(loaded(), 5)
    await sample('50 tabs, 45 suspended')
  } else {
    await until('restored active tab', () => idle(origin + '/'))
    assert.equal(a.tabs.length + b.tabs.length, 50)
    assert.equal(loaded(), 1)
    console.log(JSON.stringify({ restoreMs: Date.now() - start }))
    await sample('50 restored')
    assert.equal(loaded(), 1)
  }
  assert.deepEqual(errors, [])
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
