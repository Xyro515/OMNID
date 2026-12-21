// Run with Node so the fixture stays at the same origin across both Electron launches.
const { strict: assert } = require('node:assert')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

async function run() {
  const electron = process.env.ELECTRON_EXE || require('electron')
  assert.ok(path.isAbsolute(electron) && fs.existsSync(electron), 'Missing Electron executable')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-smoke-'))
  const tabs = process.argv.includes('--tabs')
  let offline = true
  const server = http.createServer((req, res) => {
    if (req.url === '/slow') return
    if (req.url === '/fail' && offline) {
      res.writeHead(200, { 'Content-Length': '20' })
      res.socket.destroy()
      return
    }
    if (req.url === '/enable-retry') offline = false
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'"
    })
    res.end('<!doctype html><title>Phase 00 fixture</title><p>Local test page</p>')
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const origin = 'http://127.0.0.1:' + server.address().port
    const driver = tabs ? 'phase01-driver.cjs' : 'electron-driver.cjs'
    for (const step of tabs ? ['tabs', 'restore-tabs'] : ['seed', 'restart']) {
      const child = spawn(electron, [
        '--user-data-dir=' + profile, '--disable-background-networking',
        path.join(__dirname, driver), '--', origin, step, profile
      ], { windowsHide: true, stdio: 'inherit' })
      const timer = setTimeout(() => child.kill(), 45000)
      try {
        const code = await new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('close', resolve)
        })
        assert.equal(code, 0, step + ' process failed')
        assert.ok(fs.existsSync(path.join(profile, step + '.passed')), step + ' exited without completing the checks')
        console.log('Passed Electron ' + step)
      } finally {
        clearTimeout(timer)
      }
    }
  } finally {
    server.close()
    server.closeAllConnections()
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}

run().catch(error => {
  console.error(error.code === 'MODULE_NOT_FOUND'
    ? 'Electron is not installed locally. Phase 00 runtime checks did not run.'
    : error.message)
  process.exitCode = 1
})
