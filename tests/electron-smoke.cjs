// Run with Node so the fixture stays at the same origin across Electron launches.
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
  const privacy = process.argv.includes('--privacy')
  const workspaces = process.argv.includes('--workspaces')
  const onboarding = process.argv.includes('--onboarding')
  const recovery = process.argv.includes('--recovery')
  const library = process.argv.includes('--library')
  const appearance = process.argv.includes('--appearance')
  const benchmark = process.argv.includes('--benchmark')
  const resources = process.argv.includes('--resources')
  const organization = process.argv.includes('--organization')
  const security = process.argv.includes('--security')
  const iconServer = organization && http.createServer((req, res) => {
    if (req.url === '/without-link') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>No link</title>')
    if (req.url === '/favicon.ico') {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NsQkAAAjAsP7/tF7hIASyp6ZbAoFAIBAIBAKB4EuwNof8LkGrxSIAAAAASUVORK5CYII=', 'base64')
      const header = Buffer.from([0,0,1,0,1,0,32,32,0,0,1,0,24,0,0,0,0,0,22,0,0,0])
      header.writeUInt32LE(png.length, 14)
      return res.writeHead(200, { 'Content-Type': 'image/x-icon' }).end(Buffer.concat([header, png]))
    }
    if (req.url !== '/icon.png') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'image/png' })
    res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NsQkAAAjAsP7/tF7hIASyp6ZbAoFAIBAIBAKB4EuwNof8LkGrxSIAAAAASUVORK5CYII=', 'base64'))
  })
  let iconOrigin
  let offline = true
  const server = http.createServer((req, res) => {
    if (privacy) {
      if (req.url === '/hidden-redirect') return res.writeHead(302, { Location: '/after-redirect' }).end()
      if (req.url === '/private-download') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 1024,
          'Content-Disposition': 'attachment; filename="fixture.bin"' })
        res.write(Buffer.alloc(128))
        const timer = setTimeout(() => res.end(Buffer.alloc(896)), 15000)
        res.on('close', () => clearTimeout(timer))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      return res.end('<title>Privacy fixture</title>')
    }
    if (organization) {
      if (req.url === '/logo.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
        return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#ff0000"/></svg>')
      }
      if (req.url === '/favicon.ico') return res.writeHead(404).end()
      if (req.url === '/two') res.setHeader('Content-Security-Policy', 'img-src ' + iconOrigin)
      res.writeHead(200, { 'Content-Type': 'text/html' })
      const icon = req.url === '/two' ? iconOrigin + '/icon.png' : '/logo.svg'
      const title = req.url === '/updated' ? 'Updated title' : 'Same title'
      return res.end('<title>' + title + '</title>' + (req.url === '/plain' ? '' : '<link rel="icon" href="' + icon + '">'))
    }
    if (security && req.url === '/frame-host') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "default-src 'none'; frame-src 'self'"
      })
      res.end('<!doctype html><title>Frame fixture</title><iframe src="/frame"></iframe>')
      return
    }
    if (workspaces && req.url === '/moved' && !req.headers.referer) {
      res.setHeader('X-Workspace-Fixture', 'fresh')
    }
    if (onboarding && req.url === '/provider-redirect') {
      res.writeHead(302, { Location: '/callback?code=fixture-only#private' })
      res.end()
      return
    }
    if (req.url === '/slow') return
    if ((library || resources) && ['/file', '/cancel', '/transfer'].includes(req.url)) {
      res.writeHead(200, {
        'Content-Disposition': 'attachment; filename="local.txt"',
        'Content-Type': 'application/octet-stream',
        'Content-Length': req.url === '/transfer' ? 10000 : 7
      })
      res.write(req.url === '/transfer' ? Buffer.alloc(4096) : 'fixture')
      if (req.url !== '/transfer') res.end()
      return
    }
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
    const title = workspaces && res.hasHeader('X-Workspace-Fixture') ? 'Fresh request' : 'Phase 00 fixture'
    res.end('<!doctype html><title>' + title + '</title><p>Local test page</p>')
  })
  try {
    if (iconServer) {
      await new Promise((resolve, reject) => {
        iconServer.once('error', reject)
        iconServer.listen(0, '127.0.0.1', resolve)
      })
      iconOrigin = 'http://127.0.0.1:' + iconServer.address().port
    }
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const origin = 'http://127.0.0.1:' + server.address().port
    const [driver, ...steps] = benchmark ? ['benchmark-driver.cjs', 'measure', 'lazy-restore']
      : privacy ? ['phase11-driver.cjs', 'privacy', 'second-profile', 'cancel-switch', 'original-profile']
      : organization ? ['phase10-driver.cjs', 'organize', 'restore-groups']
      : security ? ['phase08-driver.cjs', 'security']
      : resources ? ['phase07-driver.cjs', 'resources', 'restore-resources']
      : appearance ? ['phase06-driver.cjs', 'customize', 'restore-appearance']
      : library ? ['phase05-driver.cjs', 'collect', 'reopen']
      : recovery ? ['phase04-driver.cjs', 'interrupt', 'recover', 'clean', 'unsupported']
      : onboarding ? ['phase03-driver.cjs', 'setup', 'resume']
      : workspaces ? ['phase02-driver.cjs', 'archive', 'delete', 'verify']
      : tabs ? ['phase01-driver.cjs', 'tabs', 'restore-tabs'] : ['electron-driver.cjs', 'seed', 'restart']
    for (const step of steps) {
      const child = spawn(electron, [
        '--user-data-dir=' + profile, '--disable-background-networking',
        path.join(__dirname, driver), '--', ...(benchmark ? [String(Date.now())] : []),
        ...(organization ? [iconOrigin] : []), origin, step, profile
      ], { windowsHide: true, stdio: 'inherit' })
      const timer = setTimeout(() => child.kill(), benchmark ? 150000 : 45000)
      let interrupted = false
      // Only terminate this disposable instance, after the driver has dirtied an open transaction.
      const interrupt = step === 'interrupt' && setInterval(() => {
        if (!fs.existsSync(path.join(profile, 'interrupt.passed'))) return
        clearInterval(interrupt)
        interrupted = child.kill('SIGKILL')
      }, 25)
      try {
        const code = await new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('close', resolve)
        })
        if (step === 'interrupt') {
          assert.ok(interrupted && code !== 0, 'child did not exit by forced termination')
        } else assert.equal(code, 0, step + ' process failed')
        assert.ok(fs.existsSync(path.join(profile, step + '.passed')), step + ' exited without completing the checks')
        console.log('Passed Electron ' + step)
      } finally {
        clearTimeout(timer)
        clearInterval(interrupt)
      }
    }
  } finally {
    if (iconServer) {
      iconServer.close()
      iconServer.closeAllConnections()
    }
    server.close()
    server.closeAllConnections()
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}

run().catch(error => {
  console.error(error.code === 'MODULE_NOT_FOUND'
    ? 'Electron is not installed locally. Electron runtime checks did not run.'
    : error.message)
  process.exitCode = 1
})
