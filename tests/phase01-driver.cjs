const { strict: assert } = require('node:assert')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['tabs', 'restore-tabs'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

async function until(description, condition) {
  for (let i = 0; i < 150; i++) {
    if (await condition()) return
    await delay(25)
  }
  throw new Error('Timed out waiting for ' + description)
}

async function check() {
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  const chrome = win.webContents
  await once(chrome, 'did-finish-load')
  const evaluate = code => chrome.executeJavaScript(code)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const workspace = async () => {
    const state = await command('get')
    return state.workspaces.find(w => w.id === state.active)
  }
  const tab = async () => {
    const w = await workspace()
    return w.tabs.find(t => t.id === w.active)
  }
  const view = () => win.contentView.children.find(v => v.webContents)
  const key = (wc, keyCode, modifiers) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()')
  const loaded = route => until('navigation to ' + route, async () =>
    (await tab()).url === origin + route && !view().webContents.isLoading() && view().getVisible())
  const navigate = async route => {
    assert.equal(await command('navigate', origin + route), true)
    await loaded(route)
  }
  const history = async (name, route) => {
    await click(name)
    await loaded(route)
  }

  if (step === 'tabs') {
    const first = await tab()
    assert.equal(first.url, 'about:blank')
    assert.equal(view().getVisible(), false)
    assert.equal(await command('searchEngine', 'duckduckgo'), true)
    assert.equal(await command('navigate', 'file:///offline-fixture'), false)
    await navigate('/alpha')
    const wc = view().webContents
    const sourceId = (await tab()).id
    for (const url of ['javascript:void(0)', 'file:///fixture', 'about:blank', 'https://user@example.test']) {
      assert.equal(await command('dropLink', { tabId: sourceId, url }), false)
    }
    const point = await evaluate(`(() => {
      const r = document.getElementById('new-tab').getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })()`)
    const data = { dragOperationsMask: 1, items: [
      { mimeType: 'text/uri-list', data: '# link\r\n' + origin + '/dropped' },
      { mimeType: 'text/plain', data: 'link label' },
    ] }
    chrome.debugger.attach()
    try {
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await chrome.debugger.sendCommand('Input.dispatchDragEvent', { type, ...point, data })
      }
    } finally {
      chrome.debugger.detach()
    }
    await until('dropped link opens a tab', async () => (await workspace()).tabs.length === 2)
    await loaded('/dropped')
    assert.equal(view().webContents.session, wc.session)
    assert.equal(wc.getURL(), origin + '/alpha')
    assert.equal(await command('close', (await tab()).id), true)
    assert.equal(view().webContents, wc)
    await wc.executeJavaScript(`(() => {
      const link = document.createElement('a')
      link.href = '/linked'
      link.target = '_blank'
      document.body.append(link)
      link.click()
    })()`, true)
    await until('linked tab', async () => (await workspace()).tabs.length === 2)
    await loaded('/linked')
    await until('linked address', () => evaluate('document.getElementById("address").value.endsWith("/linked")'))
    assert.ok(await view().webContents.executeJavaScript('window.opener === null && !window.browser'))
    assert.equal(view().webContents.session, wc.session)
    assert.equal(wc.getURL(), origin + '/alpha')
    assert.equal(await command('close', (await tab()).id), true)
    assert.equal(view().webContents, wc)
    await navigate('/bravo')
    await until('back button enabled', () => evaluate('!document.getElementById("back").disabled'))
    await history('back', '/alpha')
    await history('forward', '/bravo')
    await command('navigate', origin + '/slow')
    await until('delayed page loading', async () => (await tab()).loading)
    await click('reload')
    await until('navigation stopped', async () => !(await tab()).loading && !wc.isLoading())
    assert.equal(wc.getURL(), origin + '/bravo')
    win.setContentSize(880, 580)
    await until('window resize', () => {
      const { x, y, width, height } = view().getBounds()
      const [w, h] = win.getContentSize()
      return x === 68 && y === 98 && width === w - x && height === h - y
    })
    key(wc, 'L', ['control'])
    await until('Ctrl+L', () => evaluate('document.activeElement.id === "address"'))
    key(chrome, 'T', ['control'])
    await until('Ctrl+T', async () => (await workspace()).tabs.length === 2)
    await navigate('/charlie')
    const second = await tab()
    key(view().webContents, 'W', ['control'])
    await until('Ctrl+W', async () => (await workspace()).tabs.length === 1)
    assert.equal((await tab()).id, first.id)
    assert.equal(await command('duplicate', second.id), false)
    await command('duplicate', first.id)
    await loaded('/bravo')
    const copy = await tab()
    assert.notEqual(copy.id, first.id)
    assert.equal(view().webContents.session, wc.session)
    assert.equal(view().webContents.navigationHistory.canGoBack(), false)
    await navigate('/copy')
    await command('pin', copy.id)
    await click('new-tab')
    await until('new tab selected', async () => (await tab()).id !== copy.id)
    const third = await tab()
    assert.equal(await command('move', { id: third.id, toIndex: 0 }), false)
    assert.equal(await command('move', { id: third.id, toIndex: 1 }), true)
    assert.equal((await tab()).id, third.id)
    const other = (await command('get')).workspaces[1]
    await command('workspace', other.id)
    for (const name of ['duplicate', 'pin', 'close']) assert.equal(await command(name, copy.id), false)
    assert.equal(await command('move', { id: copy.id, toIndex: 0 }), false)
    await command('close', other.active)
    assert.equal((await workspace()).tabs.length, 1)
    assert.equal((await tab()).url, 'about:blank')
    await command('workspace', (await command('get')).workspaces[0].id)
    await until('initial blank ready', () => !view().webContents.isLoading())
    // Close immediately after a successful retry so no later tab operation can mask a missed save.
    await command('navigate', origin + '/fail')
    await until('load error', async () => (await tab()).error)
    assert.equal(view().getVisible(), false)
    await command('navigate', origin + '/slow')
    await until('second pending navigation', async () => (await tab()).loading)
    await command('stop')
    await until('second request stopped', () => !view().webContents.isLoading())
    assert.equal((await tab()).error, 'navigation')
    assert.equal(await evaluate('document.getElementById("failure").hidden'), false)
    await fetch(origin + '/enable-retry')
    await click('retry')
    await loaded('/fail')
    fs.writeFileSync(path.join(profile, 'expected.json'), JSON.stringify([copy.id, third.id, first.id]))
  }

  const expected = JSON.parse(fs.readFileSync(path.join(profile, 'expected.json'), 'utf8'))
  const current = await workspace()
  assert.deepEqual(current.tabs.map(t => t.id), expected)
  assert.deepEqual(current.tabs.map(t => !!t.pinned), [true, false, false])
  assert.equal(current.active, expected[1])
  assert.equal((await command('get')).searchEngine, 'duckduckgo')
  if (step === 'restore-tabs') {
    const restoredURL = (await tab()).url
    assert.ok([origin + '/fail', origin + '/'].includes(restoredURL), 'successful retry was not saved')
    await until('restored page', () => view().getVisible() && !view().webContents.isLoading())
    key(view().webContents, 'Tab', ['control'])
    await until('Ctrl+Tab', async () => (await tab()).id === expected[2])
    await command('pin', expected[0])
    assert.ok((await workspace()).tabs.every(t => !t.pinned))
  }
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
