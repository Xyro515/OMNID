const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog, session } = require('electron')
const { newTab, newWorkspace, snapshot } = require('../src/core.cjs')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['interrupt', 'recover', 'clean', 'unsupported'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

const legacy = path.join(profile, 'workspaces.json')
const filename = path.join(profile, 'workspaces.sqlite')
const expected = path.join(profile, 'fixture.json')
const requests = []
let writer
let retryURL
app.on('session-created', partition => {
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    if (!details.url.startsWith(origin + '/') && details.url !== retryURL) return done({ cancel: true })
    if (details.resourceType === 'mainFrame') requests.push(details.url)
    done({})
  })
})
function passed() {
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
}

async function until(description, condition) {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return
    await delay(25)
  }
  throw Error('Timed out waiting for ' + description)
}

async function checkFailedDuplicate(command, work) {
  let response
  let fail = true
  const site = http.createServer((req, res) => {
    if (fail) req.socket.destroy()
    else response = res
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  retryURL = 'http://127.0.0.1:' + site.address().port + '/'
  const db = new DatabaseSync(filename, { readOnly: true })
  const saved = id => db.prepare('SELECT origin FROM tabs WHERE id = ?').get(id).origin
  const current = async () => (await command('get')).workspaces[1]
  try {
    assert.equal(await command('navigate', retryURL), true)
    await until('navigation failure', async () => (await current()).tabs[1].error === 'navigation')
    fail = false
    assert.equal(await command('duplicate', work.active), true)
    const duplicate = (await current()).active
    await until('duplicate requested retry address', () => response)
    assert.equal(saved(work.active), origin + '/')
    assert.equal(saved(duplicate), origin + '/', 'duplicate persisted an uncommitted site')
    response.end('<title>Duplicate retry</title>')
    await until('same address committed in duplicate', () => saved(duplicate) === retryURL)
    assert.equal(saved(work.active), origin + '/')
  } finally {
    db.close()
    site.close()
    site.closeAllConnections()
  }
}

async function check() {
  if (step === 'interrupt') {
    const personal = newWorkspace('Personal')
    const work = newWorkspace('Work', 1)
    work.label = 'Test label'
    work.tabs[0].url = origin + '/'
    work.tabs.unshift({ ...newTab(), pinned: true, url: origin + '/' })
    personal.tabs[0].url = origin + '/'
    const saved = snapshot({ active: work.id, workspaces: [personal, work], searchEngine: 'bing' })
    fs.writeFileSync(legacy, JSON.stringify(saved), { flag: 'wx' })
  }
  const original = fs.readFileSync(legacy, 'utf8')
  const [personal, work] = JSON.parse(original).workspaces
  if (step === 'interrupt') {
    // Simulate existing Chromium data before OMNID sees or migrates the JSON profile.
    await app.whenReady()
    const existing = session.fromPartition('persist:workspace-' + work.id)
    await existing.cookies.set({
      url: origin + '/', name: 'fixture', value: 'work', expirationDate: Date.now() / 1000 + 3600,
    })
    await existing.cookies.flushStore()
    assert.equal(fs.existsSync(filename), false)
  }
  if (step === 'unsupported') {
    const db = new DatabaseSync(filename)
    db.exec('PRAGMA user_version = 999')
    db.close()
    const prior = fs.readFileSync(filename)
    app.on('browser-window-created', () => assert.fail('opened an unsupported database'))
    dialog.showErrorBox = (title, detail) => {
      assert.match(detail, /workspaces\.sqlite/)
      assert.doesNotMatch(title + detail, /Test label|127\.0\.0\.1/)
      assert.deepEqual(fs.readFileSync(filename), prior)
      assert.equal(fs.readFileSync(legacy, 'utf8'), original)
      assert.equal(requests.length, 0)
      passed()
    }
    require('../src/main.cjs')
    return
  }
  dialog.showErrorBox = title => { throw Error(title) }
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  const shell = win.webContents
  await once(shell, 'did-finish-load')
  const evaluate = code => shell.executeJavaScript(code)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const view = () => win.contentView.children.find(child => child.webContents)
  const page = () => view().webContents
  const ready = () => view()?.getVisible() && !page().isLoading() && page().getURL().startsWith(origin)
  const status = async () => {
    const state = await command('get')
    assert.equal(state.active, work.id)
    assert.deepEqual(state.workspaces.map(w => w.id), [personal.id, work.id])
    const selected = state.workspaces[1]
    assert.equal(selected.label, 'Test label')
    assert.equal(selected.active, work.active)
    assert.deepEqual(selected.tabs.map(t => [t.id, !!t.pinned]), work.tabs.map(t => [t.id, !!t.pinned]))
    return { selected, search: state.searchEngine }
  }
  const assertPartition = () => assert.equal(page().session, session.fromPartition('persist:workspace-' + work.id))
  assert.equal(fs.readFileSync(legacy, 'utf8'), original)
  if (step === 'interrupt') {
    await until('migration and first load', ready)
    assertPartition()
    assert.equal((await status()).search, 'bing')
    assert.deepEqual(requests, [origin + '/'])
    assert.equal(await command('updateWorkspace', { id: work.id, name: 'Saved work', color: 'blue', label: work.label }), true)
    assert.equal(await command('searchEngine', 'duckduckgo'), true)
    assert.equal(await page().executeJavaScript('document.cookie'), 'fixture=work')
    win.setSize(800, 520)
    await delay(500)
    fs.writeFileSync(expected, JSON.stringify(win.getNormalBounds()), { flag: 'wx' })
    assert.equal(fs.readFileSync(legacy, 'utf8'), original)
    writer = new DatabaseSync(filename)
    writer.exec('PRAGMA cache_size=1; BEGIN IMMEDIATE')
    writer.prepare('UPDATE workspaces SET name=? WHERE id=?').run('Uncommitted', work.id)
    writer.exec('DELETE FROM tabs')
    assert.equal(writer.prepare('SELECT COUNT(*) AS total FROM tabs').get().total, 0)
    assert.ok(fs.existsSync(filename + '-journal'))
    // Keep the transaction open. The parent kills this instance after the sentinel appears.
    passed()
    return
  }

  const { selected, search } = await status()
  assert.equal(selected.name, 'Saved work')
  assert.equal(search, 'duckduckgo')
  const bounds = JSON.parse(fs.readFileSync(expected, 'utf8'))
  const actual = win.getNormalBounds()
  for (const key of ['width', 'height']) assert.ok(Math.abs(actual[key] - bounds[key]) <= 2,
    JSON.stringify({ actual, bounds }))
  if (step === 'recover') {
    assert.equal(selected.tabs[1].error, 'interrupted')
    await until('interrupted session prompt', () => evaluate('document.getElementById("retry").textContent === "Restore tab"'))
    assert.equal(view().getVisible(), false)
    assert.equal(requests.length, 0)
    await evaluate('document.getElementById("retry").click()')
  }
  await until('restored selected page', ready)
  assert.equal(requests.length, 1)
  assertPartition()
  assert.equal(await page().executeJavaScript('document.cookie'), 'fixture=work')
  if (step === 'recover') {
    const old = page()
    old.forcefullyCrashRenderer()
    await until('tab crash recovery button', () => evaluate('document.getElementById("retry").textContent === "Reload tab"'))
    assert.ok(old.isDestroyed())
    assert.equal(requests.length, 1)
    assert.equal((await status()).selected.tabs[1].error, 'crashed')
    shell.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers: ['control'] })
    shell.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers: ['control'] })
    await until('explicit page retry', ready)
    assert.equal(requests.length, 2)
    assertPartition()
    assert.equal(await page().executeJavaScript('document.cookie'), 'fixture=work')
    const live = page()
    const reloaded = once(shell, 'did-finish-load')
    shell.forcefullyCrashRenderer()
    await reloaded
    await until('recovered shell', ready)
    assert.equal(page(), live)
    assert.equal((await status()).selected.tabs[1].error, null)
    assert.equal(await command('workspace', personal.id), true)
    await until('other workspace', ready)
    assert.equal(await page().executeJavaScript('document.cookie'), '')
    assert.equal(await command('workspace', work.id), true)
    await until('original workspace', ready)
    // Block only the close event's window write. The DB is available again at will-quit.
    writer = new DatabaseSync(filename)
    writer.exec('BEGIN IMMEDIATE')
    let warned = false
    dialog.showErrorBox = title => {
      assert.match(title, /save/)
      assert.equal(warned, false)
      warned = true
    }
    win.setSize(720, 465)
    fs.writeFileSync(expected, JSON.stringify(win.getNormalBounds()))
    win.once('close', () => {
      writer.exec('ROLLBACK')
      writer.close()
      assert.ok(warned, 'the final placement write was not exercised')
    })
  }
  if (step === 'clean') await checkFailedDuplicate(command, work)
  assert.equal(fs.readFileSync(legacy, 'utf8'), original)
  passed()
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
