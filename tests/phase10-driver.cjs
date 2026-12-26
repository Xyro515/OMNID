const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app } = require('electron')
const [iconOrigin, origin, step, profile] = process.argv.slice(-4)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(iconOrigin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.notEqual(iconOrigin, origin)
assert.ok(['organize', 'restore-groups'].includes(step))
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.on('session-created', partition => {
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (request, done) =>
    done({ cancel: ![origin, iconOrigin].includes(new URL(request.url).origin) }))
})

async function until(label, check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(30)
  }
  throw Error('Timeout: ' + label)
}

async function check() {
  const created = once(app, 'browser-window-created')
  require('../src/main.cjs')
  const [, win] = await created
  const shell = win.webContents
  await once(shell, 'did-finish-load')
  const evaluate = script => shell.executeJavaScript(script)
  const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
  const state = () => command('get')
  const first = async () => (await state()).workspaces[0]
  const [a, b] = (await state()).workspaces
  const views = () => win.contentView.children.filter(view => view.webContents)
  const organize = (action, args) => command('organize', { workspaceId: a.id, action, ...args })
  const file = path.join(profile, 'tab-ids.json')
  if (step === 'organize') {
    const navigate = async url => {
      assert.equal(await command('navigate', origin + url), true)
      await until('load ' + url, () => views().some(view => view.webContents.getURL() === origin + url && !view.webContents.isLoading()))
    }
    await command('workspace', b.id)
    await views()[0].webContents.loadURL(iconOrigin + '/without-link')
    await until('default ICO on a page without a link', () => evaluate(
      'document.querySelector(".tab.active canvas")?.getContext("2d").getImageData(8,8,1,1).data.join(",") === "0,255,0,255"'
    ))
    await navigate('/other')
    await command('workspace', a.id)
    await navigate('/one')
    const left = views()[0]
    await until('red page favicon', () => evaluate('document.querySelector(".tab canvas")?.getContext("2d").getImageData(8,8,1,1).data[0] === 255'))
    await command('pin', a.active)
    await until('pinned favicon', () => evaluate('!!document.querySelector(".pinned canvas")'))
    await command('tab')
    const second = (await first()).active
    await navigate('/two')
    const right = views()[0]
    const greenIcon = selector => evaluate(`
      document.querySelector(${JSON.stringify(selector)})?.getContext('2d').getImageData(8,8,1,1).data.join(',') === '0,255,0,255'
    `)
    await until('green cross-origin PNG favicon in regular tab', () => greenIcon('.tab.active canvas'))
    await command('pin', second)
    await until('green cross-origin PNG favicon in pinned tab', () => greenIcon('.tab.pinned.active canvas'))
    await command('pin', second)
    assert.equal(await command('split', { workspaceId: a.id, id: b.active }), false)
    assert.equal(await command('split', { workspaceId: a.id, id: a.active }), true)
    assert.equal(views().length, 2)
    assert.equal(await command('split', { workspaceId: a.id, ratio: 65 }), true)
    assert.ok(right.getBounds().width > left.getBounds().width)
    await until('resize handle between panes', async () => {
      const x = await evaluate('document.getElementById("divider").getBoundingClientRect().x')
      return Math.abs(x - right.getBounds().x - right.getBounds().width) <= 1
    })
    right.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F6' })
    await until('keyboard pane focus', async () => (await first()).active === a.active)
    await navigate('/plain')
    assert.equal(right.webContents.getURL(), origin + '/two')
    await until('clear stale site icon', () => evaluate('!document.querySelector(".pinned canvas")'))
    await command('back')
    await until('back routed to focused pane', () => left.webContents.getURL() === origin + '/one')
    await command('workspace', b.id)
    assert.equal(views().length, 1)
    assert.ok(!views().includes(left) && !views().includes(right))
    assert.equal(await organize('vertical', { value: true }), false)
    await command('workspace', a.id)
    await command('tab')
    const third = (await first()).active
    await navigate('/three')
    assert.equal(await organize('create', { id: second, name: 'Reading', color: 'blue' }), true)
    const group = (await first()).groups[0]
    assert.equal(await organize('add', { id: third, groupId: group.id }), true)
    assert.equal(await organize('collapse', { id: group.id }), true)
    assert.equal(await organize('emoji', { id: third, value: '🔥' }), true)
    assert.equal(await organize('vertical', { value: true }), true)
    assert.equal(views()[0].getBounds().x, 278)
    await until('vertical layout', () => evaluate('document.querySelector("#tab-list").getBoundingClientRect().width === 210'))
    win.setContentSize(640, 420)
    await until('compact vertical strip', () => views()[0].getBounds().x === 212)
    const organizedPage = views()[0].webContents
    organizedPage.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control', 'shift'] })
    await until('organizer', () => evaluate('document.getElementById("organizer").open'))
    assert.equal(views().length, 0)
    assert.ok(await evaluate('document.getElementById("organizer").scrollWidth <= document.getElementById("organizer").clientWidth'))
    assert.equal(await evaluate('document.querySelectorAll("#org-results > div").length'), 3)
    await evaluate("document.querySelector('#org-emoji').value='⭐'; document.querySelector('#org-emoji').dispatchEvent(new Event('change'))")
    await until('set emoji from organizer', async () => (await first()).emoji[third] === '⭐')
    await until('render emoji', () => evaluate("document.querySelector('.tab.active .choose').title.includes('⭐')"))
    await evaluate(`document.getElementById('org-name').value = 'Draft group';
      document.getElementById('org-color').value = 'teal'`)
    await organizedPage.loadURL(origin + '/updated')
    await until('updated tab title rendered in organizer', () => evaluate(
      "document.getElementById('org-selected').textContent === 'Updated title'"
    ))
    assert.deepEqual(await evaluate(`[
      document.querySelector('#org-results .editing')?.dataset.id,
      document.getElementById('org-selected').textContent,
      document.getElementById('org-name').value,
      document.getElementById('org-color').value
    ]`), [third, 'Updated title', 'Draft group', 'teal'])
    const search = value => evaluate(`{
      const input = document.getElementById('tab-search');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input'));
    }`)
    await search('/updated')
    assert.equal(await evaluate("document.querySelector('#org-results > div')?.dataset.id"), third)
    await organizedPage.executeJavaScript("history.replaceState(null, '', '/renamed')")
    await until('search drops tab whose URL no longer matches', () => evaluate(
      "!document.querySelector('#org-results > div')"
    ))
    await organizedPage.executeJavaScript("history.replaceState(null, '', '/updated')")
    await until('search finds tab whose URL now matches', () => evaluate(
      `document.querySelector('#org-results > div')?.dataset.id === ${JSON.stringify(third)}`
    ))
    await search('/two')
    await until('green cross-origin PNG favicon in search', () => greenIcon('#org-results canvas'))
    await evaluate("document.getElementById('tab-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))")
    await until('search result', async () => (await first()).active === second && views().length === 1)
    const icons = () => evaluate('window.browser.command("get").then(s => s.workspaces[0].tabs.map(t => t.favicon?.byteLength || 0))')
    await until('all three tabs have site pixels', async () => (await icons()).every(size => size === 4096))
    fs.writeFileSync(file, JSON.stringify([a.active,second,third]))
  } else {
    const ids = JSON.parse(fs.readFileSync(file))
    assert.deepEqual(a.tabs.map(t => t.id), ids)
    assert.equal(a.active, ids[1])
    assert.equal(a.tabs[0].pinned, true)
    assert.deepEqual(a.groups[0].tabIds, ids.slice(1))
    assert.equal(a.groups[0].collapsed, true)
    assert.equal(a.emoji[ids[2]], '⭐')
    assert.equal(a.vertical, true)
    for (const index of [0, 2]) {
      assert.deepEqual(await evaluate(`window.browser.command('get').then(s => Array.from(s.workspaces[0].tabs[${index}].favicon || []).slice(0, 4))`), [255, 0, 0, 255],
        'dormant tab should keep its own site icon across restart')
    }
    assert.equal(views().length, 1)
    assert.equal(await organize('ungroup', { id: a.groups[0].id }), true)
    await until('restored vertical tab icons', () => evaluate('document.querySelectorAll(".tab:not(.active) canvas").length === 2'))
    assert.equal(await organize('vertical', { value: false }), true)
    assert.equal(views()[0].getBounds().x, 68)
    assert.deepEqual((await first()).tabs.map(t => t.id), ids)
  }
  fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
}
check().then(() => app.quit(), error => {
  console.error(error.stack)
  app.exit(1)
})
