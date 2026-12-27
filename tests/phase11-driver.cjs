const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog, BrowserWindow } = require('electron')
const { DatabaseSync } = require('node:sqlite')
const [origin, step, root] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
assert.match(path.basename(root), /^identity-smoke-[\w-]+$/)
assert.ok(['privacy', 'second-profile', 'cancel-switch', 'original-profile'].includes(step))
app.setPath('userData', root)
app.setPath('sessionData', root)
app.on('session-created', partition => {
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (request, done) =>
    done({ cancel: new URL(request.url).origin !== origin }))
})
app.relaunch = () => {}
dialog.showMessageBoxSync = () => 1
dialog.showErrorBox = title => { console.error(title); app.exit(1) }
async function until(label, check) {
  for (let i = 0; i < 220; i++) {
    if (await check()) return
    await delay(25)
  }
  throw Error('Timed out: ' + label)
}
async function check() {
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [,win] = await created
  const chrome = win.webContents
  await once(chrome, 'did-finish-load')
  const evaluate = script => chrome.executeJavaScript(script)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const page = () => win.contentView.children.find(v => v.webContents)?.webContents
  const state = await command('get')
  const [a,b] = state.workspaces
  const action = (name, arg = {}, workspaceId = a.id) => command(name, { workspaceId, ...arg })
  const url = origin + '/privacy-page'
  const navigate = async () => {
    assert.ok(await command('navigate', url))
    await until('site', () => page().getURL() === url && !page().isLoading())
  }
  const ad = () => page().executeJavaScript("fetch('/ads/banner.js').then(r => r.ok, () => false)")
  const done = () => fs.writeFileSync(path.join(root, step + '.passed'), 'ok', { flag: 'wx' })
  const ownerFile = path.join(root, 'first.id')
  if (step === 'second-profile') {
    assert.notEqual(a.id, fs.readFileSync(ownerFile, 'utf8'))
    assert.notEqual(app.getPath('userData'), root)
    assert.ok(fs.existsSync(path.join(app.getPath('userData'), 'workspaces.sqlite')))
    assert.equal(state.searchEngine, 'google')
    await navigate()
    assert.equal(await page().executeJavaScript('localStorage.owner'), undefined)
    await command('manage', true)
    done()
    assert.ok(await action('profileSwitch', { id: 'default' }))
    return
  }
  assert.equal(app.getPath('userData'), root)
  if (step === 'cancel-switch') {
    await command('manage', true)
    const school = (await action('privacy')).profiles.find(p => p.name === 'School')
    let prevented = false
    app.once('before-quit', event => {
      event.preventDefault()
      prevented = true
    })
    assert.ok(await action('profileSwitch', {id:school.id}))
    await until('cancelled switch', () => prevented)
    await until('privacy controls after cancellation', async () => (await action('privacy')).current === 'default')
    done()
    app.quit()
    return
  }
  if (step === 'original-profile') {
    assert.equal(a.id, fs.readFileSync(ownerFile, 'utf8'))
    assert.equal(state.searchEngine, 'bing')
    await until('original profile', () => page().getURL().startsWith(origin) && !page().isLoading())
    assert.equal(await page().executeJavaScript('localStorage.owner'), 'A')
    assert.equal(await page().executeJavaScript('document.cookie.includes("privateOnly")'), false)
    assert.ok(!JSON.stringify(state).includes('private-only'))
    assert.ok(await command('manage', true))
    const restoredShield = await action('privacy')
    assert.equal(restoredShield.mode, 'strict')
    assert.equal(restoredShield.excepted, true)
    assert.ok(await command('manage', false))
    done()
    app.quit()
    return
  }
  fs.writeFileSync(ownerFile, a.id)
  assert.ok(await command('searchEngine', 'bing'))
  await navigate()
  await page().executeJavaScript("localStorage.owner='A'")
  assert.equal(await ad(), false)
  const pageForShield = page()
  await evaluate("document.querySelector('#shield-btn').click()")
  await until('settings', () => evaluate("document.querySelector('#settings-dialog').open && !document.querySelector('#panel-privacy').hidden"))
  await until('privacy controls', () => evaluate("!document.querySelector('#privacy-controls').disabled"))
  assert.ok(await evaluate("document.querySelector('#site-report').textContent.includes('blocked')"))
  const status = await action('privacy')
  assert.equal(status.site, origin)
  assert.ok(status.count > 0)
  assert.equal(status.mode, 'standard')
  assert.equal(status.updates, false)
  assert.equal(await action('shieldMode', { mode:'invalid' }), false)
  assert.equal(await action('shieldMode', { mode:'strict' }, b.id), false)
  await evaluate("document.querySelector('#shield-mode').value='strict';document.querySelector('#shield-mode').dispatchEvent(new Event('change'))")
  await until('Shield strict mode', async () => (await action('privacy')).mode === 'strict')
  assert.equal(await pageForShield.executeJavaScript("window.open('/ads/banner.js') === null", true), true)
  assert.equal(await action('allowSite', { site: origin, allow: true }, b.id), false)
  assert.ok(await action('allowSite', { site: origin, allow: true }))
  await evaluate("document.querySelector('#settings-cancel').click()")
  await until('settings closed', () => !!page())
  assert.equal(await ad(), true)
  await command('workspace', b.id)
  await navigate()
  assert.equal(await ad(), false)
  await command('manage', true)
  assert.equal((await action('blocking', { enabled:false }, b.id)).enabled, false)
  await command('manage', false)
  assert.equal(await ad(), true)
  await command('workspace', a.id)
  const normal = page()
  win.show()
  const keyboardWindow = once(app, 'browser-window-created')
  normal.focus()
  for (const type of ['keyDown','keyUp']) normal.sendInputEvent({type, keyCode:'N', modifiers:['control','shift']})
  const [, keyboardPrivate] = await keyboardWindow
  await until('private keyboard shortcut', () => keyboardPrivate.webContents.getURL().includes('private.html'))
  keyboardPrivate.destroy()
  const popupReady = once(normal, 'did-create-window')
  await normal.executeJavaScript("void window.open('/child', '_blank', 'popup,width=480,height=420')")
  const [popup] = await popupReady
  popup.webContents.setAudioMuted(true)
  const send = target => {
    target.focus()
    for (const type of ['keyDown','keyUp']) target.sendInputEvent({ type, keyCode: 'F12' })
  }
  send(popup.webContents)
  await until('hidden and muted', () => !win.isVisible() && !popup.isVisible() && normal.isAudioMuted() && popup.webContents.isAudioMuted())
  const cover = BrowserWindow.getAllWindows().find(w => w !== win && w !== popup)
  await until('privacy curtain', () => cover.webContents.getURL().includes('paused.html') && !cover.webContents.isLoading())
  await popup.webContents.loadURL(origin + '/hidden-redirect')
  assert.equal(popup.webContents.getURL(), origin + '/after-redirect')
  assert.equal(popup.isVisible(), false)
  cover.focus()
  send(cover.webContents)
  await until('restored', () => win.isVisible() && popup.isVisible() && !normal.isAudioMuted())
  assert.ok(popup.webContents.isAudioMuted())
  popup.destroy()
  assert.equal(page(), normal)
  await command('manage', true)
  const createdPrivate = once(app, 'browser-window-created')
  assert.ok(await action('privateWindow'))
  const [,privateWin] = await createdPrivate
  const privateShell = privateWin.webContents
  await until('private toolbar', () => privateShell.getURL().includes('private.html') && !privateShell.isLoading())
  const inspectPrivate = script => privateShell.executeJavaScript(script)
  assert.ok(await inspectPrivate("!window.browser && !!document.querySelector('#tab-list') && !!document.querySelector('#landscape')"))
  privateWin.setContentSize(640, 420)
  await until('compact private layout', () => inspectPrivate(`innerWidth <= 660 &&
    document.querySelector('.private-mode').getBoundingClientRect().right < innerWidth &&
    document.querySelector('#links').getBoundingClientRect().bottom <= document.querySelector('#home footer').getBoundingClientRect().top &&
    document.querySelector('#address').clientWidth >= 120`))
  const isolated = privateWin.contentView.children.find(v => v.webContents).webContents
  const partition = isolated.session
  assert.equal(partition.isPersistent(), false)
  assert.notEqual(partition, normal.session)
  assert.equal(await privateShell.executeJavaScript("privateBrowsing.command('navigate', 'file:///refuse')"), false)
  assert.ok(await privateShell.executeJavaScript("privateBrowsing.command('navigate', " + JSON.stringify(origin + '/private-only') + ")"))
  await until('private page', () => isolated.getURL() === origin + '/private-only' && !isolated.isLoading())
  assert.equal(await isolated.executeJavaScript('localStorage.owner'), undefined)
  await isolated.executeJavaScript("document.cookie='privateOnly=1';localStorage.owner='private'")
  const child = once(isolated,'did-create-window')
  isolated.focus()
  for (const type of ['keyDown', 'keyUp']) isolated.sendInputEvent({ type, keyCode: 'T', modifiers: ['control'] })
  await until('second private tab', () => inspectPrivate("document.querySelectorAll('.tab').length === 2 && !document.querySelector('#home').hidden"))
  assert.ok(await inspectPrivate("privateBrowsing.command('navigate', " + JSON.stringify(origin + '/second-private') + ")"))
  await inspectPrivate("document.querySelector('#pin-tab').click()")
  await until('private pin', () => inspectPrivate("!!document.querySelector('.tab.pinned.active')"))
  await inspectPrivate("document.querySelector('#pin-tab').click()")
  await until('private unpin', () => inspectPrivate("!document.querySelector('.tab.pinned')"))
  const second = privateWin.contentView.children.find(v => v.webContents && v.webContents !== isolated)
  await until('private tab shared session', () => second.webContents.getURL() === origin + '/second-private' && !second.webContents.isLoading())
  const secondPage = second.webContents
  assert.equal(secondPage.session, partition)
  assert.equal(await second.webContents.executeJavaScript('localStorage.owner'), 'private')
  assert.equal(second.getBounds().x, 68)
  assert.equal(second.getBounds().y, 98)
  await inspectPrivate("document.querySelector('.tab:not(.active) .choose').click()")
  await until('first private address', () => inspectPrivate("document.getElementById('address').value.endsWith('/private-only')"))
  await inspectPrivate("document.querySelector('.tab:not(.active) .close').click()")
  await until('private tab disposed', () => secondPage.isDestroyed())
  await inspectPrivate(`(() => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', '${origin}/private-drop')
    document.querySelector('.tab.active .choose').dispatchEvent(
      new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
  })()`)
  await until('private drop opens a tab', () => inspectPrivate("document.querySelectorAll('.tab').length === 2 && current.url.endsWith('/private-drop')"))
  const dropped = privateWin.contentView.children.find(v => v.webContents && v.webContents !== isolated).webContents
  assert.equal(dropped.session, partition)
  assert.equal(isolated.getURL(), origin + '/private-only')
  await inspectPrivate("document.querySelector('.tab.active .close').click()")
  await until('private drop tab disposed', () => dropped.isDestroyed())
  await isolated.executeJavaScript("void window.open('/link-private')", true)
  await until('new private link tab', () => inspectPrivate("document.querySelectorAll('.tab').length === 2 && document.getElementById('address').value.endsWith('/link-private')"))
  const linked = privateWin.contentView.children.find(v => v.webContents && v.webContents !== isolated).webContents
  assert.equal(linked.session, partition)
  assert.equal(await linked.executeJavaScript('localStorage.owner'), 'private')
  await inspectPrivate("document.querySelector('.tab.active .close').click()")
  await until('private link tab disposed', () => linked.isDestroyed())
  await isolated.executeJavaScript("void window.open('/private-child', '_blank', 'popup,width=480,height=420')")
  const [privatePopup] = await child
  assert.equal(privatePopup.webContents.session, partition)
  assert.equal(await isolated.executeJavaScript('typeof window.browser'), 'undefined')
  const added = await action('profileAdd', {name:'School'})
  const school = added.profiles.at(-1).id
  const target = path.join(root, 'fixture.bin')
  dialog.showSaveDialogSync = () => target
  const transfer = once(partition, 'will-download')
  isolated.downloadURL(origin + '/private-download')
  const [, item] = await transfer
  assert.equal(item.getSavePath(), target)
  assert.equal(await action('profileSwitch', {id: school}), false, 'profile change must wait for private downloads')
  const finished = once(item, 'done')
  item.cancel()
  await finished
  privateWin.destroy()
  await until('private session discarded', async () => privatePopup.isDestroyed() && isolated.isDestroyed()
    && !(await partition.cookies.get({ name:'privateOnly' })).length)
  const db = new DatabaseSync(path.join(root,'workspaces.sqlite'), { readOnly:true })
  const visits = id => db.prepare('SELECT COUNT(*) AS n FROM history WHERE workspace_id = ?').get(id).n
  assert.equal(visits(a.id), 1)
  assert.equal(visits(b.id), 1)
  const params = { categories:['history'], range:'hour' }
  const preview = await action('cleanPreview', params)
  assert.equal(preview.counts.history, 1)
  assert.equal(visits(a.id), 1)
  await command('manage', false)
  await command('manage', true)
  assert.equal(await action('cleanApply', {token:preview.token}), false)
  const confirm = await action('cleanPreview', params)
  assert.equal(await action('cleanApply', {token:confirm.token}), true)
  assert.equal(visits(a.id), 0)
  assert.equal(visits(b.id), 1)
  db.close()
  done()
  assert.ok(await action('profileSwitch', {id:school}))
}
check().catch(error => { console.error(error); app.exit(1) })
