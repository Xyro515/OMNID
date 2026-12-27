const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app, dialog, session } = require('electron')

const [origin, step, profile] = process.argv.slice(-3)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(step, 'security')
assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
assert.match(path.basename(profile), /^identity-smoke-[\w-]+$/)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', profile)
app.setPath('sessionData', profile)

// A fresh self-signed identity for loopback only. Keep the key in memory and
// leave Chromium's certificate verifier and the machine trust store untouched.
function localTLS() {
  const bundled = path.join(process.env.ProgramFiles || '', 'Git', 'usr', 'bin', 'openssl.exe')
  const openssl = process.platform === 'win32' && path.isAbsolute(bundled) && fs.existsSync(bundled)
    ? bundled : 'openssl'
  const result = spawnSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', '-', '-out', '-'
  ], { windowsHide: true, timeout: 15000 })
  if (result.status !== 0) throw Error('OpenSSL is required for the untrusted loopback certificate test.')
  return https.createServer({ key: result.stdout, cert: result.stdout })
}

async function until(label, check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(25)
  }
  throw Error('Timed out waiting for ' + label)
}

async function check() {
  const server = localTLS()
  let requests = 0
  server.on('request', (_req, res) => { requests++; res.end('unexpected') })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const untrusted = 'https://127.0.0.1:' + server.address().port
  const errors = []
  dialog.showErrorBox = title => errors.push(title)
  const decisions = []
  const wrapped = new Set()
  app.on('session-created', partition => {
    // Exercise the site's Copy button without touching the Windows clipboard.
    const install = partition.setPermissionRequestHandler.bind(partition)
    partition.setPermissionRequestHandler = handler => {
      wrapped.add(partition)
      install((wc, name, done, details) => {
        if (!name.startsWith('clipboard-')) return handler(wc, name, done, details)
        handler(wc, name, allowed => {
          decisions.push([name, allowed])
          done(false)
        }, details)
      })
    }

    partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      const site = new URL(details.url).origin
      done({ cancel: site !== origin && site !== untrusted })
    })
  })

  try {
    const created = once(app, 'browser-window-created')
    require('../src/main.cjs')
    const [, win] = await created
    const shell = win.webContents
    await once(shell, 'did-finish-load')
    const evaluate = script => shell.executeJavaScript(script)
    const command = (...args) => evaluate('window.browser.command(...' + JSON.stringify(args) + ')')
    const view = () => win.contentView.children.find(v => v.webContents)
    const first = (await command('get')).workspaces[0]
    const tab = async () => (await command('get')).workspaces[0].tabs[0]
    const partition = session.fromPartition('persist:workspace-' + first.id)
    const initialURL = shell.getURL()
    assert.notEqual(shell.session, partition)
    assert.equal(await evaluate('typeof window.browser.command'), 'function')
    assert.equal(await evaluate('Notification.requestPermission()'), 'denied')
    assert.equal(await evaluate('window.open("about:blank") === null'), true)
    assert.equal(await evaluate(`(async () => {
      const blocked = new Promise(resolve => document.addEventListener('securitypolicyviolation',
        event => resolve(event.effectiveDirective), { once: true }))
      try {
        await fetch(${JSON.stringify(origin)}, { mode: 'no-cors' })
        return 'allowed'
      } catch {
        return Promise.race([blocked, new Promise(resolve => setTimeout(() => resolve('timeout'), 1500))])
      }
    })()`), 'connect-src')
    assert.equal(shell.getURL(), initialURL)

    // Normal web pages retain their own frame support, without shell privileges.
    assert.equal(await command('navigate', origin + '/frame-host'), true)
    await until('loopback subframe', () => view()?.webContents.mainFrame.frames[0]?.url === origin + '/frame')
    const page = view().webContents
    assert.equal(page.session, partition)
    const limited = '[typeof require, typeof process, typeof window.browser]'
    const absent = ['undefined', 'undefined', 'undefined']
    assert.deepEqual(await page.executeJavaScript(limited), absent)
    assert.deepEqual(await page.mainFrame.frames[0].executeJavaScript(limited), absent)
    assert.equal(await page.executeJavaScript('Notification.requestPermission()'), 'denied')
    win.focus()
    page.focus()
    await until('page focus', () => page.isFocused())
    assert.ok(wrapped.has(partition))
    await page.executeJavaScript("navigator.clipboard.writeText('OMNID fixture').catch(() => {})")
    await page.executeJavaScript("navigator.clipboard.writeText('OMNID fixture').catch(() => {})", true)
    assert.equal(decisions.length, 2)
    assert.equal(decisions[0][1], false)
    assert.deepEqual(decisions[1], ['clipboard-sanitized-write', true])
    async function typeSpace(markup, value, expected) {
      await page.executeJavaScript(`(() => {
        document.getElementById('typing')?.remove()
        document.body.insertAdjacentHTML('afterbegin', ${JSON.stringify(markup)})
        const field = document.body.firstElementChild
        field.id = 'typing'
        if (field.isContentEditable) field.textContent = ${JSON.stringify(value)}
        else field.value = ${JSON.stringify(value)}
        field.focus()
        if (field.isContentEditable) getSelection().collapse(field.firstChild, field.textContent.length)
        else field.setSelectionRange(field.value.length, field.value.length)
      })()`)
      for (const type of ['keyDown', 'char', 'keyUp']) page.sendInputEvent({ type, keyCode: ' ' })
      const read = "document.getElementById('typing').value ?? document.getElementById('typing').textContent"
      await until('space entered', async () => (await page.executeJavaScript(read)).length > value.length)
      assert.equal((await page.executeJavaScript(read)).replace(/\u00a0/g, ' '), expected + ' ')
    }
    await typeSpace('<textarea></textarea>', 'Fix teh', 'Fix the')
    page.undo()
    await until('undo correction', () => page.executeJavaScript("document.getElementById('typing').value === 'Fix teh'"))
    await typeSpace('<div contenteditable="true"></div>', 'Teh', 'The')
    await typeSpace('<input>', 'recieve', 'receive')
    await typeSpace('<input type="password">', 'teh', 'teh')
    await typeSpace('<input spellcheck="false">', 'teh', 'teh')
    await typeSpace('<textarea autocorrect="off"></textarea>', 'teh', 'teh')
    await typeSpace('<textarea lang="de"></textarea>', 'teh', 'teh')
    await typeSpace('<textarea></textarea>', 'TEH', 'TEH')
    await typeSpace('<textarea></textarea>', 'https://example.test/teh', 'https://example.test/teh')
    await page.executeJavaScript("document.getElementById('typing').remove()")
    // Send real key events, intercepting only the final Chromium edit calls.
    for (const target of [shell, page]) {
      target.focus()
      await until('editing focus', () => target.isFocused())
      const actions = []
      const original = { copy: target.copy, paste: target.paste, pasteAndMatchStyle: target.pasteAndMatchStyle }
      try {
        await target.executeJavaScript(`document.addEventListener('keydown', window.blockEdit = event => {
          if (event.ctrlKey) event.preventDefault()
        })`)
        for (const action of Object.keys(original)) target[action] = () => actions.push(action)
        for (const [keyCode, modifiers] of [['C', ['control']], ['V', ['control']], ['V', ['control', 'shift']]]) {
          for (const type of ['keyDown', 'keyUp']) target.sendInputEvent({ type, keyCode, modifiers })
        }
        await until('clipboard shortcuts', () => actions.length >= 3)
        assert.deepEqual(actions, Object.keys(original))
      } finally {
        Object.assign(target, original)
        await target.executeJavaScript("document.removeEventListener('keydown', window.blockEdit)")
      }
    }
    const opened = once(page, 'did-create-window')
    await page.executeJavaScript('void window.open("/popup", "_blank", "popup,width=480,height=420")', true)
    const [popup] = await opened
    const child = popup.webContents
    await until('popup', () => child.getURL() === origin + '/popup' && !child.isLoading())
    assert.equal(child.session, partition)
    assert.deepEqual(await child.executeJavaScript(limited), absent)
    popup.close()

    const original = await tab()
    assert.equal(await command('updateWorkspace', { id: first.id, name: 'New', color: 'teal', extra: true }), false)
    assert.equal((await command('get')).workspaces[0].name, first.name)
    assert.equal(await command('navigate', 'file:///unavailable'), false)
    assert.equal((await tab()).url, original.url)

    const failed = once(page, 'did-fail-load')
    assert.equal(await command('navigate', untrusted + '/'), true)
    const [, code, reason, url, mainFrame] = await failed
    assert.equal(mainFrame, true)
    assert.equal(url, untrusted + '/')
    assert.equal(code, -202, reason)
    await until('certificate error state', async () => (await tab()).error === 'certificate')
    assert.equal(view().getVisible(), false)
    assert.equal(requests, 0)
    assert.equal(await command('navigate', origin + '/recovered'), true)
    await until('ordinary navigation after failure', async () =>
      view().getVisible() && page.getURL() === origin + '/recovered' && !(await tab()).error)
    assert.equal(page.session, partition)
    assert.equal(shell.getURL(), initialURL)
    assert.deepEqual(errors, [])
    fs.writeFileSync(path.join(profile, step + '.passed'), 'ok', { flag: 'wx' })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

check().then(() => app.quit(), error => {
  console.error(error.stack)
  app.exit(1)
})
