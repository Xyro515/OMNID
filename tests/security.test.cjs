const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const { canRun, newWorkspace } = require('../src/core.cjs')

test('workspace and tab edits accept only the documented fields', () => {
  const a = newWorkspace('Personal', 0)
  const b = newWorkspace('Work', 1)
  const state = { active: a.id, workspaces: [a, b] }
  for (const [name, fields] of [
    ['updateWorkspace', { id: a.id, name: 'Writing', color: 'teal' }],
    ['updateWorkspace', { id: a.id, name: 'Writing', color: 'teal', label: 'Local' }],
    ['move', { id: a.active, toIndex: 0 }],
    ['moveToWorkspace', { id: a.active, workspaceId: b.id }],
  ]) {
    assert.equal(canRun(state, name, fields), true, name)
    assert.equal(canRun(state, name, { ...fields, partition: 'other' }), false, name)
    assert.equal(canRun(state, name, Object.create(fields)), false, name)
    const missing = { ...fields }
    delete missing.id
    assert.equal(canRun(state, name, missing), false, name)
  }
})

test('shell CSP permits local assets and denies connections, frames and workers', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8')
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1]
  const directives = new Map(policy.split(';').map(rule => {
    const [name, ...values] = rule.trim().split(/\s+/)
    return [name, values.join(' ')]
  }))
  for (const rule of ['default-src', 'connect-src', 'frame-src', 'worker-src', 'object-src', 'form-action', 'base-uri']) {
    assert.equal(directives.get(rule), "'none'", rule)
  }
  assert.equal(directives.get('img-src'), "'self' blob:")
  assert.equal(directives.get('media-src'), 'blob:')
  for (const rule of ['script-src', 'style-src']) {
    assert.equal(directives.get(rule), "'self'", rule)
  }
  assert.doesNotMatch(policy, /unsafe-|https?:|\*/)
})

test('only the local main frame receives the preload bridge, with no Electron event objects', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/preload.cjs'), 'utf8')
  const listeners = new Map()
  function load(isMainFrame, protocol) {
    const exposed = {}
    const electron = {
      contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value } },
      ipcRenderer: {
        invoke: async (...args) => args,
        on: (channel, listener) => listeners.set(channel, listener),
      },
    }
    runInNewContext(source, {
      process: { isMainFrame, versions: { chrome: 'fixture' } }, location: { protocol },
      require: id => { assert.equal(id, 'electron'); return electron },
    })
    return exposed.browser
  }
  assert.equal(load(false, 'file:'), undefined)
  assert.equal(load(true, 'https:'), undefined)
  const bridge = load(true, 'file:')
  assert.deepEqual(Object.keys(bridge).sort(), [
    'command', 'engineVersion', 'onDownloads', 'onFocusAddress', 'onLibrary',
    'onOrganizer', 'onResources', 'onSettings', 'subscribe',
  ])
  assert.deepEqual(await bridge.command('get'), ['command', 'get', undefined])
  for (const [method, channel, args] of [
    ['subscribe', 'state', [{ active: 'one' }]], ['onLibrary', 'library-open', ['history']],
    ['onFocusAddress', 'focus-address', []], ['onDownloads', 'downloads-changed', []],
    ['onOrganizer', 'organizer-open', []], ['onResources', 'resources-open', []], ['onSettings', 'settings-open', []],
  ]) {
    let received
    bridge[method]((...values) => { received = values })
    listeners.get(channel)({ sender: 'private' }, ...args, 'extra')
    assert.deepEqual(received, args)
  }
})
