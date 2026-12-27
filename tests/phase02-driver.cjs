const { strict: assert } = require('node:assert')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog, session, WebContentsView } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['archive', 'delete', 'verify'].includes(step))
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

  const partition = id => session.fromPartition('persist:workspace-' + id)
  const page = () => view().webContents
  const fixture = path.join(profile, 'workspace-ids.json')
  const marker = async (wc, value) => {
    if (value) await wc.executeJavaScript(`
      localStorage.setItem('workspace', '${value}')
      document.cookie = 'workspace=${value}; Max-Age=3600; Path=/'
    `)
    return wc.executeJavaScript("[localStorage.getItem('workspace'), document.cookie, typeof require, typeof window.browser]")
  }
  async function expectMarker(wc, value) {
    assert.deepEqual(await marker(wc), [value, value ? 'workspace=' + value : '', 'undefined', 'undefined'])
  }
  async function popup(parent) {
    const created = once(parent, 'did-create-window')
    await parent.executeJavaScript("void window.open('/child', '_blank', 'popup,width=480,height=420')", true)
    const [child] = await created
    const wc = child.webContents
    await until('popup ready', () => wc.getURL() === origin + '/child' && !wc.isLoading())
    assert.equal(wc.session, parent.session)
    return wc
  }
  async function checkPartition(ses, expected) {
    const probe = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    await probe.webContents.loadURL(origin + '/probe')
    await expectMarker(probe.webContents, expected)
    probe.webContents.close()
  }
  const initial = await command('get')
  const first = initial.workspaces[0]
  const second = initial.workspaces[1]
  assert.equal(initial.workspaces.length, 2)
  assert.equal(initial.active, first.id)

  if (step === 'archive') {
    assert.notEqual(partition(first.id), partition(second.id))
    const control = new WebContentsView({ webPreferences: { session: session.defaultSession, sandbox: true } })
    await control.webContents.loadURL(origin + '/control')
    await marker(control.webContents, 'control')
    control.webContents.close()
    await navigate('/source')
    await marker(page(), 'one')
    await command('workspace', second.id)
    await navigate('/target')
    await expectMarker(page(), null)
    await marker(page(), 'two')
    await command('workspace', first.id)
    await navigate('/moved?private=fixture#fragment')
    const original = page()
    const move = { id: first.active, workspaceId: second.id }
    assert.equal(await command('moveToWorkspace', move), true)
    await loaded('/moved')
    assert.ok(original.isDestroyed())
    assert.equal(page().session, partition(second.id))
    assert.equal(page().getTitle(), 'Fresh request')
    assert.equal(await page().executeJavaScript('window.opener === null'), true)
    assert.equal(page().navigationHistory.canGoBack(), false)
    await expectMarker(page(), 'two')
    const moved = await tab()
    assert.notEqual(moved.id, first.active)
    assert.equal(await command('moveToWorkspace', move), false)
    assert.equal(await command('workspace', first.id), true)
    assert.equal((await tab()).url, 'about:blank')
    await navigate('/survives')
    await expectMarker(page(), 'one')
    const survivingPage = page()
    await command('workspace', second.id)
    const toArchive = page()
    await click('manage-workspaces')
    await until('manager detached the page', async () => !view() && await evaluate('document.querySelector("#workspace-manager").open'))
    key(chrome, 'T', ['control'])
    assert.equal((await workspace()).tabs.length, 2)
    await evaluate(`
      document.getElementById('edit-name').value = 'Studio'
      document.getElementById('edit-label').value = 'Team'
      document.querySelector('#colors [value="teal"]').click()
      document.getElementById('workspace-details').requestSubmit()
    `)
    await until('saved changes', () => evaluate('document.querySelector("#manager-message").textContent === "Changes saved."'))
    assert.equal((await workspace()).name, 'Studio')
    await click('archive-workspace')
    await until('archive completed', () => evaluate('document.querySelector("#manager-message").textContent === "Workspace archived."'))
    assert.equal((await workspace()).id, first.id)
    assert.equal(await command('workspace', second.id), false)
    assert.equal(await command('moveToWorkspace', { id: (await tab()).id, workspaceId: second.id }), false)
    assert.ok(toArchive.isDestroyed())
    assert.equal(await command('archiveWorkspace', first.id), false)
    assert.equal(await command('deleteWorkspace', first.id), false)
    await click('manager-close')
    await until('survivor attached', () => view()?.webContents === survivingPage)
    await expectMarker(page(), 'one')
    fs.writeFileSync(fixture, JSON.stringify({ first: first.id, second: second.id, moved: moved.id }))
  } else {
    const ids = JSON.parse(fs.readFileSync(fixture, 'utf8'))
    assert.equal(first.id, ids.first)
    await until('first restored', () => view().getVisible() && !page().isLoading())
    await expectMarker(page(), 'one')
    if (step === 'delete') {
      assert.equal(second.id, ids.second)
      assert.equal(second.archived, true)
      assert.equal(second.name, 'Studio')
      assert.equal(second.color, 'teal')
      assert.equal(second.label, 'Team')
      assert.equal(second.active, ids.moved)
      assert.equal(await command('workspace', second.id), false)
      assert.equal(await command('restoreWorkspace', second.id), true)
      await command('workspace', second.id)
      await until('archived page restored', () => view().getVisible() && !page().isLoading())
      const target = page()
      await expectMarker(target, 'two')
      const child = await popup(target)
      const nested = await popup(child)
      await expectMarker(nested, 'two')
      await command('select', second.tabs[0].id)
      await until('other tab ready', () => view().getVisible() && !page().isLoading())
      const attached = page()
      await expectMarker(attached, 'two')
      let answer = 0
      let confirmations = 0
      dialog.showMessageBox = async (owner, options) => {
        assert.equal(owner, win)
        assert.equal(options.defaultId, 0)
        assert.equal(options.cancelId, 0)
        assert.match(options.message, /Studio/)
        confirmations++
        return { response: answer }
      }
      assert.equal(await command('deleteWorkspace', second.id), false)
      assert.equal(confirmations, 1)
      await expectMarker(page(), 'two')
      assert.equal(nested.isDestroyed(), false)
      answer = 1
      // A competing writer must block the deletion marker before any site data is cleared.
      await click('manage-workspaces')
      await until('manager opened for deletion', () => evaluate('document.querySelector("#workspace-manager").open'))
      const writer = new DatabaseSync(path.join(profile, 'workspaces.sqlite'))
      try {
        writer.exec('BEGIN IMMEDIATE')
        await click('delete-workspace')
        await until('failed deletion message', () => evaluate('document.querySelector("#manager-message").textContent.includes("Deletion failed")'))
        writer.exec('ROLLBACK')
      } finally {
        writer.close()
      }
      assert.equal((await workspace()).id, second.id)
      assert.equal((await workspace()).deleting, false)
      assert.equal(nested.isDestroyed(), false)
      await expectMarker(target, 'two')
      await click('manager-close')
      await until('original page reattached', () => view()?.webContents === attached)
      assert.equal(await command('deleteWorkspace', second.id), true)
      assert.equal(confirmations, 3)
      for (const wc of [target, child, nested, attached]) assert.ok(wc.isDestroyed())
      assert.equal((await command('get')).workspaces.length, 1)
      assert.equal(await command('restoreWorkspace', second.id), false)
      await expectMarker(page(), 'one')
    } else {
      assert.notEqual(second.id, ids.second)
      assert.equal(second.name, 'Studio')
      assert.equal((await tab()).id, first.active)
    }
    await checkPartition(partition(ids.second), null)
    await checkPartition(session.defaultSession, 'control')
    const db = new DatabaseSync(path.join(profile, 'workspaces.sqlite'), { readOnly: true })
    try {
      assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(ids.second), undefined)
      assert.equal(db.prepare('SELECT 1 FROM tabs WHERE workspace_id=?').get(ids.second), undefined)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      db.close()
    }
    if (step === 'delete') {
      assert.equal(await command('create', 'Studio'), true)
      assert.notEqual((await workspace()).id, ids.second)
      await navigate('/new')
      await expectMarker(page(), null)
      await command('workspace', first.id)
    }
  }
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
