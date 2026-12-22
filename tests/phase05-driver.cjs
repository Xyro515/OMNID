const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['collect', 'reopen'].includes(step))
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
  const other = http.createServer((_req, res) => res.end('second site'))
  other.listen(0, '127.0.0.1')
  await once(other, 'listening')
  const second = 'http://127.0.0.1:' + other.address().port
  app.on('session-created', partition => {
    partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      done({ cancel: ![origin, second].includes(new URL(details.url).origin) })
    })
  })
  const file = path.join(profile, 'chosen.txt')
  const generated = path.join(profile, 'export.txt')
  const choices = [file, undefined, path.join(profile, 'partial.txt'), generated]
  const dialogs = []
  dialog.showSaveDialogSync = (_window, options) => {
    dialogs.push(options)
    return choices.shift()
  }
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
  const list = (section, w = a) => command('library', { workspaceId: w.id, section, offset: 0 })
  const request = () => page().executeJavaScript('Notification.requestPermission()', true)
  const shortcut = key => {
    chrome.focus()
    for (const type of ['keyDown', 'keyUp']) chrome.sendInputEvent({ type, keyCode: key, modifiers: ['control'] })
  }
  const ready = section => until(section + ' dialog', async () => !page() && await evaluate(
    'document.querySelector("#library-dialog[open]:not([aria-busy]) #library-heading")?.textContent === ' + JSON.stringify(section)))
  async function close() {
    await click('#library-close')
    await until('page reattached', () => !!page())
  }
  const saved = path.join(profile, 'library-fixture.json')
  if (step === 'collect') {
    assert.equal((await list('history')).rows.length, 0)
    await go(origin + '/guides?private=fixture#fragment')
    const history = await list('history')
    assert.equal(history.rows.length, 1)
    assert.equal(history.rows[0].url, origin + '/guides')
    await page().executeJavaScript('location.hash = "another-fragment"')
    await until('same page', () => idle(origin + '/guides?private=fixture#another-fragment'))
    assert.equal((await list('history')).rows.length, 1)
    assert.equal(await page().executeJavaScript('typeof window.browser'), 'undefined')
    assert.equal(await request(), 'denied')
    assert.equal(await command('setPermission', { workspaceId: a.id, tabId: a.active,
      origin: second, permission: 'notifications', decision: 'allow' }), false)
    await click('#site-permissions')
    await ready('Permissions')
    await click('#site-settings button[value=allow]')
    await until('permission persisted', async () => (await list('permissions')).rows.length === 1)
    await close()
    assert.equal(await request(), 'granted')
    assert.equal(await page().executeJavaScript('Notification.permission'), 'granted')
    await go(second + '/')
    assert.equal(await request(), 'denied')
    assert.equal(await page().executeJavaScript('Notification.permission'), 'denied')
    await go(origin + '/guides')
    assert.equal(await request(), 'granted')
    shortcut('D')
    await ready('Bookmarks')
    assert.equal(await evaluate('document.activeElement.id'), 'bookmark-folder')
    await evaluate('document.getElementById("bookmark-folder").value = "Research"')
    await click('#add-bookmark button')
    await until('bookmark persisted', async () => (await list('bookmarks')).rows.length === 1)
    await close()
    const [bookmark] = (await list('bookmarks')).rows
    assert.equal(bookmark.folder, 'Research')
    assert.equal(await command('saveBookmark', { workspaceId: a.id, tabId: a.active,
      url: origin + '/stale', folder: 'Other' }), false)
    assert.deepEqual((await command('library', { workspaceId: a.id, section: 'bookmarks',
      offset: 0, filter: 'Other' })).rows, [])
    const entry = { workspaceId: a.id, section: 'bookmarks', id: bookmark.id }
    const start = route => page().executeJavaScript(
      '(() => { const a = document.createElement("a"); a.href = ' +
        JSON.stringify(origin + route) + '; a.download = "local.txt"; a.click() })()', true)
    const has = async status => (await list('downloads')).rows.some(row => row.status === status)
    await start('/file')
    await until('completed attachment', () => has('completed'))
    assert.equal(fs.readFileSync(file, 'utf8'), 'fixture')
    assert.equal(dialogs[0].defaultPath, path.join(app.getPath('downloads'), 'local.txt'))
    await start('/cancel')
    await until('save dialog cancelled', () => has('cancelled'))
    await start('/transfer')
    await until('transfer started', () => has('progressing'))
    const transfer = (await list('downloads')).rows.find(row => row.status === 'progressing')
    await command('workspace', b.id)
    assert.equal(await list('history'), false)
    assert.equal(await command('openEntry', entry), false)
    assert.equal(await command('removeEntry', { ...entry, workspaceId: b.id }), false)
    assert.equal(await command('cancelDownload', { workspaceId: b.id, id: transfer.id }), false)
    for (const section of ['bookmarks', 'downloads', 'permissions', 'history']) {
      assert.deepEqual((await list(section, b)).rows, [])
    }
    await go(origin + '/work')
    assert.equal(await request(), 'denied')
    const lock = new DatabaseSync(path.join(profile, 'workspaces.sqlite'))
    try {
      lock.exec('BEGIN EXCLUSIVE')
      await click('#library-btn')
      await until('library read error', () => evaluate(
        '!!document.querySelector("#library-dialog[open]:not([aria-busy]) #library-status.issue")'))
      assert.equal(await evaluate('document.getElementById("library-workspace").textContent'), b.name)
      assert.equal(await evaluate('document.getElementById("library-dialog").textContent.includes("/guides")'), false,
        'the previous workspace URL remained in the library')
    } finally {
      if (lock.isTransaction) lock.exec('ROLLBACK')
      lock.close()
    }
    await click('[data-section=bookmarks]')
    await ready('Bookmarks')
    assert.equal(await evaluate('document.getElementById("bookmark-page").textContent'), origin + '/work')
    await close()
    await command('workspace', a.id)
    assert.equal(await command('cancelDownload', { workspaceId: a.id, id: transfer.id }), true)
    await until('transfer cancelled', async () => !await has('progressing'))
    await page().executeJavaScript(`
      (() => {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob(['generated in browser'], { type: 'text/plain' }))
        a.download = 'export.txt'
        a.click()
      })()
    `, true)
    await until('owned blob export', async () =>
      (await list('downloads')).rows.some(row => row.status === 'completed' && row.path === generated))
    assert.equal(fs.readFileSync(generated, 'utf8'), 'generated in browser')
    assert.ok(dialogs.at(-1).title.includes(origin))
    assert.equal(await command('openEntry', entry), true)
    await until('saved page', () => idle(origin + '/guides'))
    const visits = (await list('history')).rows.length
    fs.writeFileSync(saved, JSON.stringify({ entry, visits }))
  } else {
    await until('restored page', () => idle(origin + '/guides'))
    const { entry, visits } = JSON.parse(fs.readFileSync(saved, 'utf8'))
    assert.equal((await list('history')).rows.length, visits, 'restore logged an extra visit')
    assert.equal((await list('bookmarks')).rows[0].id, entry.id)
    assert.equal(await request(), 'granted')
    const [grant] = (await list('permissions')).rows
    assert.equal(await command('removeEntry', { workspaceId: a.id, section: 'permissions', id: grant.id }), true)
    assert.equal(await request(), 'denied')
    assert.equal(await page().executeJavaScript('Notification.permission'), 'denied')
    const downloads = (await list('downloads')).rows
    assert.deepEqual(downloads.map(row => row.status).sort(), ['cancelled', 'cancelled', 'completed', 'completed'])
    const completed = downloads.find(row => row.status === 'completed' && row.path === file)
    assert.equal(completed.path, file)
    shortcut('J')
    await ready('Downloads')
    assert.ok(await evaluate('document.getElementById("library-items").textContent.includes("chosen.txt")'))
    await close()
    assert.equal(await command('removeEntry', { workspaceId: a.id, section: 'downloads', id: completed.id }), true)
    assert.equal(fs.readFileSync(file, 'utf8'), 'fixture')
    assert.equal(await command('removeEntry', entry), true)
    assert.deepEqual((await list('bookmarks')).rows, [])
    shortcut('H')
    await ready('History')
    await click('#clear-history')
    await click('#erase-history')
    await until('clear history', async () => !(await list('history')).rows.length)
    await close()
    await command('workspace', b.id)
    await until('work page', () => idle(origin + '/work'))
    assert.equal((await list('history', b)).rows.length, 1)
    assert.equal(await request(), 'denied')
    assert.equal(await command('saveBookmark', { workspaceId: b.id, tabId: b.active,
      url: origin + '/work', folder: 'Keep' }), true)
    assert.equal(await command('archiveWorkspace', a.id), true)
    assert.equal(await list('downloads'), false)
    assert.equal(await command('restoreWorkspace', a.id), true)
    await command('workspace', a.id)
    await until('archive restored', () => idle(origin + '/guides'))
    assert.equal((await list('downloads')).rows.length, 3)
    assert.equal(await command('setPermission', { workspaceId: a.id, tabId: a.active, origin,
      permission: 'notifications', decision: 'allow' }), true)
    dialog.showMessageBox = async () => ({ response: 1 })
    assert.equal(await command('deleteWorkspace', a.id), true)
    const database = new DatabaseSync(path.join(profile, 'workspaces.sqlite'), { readOnly: true })
    try {
      for (const table of ['history', 'bookmarks', 'downloads', 'permissions']) {
        assert.equal(database.prepare('SELECT 1 FROM ' + table + ' WHERE workspace_id = ?').get(a.id), undefined)
      }
    } finally {
      database.close()
    }
    assert.equal(fs.readFileSync(generated, 'utf8'), 'generated in browser')
    assert.equal((await list('bookmarks', b)).rows[0].folder, 'Keep')
    assert.equal((await list('history', b)).rows.length, 1)
    assert.equal(await request(), 'denied')
  }
  assert.deepEqual(errors, [])
  other.close()
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  app.quit()
}

check().catch(error => {
  console.error(error)
  app.exit(1)
})
