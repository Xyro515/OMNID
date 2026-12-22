const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['resources', 'restore-resources'].includes(step))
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
  const permissionHandlers = new WeakMap()
  app.on('session-created', partition => {
    const install = partition.setPermissionRequestHandler.bind(partition)
    partition.setPermissionRequestHandler = handler => {
      permissionHandlers.set(partition, handler)
      install(handler)
    }
    partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      done({ cancel: new URL(details.url).origin !== origin })
    })
  })
  const errors = []
  dialog.showErrorBox = title => errors.push(title)
  const warnings = []
  let consent = async () => 0
  dialog.showMessageBox = async (_parent, options) => {
    warnings.push(options)
    return { response: await consent() }
  }
  dialog.showSaveDialogSync = () => path.join(profile, 'download.bin')
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  const chrome = win.webContents
  await once(chrome, 'did-finish-load')
  const evaluate = code => chrome.executeJavaScript(code)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const page = () => win.contentView.children.find(v => v.webContents)?.webContents
  const idle = url => page()?.getURL() === url && !page().isLoading()
  const go = async url => {
    assert.equal(await command('navigate', url), true)
    await until('page ' + url, () => idle(url))
  }
  const [a, b] = (await command('get')).workspaces
  const state = () => command('get')
  const resources = () => command('resources', { workspaceId: a.id })
  const suspend = () => command('suspendTab', { workspaceId: a.id, tabId: a.active })
  const history = () => command('library', { workspaceId: a.id, section: 'history', offset: 0 })
  const downloads = () => command('library', { workspaceId: a.id, section: 'downloads', offset: 0 })
  const selected = () => evaluate('document.activeElement.id')
  const shortcut = (contents, modifiers) => {
    contents.focus()
    for (const type of ['keyDown', 'keyUp']) contents.sendInputEvent({ type, keyCode: 'Escape', modifiers })
  }
  const monitor = () => until('monitor data', async () => !page() && await evaluate(
    'document.querySelector("#resource-monitor").open && !!document.querySelector("#resource-tabs tr")'))
  const closed = () => until('monitor close', async () => page() &&
    !await evaluate('document.querySelector("#resource-monitor").open'))
  const originalUrl = origin + '/guide'
  if (step === 'resources') {
    await go(originalUrl)
    const first = page()
    const partition = first.session
    assert.equal(first.backgroundThrottling, true)
    assert.equal(await first.executeJavaScript('typeof window.browser'), 'undefined')
    await first.executeJavaScript(`localStorage.owner = "first"
      document.cookie = "owner=first; Path=/; Max-Age=3600"`)
    assert.equal(await command('workspace', b.id), true)
    await go(origin + '/other')
    const sibling = page()
    assert.notEqual(sibling.session, partition)
    await sibling.executeJavaScript('localStorage.owner = "second"')
    assert.equal(await resources(), false)
    assert.equal(await suspend(), false)
    assert.equal(await command('workspace', a.id), true)
    assert.equal(await suspend(), false)
    assert.equal(await command('tab'), true)
    await go(origin + '/active')
    const active = page()
    await until('background visibility', () => first.executeJavaScript('document.hidden'))
    const activeId = (await state()).workspaces[0].active
    assert.equal(await command('suspendTab', { workspaceId: a.id, tabId: b.active }), false)
    assert.equal(await command('suspendTab', { workspaceId: a.id, tabId: a.active, force: true }), false)
    assert.equal(warnings.length, 0)
    const row = async () => (await resources()).tabs.find(t => t.id === a.active)
    const sample = await resources()
    assert.equal(sample.cpu, null)
    assert.ok(sample.processes > 0 && sample.memory > 0)
    assert.equal(sample.tabs.length, 2)
    assert.equal(sample.tabs[0].status, 'inactive')
    assert.equal(sample.tabs[0].reason, null)
    assert.ok(!JSON.stringify(sample).includes(origin) && !JSON.stringify(sample).includes(b.id))
    assert.equal(await suspend(), false)
    assert.equal(warnings[0].defaultId, 0)
    assert.match(JSON.stringify(warnings[0]), /unsaved/i)
    assert.equal(first.isDestroyed(), false)

    // Switching the target to the foreground while a prompt is outstanding invalidates consent.
    consent = async () => {
      assert.equal(await command('select', a.active), true)
      return 1
    }
    assert.equal(await suspend(), false)
    assert.equal(page(), first)
    await command('select', activeId)
    consent = async () => 1
    const popupReady = once(first, 'did-create-window')
    await first.executeJavaScript('void window.open("about:blank")', true)
    const [popup] = await popupReady
    assert.ok((await row()).reason)
    assert.equal(await suspend(), false)
    popup.destroy()
    await until('popup released', async () => !(await row()).reason)

    await active.executeJavaScript(`{
      const link = document.createElement("a")
      link.href = "/transfer"
      link.download = "local.txt"
      link.click()
    }`, true)
    await until('active download', async () => (await downloads()).rows.some(d => d.status === 'progressing'))
    assert.ok((await row()).reason)
    assert.equal(await suspend(), false)
    const transfer = (await downloads()).rows.find(d => d.status === 'progressing')
    assert.equal(await command('cancelDownload', { workspaceId: a.id, id: transfer.id }), true)
    await until('download cancelled', async () => !(await row()).reason)

    await command('select', a.active)
    await first.executeJavaScript(`{
      const canvas = document.createElement('canvas')
      const video = document.createElement('video')
      video.muted = true
      document.body.append(video)
      video.srcObject = canvas.captureStream(10)
      canvas.getContext('2d').fillRect(0, 0, 40, 40)
      video.play()
    }`, true)
    await command('select', activeId)
    await until('muted media protection', async () => (await row()).reason)
    assert.equal(await suspend(), false)
    await first.executeJavaScript(`{
      const player = document.querySelector('video')
      player.pause()
      player.srcObject.getTracks().forEach(track => track.stop())
    }`)
    await until('media paused', async () => !(await row()).reason)
    // Invoke the registered handler without ever requesting a physical camera or mic.
    await command('select', a.active)
    const request = () => new Promise(resolve => permissionHandlers.get(partition)(first, 'media', resolve,
      { isMainFrame: true, requestingUrl: originalUrl, mediaTypes: ['audio'] }))
    assert.equal(await request(), false)
    assert.equal(await command('setPermission', { workspaceId: a.id, tabId: a.active, origin,
      permission: 'microphone', decision: 'allow' }), true)
    assert.equal(await request(), true)
    await first.executeJavaScript('history.replaceState({}, "", "/another")')
    await until('same-document update', () => idle(origin + '/another'))
    await command('select', activeId)
    assert.ok((await row()).reason, 'a microphone grant must protect even a silent tab')
    assert.equal(await suspend(), false)
    await command('select', a.active)
    await go(originalUrl)
    await command('select', activeId)
    assert.equal((await row()).reason, null)
    // Keep a page unload pending across dismissal and a second monitor session.
    const originalClose = first.close
    let waiting = false
    first.close = options => {
      assert.equal(options.waitForBeforeUnload, true)
      waiting = true
    }
    try {
      await click('#resources-btn')
      await monitor()
      await click('#resource-tabs [data-action=suspendTab]')
      await until('unload in progress', () => waiting)
      shortcut(chrome, [])
      await closed()
      assert.equal(page(), active)
      await click('#resources-btn')
      await monitor()
      first.emit('will-prevent-unload', {})
      await until('veto delivered', async () => !(await row()).reason)
      await click('#resource-refresh')
      await until('stale request released', () => evaluate(
        '!!document.querySelector("#resource-tabs [data-action=suspendTab]")'))
      assert.equal(await evaluate('document.getElementById("resource-status").textContent'), '')
      await click('#resource-close')
      await closed()
    } finally {
      first.close = originalClose
    }
    await first.executeJavaScript('void (window.onbeforeunload = () => "keep")', true)
    assert.equal(await suspend(), false, 'beforeunload veto')
    assert.equal(first.isDestroyed(), false)
    await first.executeJavaScript('window.onbeforeunload = null')
    const visits = (await history()).rows.length
    shortcut(active, ['shift'])
    await monitor()
    assert.equal(await selected(), 'resource-close')
    await until('CPU interval', async () => await evaluate('document.querySelector("#resource-cpu").textContent.endsWith("%")'))
    await click('#resource-tabs [data-action=suspendTab]')
    await until('release and suspended row', async () => first.isDestroyed() &&
      await evaluate('!!document.querySelector("#resource-tabs [data-state=suspended]")'))
    assert.equal((await row()).status, 'suspended')
    assert.equal(active.isDestroyed(), false)
    assert.equal(sibling.isDestroyed(), false)
    shortcut(chrome, [])
    await closed()
    assert.equal(page(), active)
    assert.equal(await selected(), 'resources-btn')
    await command('select', a.active)
    await until('resumed tab', () => idle(originalUrl))
    assert.equal(page().session, partition)
    assert.equal(await page().executeJavaScript('localStorage.owner + document.cookie'), 'firstowner=first')
    assert.equal((await history()).rows.length, visits)
    assert.equal(await sibling.executeJavaScript('localStorage.owner'), 'second')
    await command('select', activeId)
    assert.equal(await suspend(), true)
  } else {
    await until('restored active tab', () => idle(origin + '/active'))
    const data = await resources()
    assert.deepEqual(data.tabs.map(t => t.status), ['unloaded', 'active'])
    await click('#resources-btn')
    await monitor()
    await click('#resource-tabs [data-action=select]:not([hidden])')
    await closed()
    await until('lazy visit', () => idle(originalUrl))
    assert.equal(await page().executeJavaScript('localStorage.owner'), 'first')
    await command('workspace', b.id)
    await until('other workspace restored', () => idle(origin + '/other'))
    assert.equal(await page().executeJavaScript('localStorage.owner'), 'second')
  }
  assert.deepEqual(errors, [])
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
