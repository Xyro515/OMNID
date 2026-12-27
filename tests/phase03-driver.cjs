const { strict: assert } = require('node:assert')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app, session } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['setup', 'resume'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

// Exercise the production destinations without sending any traffic to the providers.
const providers = new Map([['https://accounts.google.com/', '/google'], ['https://chatgpt.com/', '/chatgpt']])
const requests = []
let releaseFirstRequest
app.on('session-created', partition => {
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    const url = details.url
    if (url.startsWith(origin + '/')) return done({})
    if (providers.has(url) && details.resourceType === 'mainFrame') {
      requests.push({ partition, url })
      const redirect = () => done({ redirectURL: origin + providers.get(url) })
      if (requests.length === 1) releaseFirstRequest = redirect
      else redirect()
      return
    }
    done({ cancel: true })
  })
})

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
  const view = () => win.contentView.children.find(v => v.webContents)
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()')
  const partition = w => session.fromPartition('persist:workspace-' + w.id)
  const page = () => view().webContents
  const stateFile = path.join(profile, 'workspaces.sqlite')
  const fixtureFile = path.join(profile, 'expected.json')
  const [personal, work] = (await command('get')).workspaces
  const idle = () => view()?.getVisible() && !page().isLoading()
  async function setup(from) {
    await click(from)
    await until('setup panel', async () => !view() && await evaluate(
      'document.querySelector("#workspace-manager").open && document.activeElement.id === "open-google"'))
  }
  async function provider(owner, name) {
    const prior = await workspace()
    assert.equal(prior.id, owner.id)
    const expectedCount = requests.length + 1
    if (expectedCount === 1) {
      // Start from the focused Google button and reclaim the address bar before the response.
      win.focus()
      chrome.focus()
      chrome.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
      chrome.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
      await until('pending Google tab', () => releaseFirstRequest && view())
      chrome.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] })
      chrome.sendInputEvent({ type: 'keyUp', keyCode: 'L', modifiers: ['control'] })
      await until('Ctrl+L before response', () => evaluate('document.activeElement.id === "address"'))
      await chrome.insertText('draft')
      releaseFirstRequest()
    } else {
      await click('open-' + name)
    }
    await until(name + ' fixture', () => idle() && page().getURL() === origin + '/' + name)
    if (expectedCount === 1) {
      assert.ok(chrome.isFocused(), 'late provider response took keyboard focus')
      assert.equal(await evaluate('document.activeElement.id'), 'address')
      await chrome.insertText(' text')
      assert.equal(await evaluate('document.activeElement.value'), 'draft text')
    } else if (expectedCount === 2) {
      await until('normal launch focuses the new page', () => page().isFocused())
    }
    assert.equal(requests.length, expectedCount)
    const request = requests.at(-1)
    assert.equal(request.url, name === 'google' ? 'https://accounts.google.com/' : 'https://chatgpt.com/')
    assert.equal(request.partition, partition(owner))
    assert.equal(page().session, request.partition)
    assert.equal(page().navigationHistory.canGoBack(), false)
    const after = await workspace()
    assert.equal(after.id, owner.id)
    assert.deepEqual(after.tabs.slice(0, -1).map(t => t.id), prior.tabs.map(t => t.id))
    assert.equal(after.active, after.tabs.at(-1).id)
    assert.ok(!after.tabs.at(-1).pinned)
    assert.equal(await evaluate('document.querySelector("#workspace-manager").open'), false)
  }
  async function marker(wc, value) {
    assert.deepEqual(await wc.executeJavaScript(`[
      typeof require, typeof process, typeof window.browser,
      localStorage.getItem('phase03'), document.cookie
    ]`), ['undefined', 'undefined', 'undefined', value, value ? 'phase03=' + value : ''])
  }
  async function saveLabel(label) {
    await evaluate(`
      document.getElementById('edit-label').value = ${JSON.stringify(label)}
      document.getElementById('workspace-details').requestSubmit()
    `)
    const message = label ? 'Label saved' : 'Label cleared'
    await until(message, () => evaluate(`document.querySelector("#manager-message").textContent.includes("${message}")`))
    assert.equal((await workspace()).label, label || undefined)
  }
  async function enroll(owner, value) {
    await setup('account-entry')
    await provider(owner, 'google')
    await marker(page(), null)
    await page().executeJavaScript(`
      localStorage.setItem('phase03', '${value}')
      document.cookie = 'phase03=${value}; Max-Age=3600; Path=/'
    `)
    await setup('account-tools')
    await saveLabel('Local ' + value)
    await provider(owner, 'chatgpt')
    await marker(page(), value)
  }
  async function popup(opener, url) {
    const created = once(opener, 'did-create-window')
    await opener.executeJavaScript('void window.open(' + JSON.stringify(url) + ', "_blank", "popup,width=480,height=420")', true)
    const [child] = await created
    const wc = child.webContents
    await until('popup commit', () => !wc.isLoading() && !!wc.getURL())
    assert.equal(wc.session, opener.session)
    return child
  }
  function verifyTitle(child, owner, site) {
    const title = child.getTitle()
    for (const text of ['OMNID', owner.name, owner.id.slice(0, 8), site]) assert.ok(title.includes(text), title)
    assert.doesNotMatch(title, /Local one|fixture-only|private|Spoof|callback/)
  }
  if (step === 'setup') {
    assert.equal(requests.length, 0)
    for (const arg of [
      { workspaceId: work.id, provider: 'google' },
      { workspaceId: personal.id, provider: 'google', url: origin },
      { workspaceId: personal.id, provider: 'other' }
    ]) assert.equal(await command('openProvider', arg), false)
    assert.equal(requests.length, 0)
    await enroll(personal, 'one')
    const first = page()
    const child = await popup(first, '/child')
    await marker(child.webContents, 'one')
    verifyTitle(child, personal, origin)
    await command('workspace', work.id)
    await enroll(work, 'two')
    await child.webContents.executeJavaScript("document.title = 'Spoof'")
    await delay(100)
    verifyTitle(child, personal, origin)
    const nested = await popup(child.webContents, 'about:blank')
    assert.equal(nested.webContents.mainFrame.origin, origin)
    await nested.webContents.executeJavaScript("document.body.textContent = 'Content from opener'")
    verifyTitle(nested, personal, origin)
    await nested.webContents.loadURL(origin + '/provider-redirect')
    assert.equal(new URL(nested.webContents.getURL()).pathname, '/callback')
    verifyTitle(nested, personal, origin)
    await marker(nested.webContents, 'one')
    assert.equal(await nested.webContents.executeJavaScript('Notification.requestPermission()'), 'denied')
    assert.equal(await nested.webContents.executeJavaScript("window.open('file:///fixture') === null", true), true)
    assert.equal(await command('updateWorkspace', {
      id: personal.id, name: 'Home', color: personal.color, label: 'Local one'
    }), true)
    for (const popupWindow of [child, nested]) verifyTitle(popupWindow, { ...personal, name: 'Home' }, origin)
    assert.equal((await workspace()).id, work.id)
    assert.equal(await command('archiveWorkspace', personal.id), true)
    assert.ok(child.isDestroyed() && nested.isDestroyed() && first.isDestroyed())
    assert.equal(await command('restoreWorkspace', personal.id), true)
    assert.equal(await command('workspace', personal.id), true)
    await until('restored first session', idle)
    await marker(page(), 'one')
    assert.equal(await command('workspace', work.id), true)
    await marker(page(), 'two')
    assert.doesNotMatch(fs.readFileSync(stateFile, 'utf8'), /fixture-only|private|callback|Spoof|phase03=/)
    fs.writeFileSync(fixtureFile, JSON.stringify([personal.id, work.id]))
  } else {
    assert.deepEqual([personal.id, work.id], JSON.parse(fs.readFileSync(fixtureFile, 'utf8')))
    assert.equal(personal.label, 'Local one')
    assert.equal(work.label, 'Local two')
    assert.equal(personal.name, 'Home')
    assert.equal((await workspace()).id, work.id)
    await until('work restart', idle)
    await marker(page(), 'two')
    await command('workspace', personal.id)
    await until('personal restart', idle)
    await setup('account-tools')
    await saveLabel('')
    await click('manager-close')
    await until('return after clearing local label', idle)
    await marker(page(), 'one')
    await page().executeJavaScript(`
      localStorage.removeItem('phase03')
      document.cookie = 'phase03=; Max-Age=0; Path=/'
    `)
    await marker(page(), null)
    await command('workspace', work.id)
    assert.equal((await workspace()).label, 'Local two')
    await marker(page(), 'two')
    assert.equal(requests.length, 0)
  }
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
