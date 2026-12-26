const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['customize', 'restore-appearance'].includes(step))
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
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const page = () => win.contentView.children.find(v => v.webContents)?.webContents
  const idle = url => page()?.getURL() === url && !page().isLoading()
  const go = async url => {
    assert.equal(await command('navigate', url), true)
    await until('page ' + url, () => idle(url))
  }
  const [a, b] = (await command('get')).workspaces
  const state = () => command('get')
  const expectOpen = () => until('settings to cover the page', async () => !page() &&
    await evaluate('document.getElementById("settings-dialog").open'))
  const expectClosed = () => until('settings to release the page', async () => page() &&
    await evaluate('!document.getElementById("settings-dialog").open'))
  const sendKey = (contents, keyCode, modifiers = []) => {
    contents.focus()
    for (const type of ['keyDown', 'keyUp']) contents.sendInputEvent({ type, keyCode, modifiers })
  }
  const defaults = {
    theme: 'graphite', accent: 'rose', wallpaper: 'twilight', clock: '24h',
    quickLinks: true, reduceMotion: false, density: 'comfortable'
  }
  const chosen = {
    theme: 'midnight', accent: 'teal', wallpaper: 'aurora', clock: '12h',
    quickLinks: false, reduceMotion: true, density: 'compact'
  }
  const profileCheck = path.join(profile, 'owners.json')
  const history = workspaceId => command('library', { workspaceId, section: 'history', offset: 0 })
  const checkNewTab = async () => {
    assert.equal(await evaluate(`document.documentElement.dataset.theme === 'midnight'
      && document.documentElement.dataset.accent === 'teal'
      && document.documentElement.dataset.density === 'compact'
      && document.documentElement.hasAttribute('data-reduce-motion')
      && document.getElementById('links').hidden
      && document.getElementById('landscape').dataset.scene === 'aurora'
      && /[AP]M/.test(document.getElementById('clock').textContent)
      && document.getElementById('query').offsetWidth > 0`), true)
  }
  await until('initial shell', () => evaluate('!!document.documentElement.dataset.theme'))
  if (step === 'customize') {
    const base = (await state()).personalization
    assert.equal(base?.tiles, null, 'workspace defaults')
    const save = (workspaceId, value) => command('personalize', { workspaceId, value, appearance:defaults })
    assert.equal(await save(a.id, base), false, 'requires Settings')
    assert.deepEqual((await state()).appearance, defaults)
    assert.equal(await command('setAppearance', { ...chosen, wallpaper: 'https://invalid.test/' }), false)
    assert.equal(await command('setAppearance', { ...chosen, workspaceId: b.id }), false)
    await go(origin + '/')
    const original = page()
    assert.equal(await original.executeJavaScript('typeof window.browser'), 'undefined')
    sendKey(original, ',', ['control'])
    await expectOpen()
    sendKey(chrome, 'T', ['control'])
    assert.equal((await state()).workspaces[0].tabs.length, 1)
    assert.equal(await save(b.id, base), false)
    assert.equal(await save(a.id, { ...base, script:'forbidden' }), false)
    assert.equal(await save(a.id, { ...base, shader:'url(http://invalid)' }), false)
    await click('[data-pack=plum]')
    await click('[data-panel=newtab]')
    await click('[data-option=live]')
    assert.ok(await evaluate('document.documentElement.hasAttribute("data-live")'))
    assert.deepEqual((await state()).appearance, defaults)
    sendKey(chrome, 'Escape')
    await expectClosed()
    assert.equal(page().id, original.id)
    assert.equal(await evaluate('document.activeElement.id'), 'settings-btn')
    assert.equal(await evaluate('document.documentElement.dataset.theme'), 'graphite')
    await click('#settings-btn')
    await expectOpen()
    await click('[name=theme][value=midnight]')
    await click('[name=accent][value=teal]')
    await click('[name=reduceMotion]')
    await evaluate(`document.querySelector('[name=density]').value = 'compact'
      document.querySelector('[name=density]').dispatchEvent(new Event('change', { bubbles: true }))`)
    await click('[data-panel=newtab]')
    await click('[name=wallpaper][value=aurora]')
    await click('[name=quickLinks]')
    await evaluate(`document.querySelector('[name=clock]').value = '12h'
      document.querySelector('[name=clock]').dispatchEvent(new Event('change', { bubbles: true }))`)
    await click('[data-option=live]')
    await click('[data-option=gaming]')
    await click('[data-option=dark]')
    await click('#add-tile')
    await evaluate(`document.querySelectorAll('#tile-rows > div:last-child input').forEach((el,i)=>{
      el.value=['Fixture', 'https://example.org/', 'Study'][i]
      el.dispatchEvent(new Event('input'))
    })`)
    await click('#tile-rows > div:last-child button')
    const database = new DatabaseSync(path.join(profile, 'workspaces.sqlite'))
    try {
      database.exec('BEGIN IMMEDIATE')
      await click('#settings-save')
      await until('failed save notice', () => evaluate('!!document.getElementById("settings-message").textContent'))
      assert.deepEqual((await state()).appearance, defaults)
      assert.deepEqual((await state()).personalization, base)
      assert.equal(database.prepare('SELECT theme FROM themes').get().theme, 'graphite')
      await expectOpen()
    } finally {
      database.close()
    }
    await click('#settings-save')
    await expectClosed()
    assert.deepEqual((await state()).appearance, chosen)
    assert.equal(page().id, original.id)
    assert.equal((await state()).personalization.tiles[4].folder, 'Study')
    await until('dark page', () => original.executeJavaScript("getComputedStyle(document.documentElement).colorScheme === 'dark'"))
    assert.equal(await command('workspace', b.id), true)
    await checkNewTab()
    assert.deepEqual((await state()).personalization, base)
    assert.notEqual(page().session, original.session)
    assert.equal((await history(b.id)).rows.length, 0)
    fs.writeFileSync(profileCheck, JSON.stringify([a.id, b.id]), { flag: 'wx' })
  } else {
    assert.deepEqual([a.id, b.id], JSON.parse(fs.readFileSync(profileCheck, 'utf8')))
    assert.deepEqual((await state()).appearance, chosen)
    assert.equal((await state()).active, b.id)
    await checkNewTab()
    await click('#customize')
    await expectOpen()
    assert.equal(await evaluate('document.activeElement.dataset.panel'), 'newtab')
    await click('[name=wallpaper][value=solid]')
    await click('#settings-cancel')
    await expectClosed()
    await checkNewTab()
    assert.equal(await evaluate('document.activeElement.id'), 'customize')
    await click('#settings-btn')
    await expectOpen()
    await click('[data-panel=privacy]')
    await click('[data-library=history]')
    await until('library for Work', () => evaluate(`document.getElementById('library-dialog').open
      && document.getElementById('library-workspace').textContent === 'Work'
      && !document.getElementById('library-dialog').hasAttribute('aria-busy')`))
    await click('#library-close')
    await until('library closed', () => !!page())
    assert.equal(await command('workspace', a.id), true)
    await until('restored site', () => idle(origin + '/'))
    assert.equal((await state()).personalization.tiles[4].name, 'Fixture')
    await click('#settings-btn')
    await expectOpen()
    await click('#original-colors')
    await click('#settings-save')
    await expectClosed()
    await until('original colors', () => page().executeJavaScript("getComputedStyle(document.documentElement).colorScheme !== 'dark'"))
    assert.equal((await history(a.id)).rows.length, 1)
    await click('#settings-btn')
    await expectOpen()
    await click('#settings-reset')
    await click('#settings-save')
    await expectClosed()
    assert.deepEqual((await state()).appearance, defaults)
  }
  assert.deepEqual(errors, [])
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
