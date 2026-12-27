const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, safeStorage, session } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['seed', 'restart'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

function pathStorageWorks() {
  if (process.platform !== 'win32') return false
  try {
    return safeStorage.isEncryptionAvailable() &&
      safeStorage.decryptString(safeStorage.encryptString('fixture')) === 'fixture'
  } catch {
    return false
  }
}

async function check() {
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  await once(win.webContents, 'did-finish-load')
  const command = (...args) => win.webContents.executeJavaScript(
    'window.browser.command(...' + JSON.stringify(args) + ')'
  )
  const page = () => win.contentView.children.find(view => view.webContents).webContents
  const state = await command('get')
  assert.equal(state.workspaces.length, 2)
  const [first, second] = state.workspaces
  assert.notEqual(first.id, second.id)
  const protectedPaths = pathStorageWorks()

  async function ready(wc, url) {
    // loadURL can resolve before Electron clears the loading state.
    if (wc.isLoading()) {
      await once(wc, 'did-stop-loading')
    }
    assert.equal(wc.getURL(), url)
    assert.equal(await wc.executeJavaScript('document.title'), 'Phase 00 fixture')
  }

  async function navigate(route, cmd = 'navigate') {
    const wc = page()
    const loaded = once(wc, 'did-finish-load')
    await command(...(cmd === 'navigate' ? [cmd, origin + route] : [cmd]))
    await loaded
    await ready(wc, origin + route)
  }

  async function verify(wc, workspace, marker) {
    assert.equal(wc.session, session.fromPartition('persist:workspace-' + workspace.id))
    assert.equal(new URL(wc.getURL()).origin, origin)
    assert.deepEqual(await wc.executeJavaScript(`[
      typeof require, typeof process, typeof window.browser,
      localStorage.getItem('phase00'), document.cookie
    ]`), ['undefined', 'undefined', 'undefined', marker, marker ? 'phase00=' + marker : ''])
  }

  async function seed(workspace, marker) {
    await navigate('/' + marker)
    await verify(page(), workspace, null)
    await page().executeJavaScript(`
      localStorage.setItem('phase00', '${marker}')
      document.cookie = 'phase00=${marker}; Max-Age=3600; Path=/; SameSite=Lax'
    `)
    await verify(page(), workspace, marker)
    for (const target of ['/popup', 'about:blank']) {
      const opened = once(page(), 'did-create-window')
      await page().executeJavaScript("void window.open('" + target + "', '_blank', 'popup,width=480,height=420')", true)
      const [popup] = await opened
      if (target === 'about:blank') {
        assert.equal(popup.webContents.session, page().session)
        await popup.loadURL(origin + '/popup')
      }
      await ready(popup.webContents, origin + '/popup')
      await verify(popup.webContents, workspace, marker)
      popup.close()
    }
  }

  if (step === 'seed') {
    assert.equal(state.active, first.id)
    await seed(first, 'one')
    assert.equal(await page().executeJavaScript('Notification.requestPermission()'), 'denied')
    assert.equal(await command('close', second.tabs[0].id), false)
    await command('tab')
    await navigate('/shared')
    await verify(page(), first, 'one')
    await navigate('/next')
    await navigate('/shared', 'back')
    await navigate('/next', 'forward')
    await navigate('/next', 'reload')
    await command('workspace', second.id)
    await seed(second, 'two')
  } else {
    const seededPaths = fs.readFileSync(path.join(profile, 'seed.passed'), 'utf8') === 'paths'
    const restored = route => origin + (seededPaths && protectedPaths ? route : '/')
    console.log('Expected restore mode:', seededPaths && protectedPaths ? 'protected paths' : 'origins')
    assert.equal(state.active, second.id)
    assert.equal(first.tabs.length, 2)
    assert.equal(first.active, first.tabs[1].id)
    await ready(page(), restored('/two'))
    await verify(page(), second, 'two')
    await command('workspace', first.id)
    await ready(page(), restored('/next'))
    await verify(page(), first, 'one')
    await page().executeJavaScript(`
      localStorage.removeItem('phase00')
      document.cookie = 'phase00=; Max-Age=0; Path=/'
    `)
    await command('select', first.tabs[0].id)
    await ready(page(), restored('/one'))
    await verify(page(), first, null)
    await command('workspace', second.id)
    await verify(page(), second, 'two')
  }
  fs.writeFileSync(path.join(profile, step + '.passed'), protectedPaths ? 'paths' : 'origins', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
