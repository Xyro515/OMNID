const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const chrome = process.env.CHROME_EXE || [
  process.env.PROGRAMFILES + '/Google/Chrome/Application/chrome.exe',
  process.env['PROGRAMFILES(X86)'] + '/Microsoft/Edge/Application/msedge.exe'
].find(file => fs.existsSync(file))
assert.ok(chrome, 'Set CHROME_EXE to an installed Chromium browser to run the renderer test')

// This substitutes only the preload contract. Partition checks need the Electron test.
function fixture() {
  const tab = { id: 'one', title: '<i>Local fixture</i>', url: 'https://one.test/' }
  const state = { active: 'a', workspaces: [
    { id: 'a', name: 'Personal', active: 'one', tabs: [tab] },
    { id: 'b', name: 'Work', active: 'two', tabs: [{ ...tab, id: 'two', url: 'https://two.test/' }] }
  ] }
  window.prompt = () => { throw Error('prompt unavailable') }
  const commands = []
  window.browser = {
    command: async (cmd, arg) => {
      if (cmd === 'get') return state
      commands.push([cmd, arg])
      return true
    },
    subscribe: callback => { window.publish = callback },
    onFocusAddress: callback => { window.focusAddressBar = callback }
  }
  window.addEventListener('load', async () => {
    const find = selector => document.querySelector(selector)
    const click = selector => find(selector).click()
    const check = (condition, message) => { if (!condition) throw Error(message) }
    const issued = (cmd, value) => check(commands.some(([c, v]) => c === cmd && v === value), cmd)
    try {
      check(find('#tabs').textContent.includes(tab.title) && !find('#tabs i'), 'title was not literal')
      const add = Array.from(document.querySelectorAll('#spaces button')).find(b => b.textContent.trim() === '+')
      add.click()
      const field = document.activeElement
      check(field.matches('input') && field.id !== 'address', 'missing inline workspace field')
      check(field.getBoundingClientRect().bottom <= 108, 'workspace field below toolbar')
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      check(document.activeElement.id === 'new-workspace', 'Escape did not restore focus')
      add.click()
      field.value = 'Study'
      field.form.requestSubmit()
      await Promise.resolve()
      issued('create', 'Study')
      check(document.activeElement.id === 'address', 'focus after creation')
      const workspace = find('#workspace-b')
      workspace.focus()
      workspace.click()
      issued('workspace', 'b')
      state.active = 'b'
      window.publish(state)
      const address = find('#address')
      check(address.value === 'https://two.test/', 'address not updated after switching')
      check(document.activeElement.id === 'workspace-b', 'lost workspace focus')
      window.focusAddressBar()
      check(document.activeElement === address, 'address shortcut')
      address.value = 'localhost:3000'
      window.publish(state)
      check(address.value === 'localhost:3000', 'lost typed address')
      find('#nav').requestSubmit()
      issued('navigate', 'localhost:3000')
      for (const id of ['back', 'forward', 'reload']) {
        click('#' + id)
        issued(id)
      }
      click('#tab-two')
      issued('select', 'two')
      click('#close-two')
      issued('close', 'two')
      click('#new-tab')
      issued('tab')
      document.body.dataset.result = 'pass'
    } catch (error) {
      document.body.dataset.result = error.message
    }
  })
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-renderer-'))
try {
  const src = path.join(__dirname, '../src')
  for (const file of ['style.css', 'ui.js']) fs.copyFileSync(path.join(src, file), path.join(root, file))
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8')
  const index = path.join(root, 'index.html')
  fs.writeFileSync(index, html.replace('<script src="ui.js">', '<script src="fixture.js"></script><script src="ui.js">'))
  fs.writeFileSync(path.join(root, 'fixture.js'), '(' + fixture.toString() + ')()')
  for (const width of [640, 1280]) {
    const dom = execFileSync(chrome, [
      '--headless', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + path.join(root, 'profile'), '--window-size=' + width + ',820',
      '--dump-dom', pathToFileURL(index).href
    ], { windowsHide: true, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    assert.equal(dom.match(/data-result="([^"]*)"/)?.[1], 'pass', 'Renderer at width ' + width)
    console.log('Passed renderer controls at width ' + width)
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
