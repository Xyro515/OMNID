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
function fixture(forceReducedMotion) {
  const rendererErrors = []
  window.addEventListener('error', event => rendererErrors.push(event.message))
  window.addEventListener('unhandledrejection', event => rendererErrors.push(String(event.reason)))
  // Start on a minute boundary so the actual renderer timer can be fired deterministically.
  const RealDate = Date
  let now = new RealDate(2026, 0, 1, 13, 8).getTime()
  window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  const setTimer = window.setTimeout
  let tickClock
  window.setTimeout = (callback, delay, ...args) => {
    const timer = setTimer(callback, delay, ...args)
    if (delay === 60000) {
      tickClock = () => {
        clearTimeout(timer)
        tickClock = undefined
        now += 60000
        callback(...args)
      }
    }
    return timer
  }
  const tab = { id: 'one', title: '<i>Local fixture</i>', url: 'https://one.test/', canGoBack: true, canGoForward: true }
  const state = { active: 'a', workspaces: [
    { id: 'a', name: 'Personal', color: 'teal', active: 'one', tabs: [tab] },
    { id: 'b', name: 'Work', color: 'violet', active: 'two', tabs: [{ ...tab, id: 'two', url: 'https://two.test/' }] }
  ] }
  window.prompt = () => { throw Error('prompt unavailable') }
  const commands = []
  let deleteResult = 'cancel'
  let allowLaunch = false
  let canSave = true
  let libraryRead
  let metricsFail = false
  let metricsReply
  let sampled = 0
  let suspension
  let monitorTick
  const monitorTimers = new Set()
  const schedule = window.setTimeout
  const cancel = window.clearTimeout
  window.setTimeout = (fn, delay, ...args) => {
    const timer = schedule(fn, delay, ...args)
    if (delay === 2000) {
      monitorTimers.add(timer)
      monitorTick = () => { window.clearTimeout(timer); return fn(...args) }
    }
    return timer
  }
  window.clearTimeout = timer => { monitorTimers.delete(timer); cancel(timer) }
  function holdLibraryRead() {
    const read = {}
    read.promise = new Promise((resolve, reject) => Object.assign(read, { resolve, reject }))
    libraryRead = read
    return read
  }
  window.browser = {
    command: async (cmd, arg) => {
      if (cmd === 'get') return { ...state, build: { version: '1.2.3', updates: !forceReducedMotion } }
      commands.push([cmd, arg])
      if (cmd === 'privacy') return { profiles: [{id:'default',name:'Default'}], current:'default',
        enabled:true, site:'https://' + 'a'.repeat(60) + '.example.org', count:3 }
      if (cmd === 'cleanPreview') return {token:'preview',counts:{history:2}}
      if (cmd === 'chooseUpdate') return 'cancelled'
      if (cmd === 'resources') {
        if (metricsReply) {
          const reply = metricsReply
          metricsReply = undefined
          return reply
        }
        if (metricsFail || arg.workspaceId !== state.active) throw Error('fixture error')
        return {
          cpu: sampled++ ? 1.5 : null, memory: 305.7, processes: 7,
          tabs: state.workspaces[0].tabs.map((t, i) => ({
            id: t.id, status: !i ? 'active' : t.suspended ? 'suspended' : 'inactive',
            memory: 55, cpu: 0, reason: i === 2 ? 'Playing media' : null, shared: i === 2
          }))
        }
      }
      if (cmd === 'suspendTab') {
        if (arg.workspaceId !== 'a' || arg.tabId !== 'sleep') return false
        if (suspension) return suspension.promise
        state.workspaces[0].tabs[1].suspended = true
        window.publish(state)
        return true
      }
      if (cmd === 'wallpaper') return null
      if (cmd === 'personalize') {
        if (!canSave || arg.workspaceId !== state.active) return false
        if (arg.value.tiles?.some(tile => !tile.name.trim())) return false
        state.appearance = structuredClone(arg.appearance)
        state.personalization = structuredClone(arg.value)
        window.publish(state)
        return state.personalization
      }
      if (cmd === 'setAppearance') {
        if (!canSave) return false
        state.appearance = { ...arg }
        window.publish(state)
        return true
      }
      if (cmd === 'library') {
        if (libraryRead) {
          const { promise } = libraryRead
          libraryRead = undefined
          await promise
        }
        const origin = arg.workspaceId === 'b' ? 'https://example.test' : 'https://personal.test'
        const url = origin + '/'
        const rows = ['bookmarks', 'history'].includes(arg.section)
          ? [{ id: 'book', url, folder: arg.filter || '<b>Reading</b>', time: 80 }] : []
        return { rows, tabId: arg.workspaceId === 'b' ? 'extra0' : 'one', url, origin }
      }
      if (cmd === 'openProvider') return allowLaunch
      if (cmd === 'searchEngine') return canSave
      if (cmd === 'deleteWorkspace') {
        if (deleteResult === 'disk-error') throw Error('synthetic write failure')
        if (deleteResult === 'pending') state.workspaces.find(w => w.id === arg).deleting = true
        return false
      }
      return true
    },
    subscribe: callback => { window.publish = callback },
    onFocusAddress: callback => { window.focusAddressBar = callback },
    onLibrary: callback => { window.openLibrary = callback },
    onSettings: callback => { window.showSettings = callback },
    onOrganizer: callback => { window.showOrganizer = callback },
    onResources: callback => { window.showResources = callback },
    engineVersion: 'fixture',
    onDownloads: () => {}
  }
  window.addEventListener('load', async () => {
    const find = selector => document.querySelector(selector)
    const click = selector => find(selector).click()
    const managerReady = async condition => {
      for (let i = 0; i < 20; i++) {
        await Promise.resolve()
        if (condition() && !find('#workspace-manager').hasAttribute('aria-busy')) return
      }
      throw Error('manager did not settle')
    }
    const check = (condition, message) => { if (!condition) throw Error(message) }
    const issued = (cmd, value) => check(commands.some(([c, v]) => c === cmd && v === value), cmd)
    try {
      check(find('#tabs').textContent.includes(tab.title) && !find('#tabs i'), 'title was not literal')
      check(find('#resources-btn')?.offsetWidth, 'missing resource monitor')
      state.workspaces[0].tabs.push({ ...tab, id: 'sleep', title: '<b>Quiet</b>' + 'x'.repeat(180),
        favicon: new Uint8Array(4096).fill(255), iconRevision: 123 },
        { ...tab, id: 'playing' })
      window.publish(state)
      const monitor = find('#resource-monitor')
      click('#resources-btn')
      await managerReady(() => monitor.open && monitorTimers.size === 1)
      const area = find('.monitor-scroll')
      check(monitor.getBoundingClientRect().top >= 46 && monitor.getBoundingClientRect().bottom <= innerHeight &&
        area.scrollWidth <= area.clientWidth && monitor.scrollWidth <= monitor.clientWidth, 'monitor overflow')
      check(document.activeElement.id === 'resource-close', 'monitor initial focus')
      check(find('#resource-cpu').textContent === '—' && find('#resource-owner').textContent === 'Personal', 'first sample')
      const quiet = find('#resource-tabs [data-action=suspendTab]')
      check(quiet && !find('#resource-tabs b') && find('#resource-tabs').textContent.includes('Shared') &&
        document.querySelectorAll('#resource-tabs button:not([hidden])').length === 1, 'literal and protected rows')
      quiet.focus()
      await monitorTick()
      check(find('#resource-cpu').textContent === '1.5%' && document.activeElement === quiet, 'poll lost row focus')
      for (const succeeds of [true, false]) {
        suspension = {}
        suspension.promise = new Promise((resolve, reject) => Object.assign(suspension, { resolve, reject }))
        const firstCommand = commands.length
        const staleTick = monitorTick
        const staleAction = find('#resource-tabs [data-action=suspendTab]')
        staleAction.click()
        staleAction.click()
        check(commands.slice(firstCommand).filter(([cmd]) => cmd === 'suspendTab').length === 1, 'duplicate suspension')
        if (succeeds) click('#resource-close')
        else monitor.dispatchEvent(new Event('cancel', { cancelable: true }))
        for (let i = 0; i < 20 && monitor.open; i++) await Promise.resolve()
        check(!monitor.open, 'monitor dismissal waited for suspension')
        check(commands.slice(firstCommand).some(([cmd, value]) => cmd === 'manage' && value === false) &&
          !monitorTimers.size && document.activeElement.id === 'resources-btn', 'dismissal did not restore the browser')
        click('#resources-btn')
        await managerReady(() => monitor.open && monitorTimers.size === 1)
        const reopenedCommands = commands.length
        await staleTick()
        staleAction.click()
        if (succeeds) suspension.resolve(true)
        else suspension.reject(Error('late suspension failure'))
        await suspension.promise.catch(() => {})
        for (let i = 0; i < 8; i++) await Promise.resolve()
        check(commands.length === reopenedCommands && monitor.open && monitorTimers.size === 1 &&
          !monitor.hasAttribute('aria-busy') && !find('#resource-status').textContent &&
          !!find('#resource-tabs [data-state=inactive]'), 'stale suspension affected the reopened monitor')
      }
      suspension = undefined
      let reply
      metricsReply = new Promise(resolve => { reply = resolve })
      const oldSample = monitorTick()
      click('#resource-close')
      await managerReady(() => !monitor.open)
      click('#resources-btn')
      await managerReady(() => monitor.open && monitorTimers.size === 1)
      reply({ cpu: 95, processes: 1, tabs: [] })
      await oldSample
      check(find('#resource-cpu').textContent === '1.5%' && !!find('#resource-tabs tr') &&
        monitorTimers.size === 1, 'stale sample changed the reopened monitor')
      click('#resource-tabs [data-action=suspendTab]')
      await managerReady(() => !!find('#resource-tabs [data-state=suspended]'))
      check(find('#tab-sleep').dataset.mark === 'moon', 'missing suspension indicator')
      check(find('#tab-sleep canvas')?.width === 32, 'suspending removed the site icon')
      metricsFail = true
      await monitorTick()
      check(!find('#resource-tabs tr') && !find('#resource-empty').hidden, 'failed sample retained old rows')
      metricsFail = false
      await monitorTick()
      check(find('#resource-tabs tr') && monitorTimers.size === 1, 'monitor did not retry')
      const selectStart = commands.length
      click('#resource-tabs [data-state=suspended] button')
      await managerReady(() => !monitor.open)
      check(JSON.stringify(commands.slice(selectStart)) === JSON.stringify([['select', 'sleep'], ['manage', false]]),
        'opening a suspended tab did not select and close')
      check(!monitorTimers.size && document.activeElement.id === 'resources-btn', 'sampling after close or lost focus')
      state.workspaces[0].tabs.splice(1)
      window.publish(state)
      click('#organize-tabs')
      await managerReady(() => find('#organizer').open)
      check(document.activeElement.id === 'tab-search', 'search autofocus')
      const org = find('#organizer')
      check(org.getBoundingClientRect().top >= 46 && org.scrollWidth <= org.clientWidth, 'tab organizer geometry')
      check(!find('#org-results').textContent.includes('two.test'), 'wrong workspace tab in search')
      click('#org-close')
      await managerReady(() => !org.open)
      check(document.activeElement.id === 'organize-tabs', 'organizer focus return')
      const settings = find('#settings-dialog')
      const root = document.documentElement
      const openSettings = async () => {
        check(find('#settings-btn')?.offsetWidth, 'missing settings button')
        click('#settings-btn')
        await managerReady(() => settings.open)
        const rect = settings.getBoundingClientRect()
        check(rect.top >= 46 && rect.bottom <= innerHeight, 'settings under caption or clipped')
        check(settings.scrollWidth <= settings.clientWidth, 'settings overflow')
      }
      const closeSettings = () => managerReady(() => !settings.open)
      const options = find('#settings-scroll')
      await openSettings()
      check(document.activeElement.dataset.panel === 'appearance', 'settings opening focus')
      const searchSettings = find('#settings-search')
      check(searchSettings, 'missing settings search')
      check(find('#settings-nav').scrollWidth <= find('#settings-nav').clientWidth, 'settings navigation clipped')
      searchSettings.value = 'downloads'
      searchSettings.dispatchEvent(new Event('input'))
      searchSettings.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await managerReady(() => find('#library-dialog').open && !find('#library-dialog').hasAttribute('aria-busy'))
      check(settings.matches(':modal') && settings.contains(find('#library-dialog')) &&
        find('#library-heading').textContent.includes('Downloads'), 'downloads outside settings')
      click('[data-panel=workspaces]')
      await managerReady(() => find('#workspace-manager').open)
      check(settings.contains(find('#workspace-manager')) && !find('#library-dialog').open, 'workspace panel')
      click('#manage-b')
      const workspaceName = find('#edit-name')
      workspaceName.value = 'Work draft'
      workspaceName.dispatchEvent(new Event('input', { bubbles: true }))
      click('[data-panel=workspaces]')
      await Promise.resolve()
      check(workspaceName.value === 'Work draft' && find('#manage-b').getAttribute('aria-pressed') === 'true',
        'reselecting Workspaces lost the draft')
      click('[data-panel=resources]')
      check(find('#workspace-manager').open && !find('#resource-monitor').open &&
        workspaceName.value === 'Work draft' && find('#manager-message').textContent.includes('Save or undo'),
        'workspace draft did not block Settings navigation with an inline message')
      workspaceName.value = state.workspaces[1].name
      workspaceName.dispatchEvent(new Event('input', { bubbles: true }))
      click('[data-panel=resources]')
      await managerReady(() => find('#resource-monitor').open)
      check(settings.contains(find('#resource-monitor')) && !find('#workspace-manager').open, 'resources panel')
      click('[data-panel=about]')
      check(!find('#resource-monitor').open, 'monitor stayed open')
      const update = find('#update-install')
      check(find('#about-version').textContent.includes('1.2.3') && update, 'missing version or update action')
      check(update.disabled === forceReducedMotion, 'update availability mismatch')
      if (!update.disabled) {
        update.focus()
        click('#update-install')
        await managerReady(() => find('#update-status').textContent.includes('cancelled'))
        check(document.activeElement === update && !update.disabled && commands.at(-1)[0] === 'chooseUpdate',
          'update focus after cancellation')
      } else {
        check(find('#update-status').textContent.includes('disabled'), 'unsigned build needs an explanation')
      }
      click('[data-panel=appearance]')
      check(find('#theme-choices canvas').width > 0 && find('#settings-save').disabled, 'initial preview')
      const settingsFailures = []
      const verifySettings = (condition, message) => { if (!condition) settingsFailures.push(message) }
      const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
      const switchDuration = () => parseFloat(getComputedStyle(find('[name=reduceMotion]'), '::after').transitionDuration)
      if (forceReducedMotion) check(reducedMotion, 'forced OS reduced motion was not active')
      verifySettings(reducedMotion ? switchDuration() === 0 : switchDuration() > 0, 'OS motion preference ignored by switch')
      const luminance = rgb => {
        const channels = rgb.match(/[\d.]+/g).slice(0, 3).map(n => Number(n) / 255)
        const [r, g, b] = channels.map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
        return .2126 * r + .7152 * g + .0722 * b
      }
      const readable = (foreground, background) => {
        const values = [luminance(foreground), luminance(background)]
        return (Math.max(...values) + .05) / (Math.min(...values) + .05) >= 4.5
      }
      for (const theme of ['midnight', 'plum', 'graphite']) {
        click('[name=theme][value=' + theme + ']')
        check(readable(getComputedStyle(find('.settings-note')).color, getComputedStyle(settings).backgroundColor),
          'settings text contrast ' + theme)
        check(options.scrollWidth <= options.clientWidth, 'appearance overflow')
      }
      for (const accent of document.querySelectorAll('[name=accent]')) {
        accent.click()
        const primary = getComputedStyle(find('#settings-save'))
        check(readable(primary.color, primary.backgroundColor), 'primary contrast ' + accent.value)
      }
      click('[name=theme][value=plum]')
      click('[name=accent][value=teal]')
      click('[name=reduceMotion]')
      check(root.dataset.theme === 'plum' && root.dataset.accent === 'teal' && root.hasAttribute('data-reduce-motion'), 'live theme')
      verifySettings(switchDuration() === 0, 'app reduced motion ignored by switch')
      for (const panel of ['privacy', 'about', 'newtab']) {
        click('[data-panel=' + panel + ']')
        if (panel === 'privacy') {
          await managerReady(() => !find('#privacy-controls').disabled)
          find('#profiles').open = find('#cleaner').open = true
          click('#clean-preview')
          await managerReady(() => !find('#clean-review').hidden)
          check(document.activeElement.id === 'clean-cancel', 'cleaner must default to cancel')
          settings.dispatchEvent(new Event('cancel', { cancelable: true }))
          check(settings.open && find('#clean-review').hidden && document.activeElement.id === 'clean-preview',
            'cancel removal without closing settings')
        }
        check(options.scrollWidth <= options.clientWidth, 'horizontal overflow in ' + panel)
      }
      const defaultEngine = find('#settings-engine')
      check(defaultEngine.value === find('#engine').value, 'search engine preference mismatch')
      canSave = false
      defaultEngine.value = 'bing'
      await defaultEngine.onchange()
      check(defaultEngine.value === find('#engine').value && find('#settings-message').textContent, 'engine failure recovery')
      canSave = true
      const previewTime = find('#preview-time')
      const clock = find('#clock')
      check(previewTime.textContent === '13:08', 'initial 24-hour preview')
      tickClock()
      verifySettings(clock.textContent === '13:09' && previewTime.textContent === clock.textContent,
        '24-hour preview did not follow the minute timer')
      const clockFormat = find('[name=clock]')
      const setClockFormat = value => {
        clockFormat.value = value
        clockFormat.dispatchEvent(new Event('change', { bubbles: true }))
      }
      setClockFormat('12h')
      check(previewTime.textContent === '1:09 PM', 'initial 12-hour preview')
      tickClock()
      verifySettings(clock.textContent === '1:10 PM' && previewTime.textContent === clock.textContent,
        '12-hour preview did not follow the minute timer')
      setClockFormat('hidden')
      tickClock()
      verifySettings(clock.hidden && find('#date').hidden && previewTime.textContent === '',
        'minute timer revealed the hidden clock')
      check(!settingsFailures.length, settingsFailures.join(' | '))
      click('[name=wallpaper][value=orbit]')
      click('[name=quickLinks]')
      check(find('#links').hidden && find('#landscape').dataset.scene === 'orbit', 'new tab preview')
      settings.dispatchEvent(new Event('cancel', { cancelable: true }))
      await closeSettings()
      check(root.dataset.theme === 'graphite' && !root.hasAttribute('data-reduce-motion') &&
        !find('#links').hidden && document.activeElement.id === 'settings-btn', 'settings cancel and focus')
      await openSettings()
      click('[name=theme][value=midnight]')
      const spacing = find('[name=density]')
      spacing.value = 'compact'
      spacing.dispatchEvent(new Event('change', { bubbles: true }))
      canSave = false
      click('#settings-save')
      await managerReady(() => find('#settings-message').textContent)
      check(settings.open && !state.appearance && !find('#settings-save').disabled, 'settings failure recovery')
      canSave = true
      click('#settings-save')
      await closeSettings()
      check(state.appearance.theme === 'midnight' && root.dataset.density === 'compact', 'settings saved')
      await openSettings()
      click('#settings-reset')
      click('#settings-save')
      await closeSettings()
      check(root.dataset.theme === 'graphite' && root.dataset.density === 'comfortable', 'reset settings')
      const add = find('#new-workspace')
      add.click()
      const field = document.activeElement
      check(field.matches('input') && field.id !== 'address', 'missing inline workspace field')
      check(field.getBoundingClientRect().bottom <= 98, 'workspace field below toolbar')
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
      const active = state.workspaces[1]
      active.tabs[0].loading = true
      active.tabs[0].canGoForward = false
      window.publish(state)
      check(find('#forward').disabled, 'forward still enabled')
      click('#reload')
      issued('stop')
      click('#tab-actions')
      issued('tabMenu', 'two')
      active.tabs[0].loading = false
      active.tabs[0].error = 'Offline'
      window.publish(state)
      check(!find('#failure').hidden, 'missing error page')
      for (const [error, action] of [['interrupted', 'Restore tab'], ['crashed', 'Reload tab']]) {
        Object.assign(active.tabs[0], { error, pinned: true })
        window.publish(state)
        check(find('#retry').textContent === action, 'missing recovery action')
        check(!find('#failure').hidden && find('#return').hidden, 'wrong crash recovery controls')
        check(find('#tab-two').getAttribute('aria-label').includes(action), 'missing pinned recovery status')
        const rect = find('#retry').getBoundingClientRect()
        check(rect.top > 98 && rect.bottom < innerHeight && rect.width > 60, 'recovery action clipped')
        click('#retry')
        issued('reload')
      }
      Object.assign(active.tabs[0], { error: 'certificate', pinned: false })
      window.publish(state)
      check(find('#reason').textContent.includes('certificate') && !find('#return').hidden, 'stale crash state')
      active.tabs.push(...Array.from({length: 18}, (_, i) => ({...tab, id: 'extra' + i})))
      active.tabs[1].url = 'about:blank'
      active.active = 'extra0'
      window.publish(state)
      check(!find('#home').hidden && find('#failure').hidden, 'wrong new tab surface')
      check(find('#address').value === '', 'address leaked across tabs')
      check(find('#gaming-open').hidden, 'gaming must be opt in')
      await openSettings()
      click('[data-panel=newtab]')
      click('#dial-editor summary')
      click('#add-tile')
      const fields = document.querySelectorAll('#tile-rows > div:last-child input')
      const setTileField = (index, value) => {
        fields[index].value = value
        fields[index].dispatchEvent(new Event('input'))
      }
      check(rendererErrors.length === 0, 'adding an empty tile threw: ' + rendererErrors.join('; '))
      check(document.activeElement === fields[0] && !find('#settings-save').disabled, 'adding a tile disabled Save or lost focus')
      setTileField(1, 'https://example.org/')
      setTileField(0, '<b>Tile</b>')
      setTileField(0, '')
      check(rendererErrors.length === 0, 'clearing a tile name threw: ' + rendererErrors.join('; '))
      click('#settings-save')
      await managerReady(() => !settings.hasAttribute('aria-busy'))
      check(settings.open && !find('#settings-save').disabled &&
        find('#settings-message').textContent.includes('Check shortcut names'), 'invalid tile blocked correcting and retrying Save')
      setTileField(0, '<b>Tile</b>')
      setTileField(2, 'Test folder')
      click('[data-panel=appearance]')
      click('#sound summary')
      for (const name of ['keys','effects','muted']) click('[data-option=' + name + ']')
      check(find('#player').muted, 'music not muted')
      click('[data-pack=midnight]')
      check(root.dataset.cursor === 'pointer' && find('[data-option=dark]').checked, 'pack preview')
      click('[data-pack=reset]')
      check(root.dataset.cursor === 'system' && !find('[data-option=dark]').checked, 'pack reset')
      click('[data-panel=newtab]')
      click('[data-option=live]')
      click('[data-option=gaming]')
      const animation = () => getComputedStyle(find('#newtab-preview'),'::after').animationName
      check(animation() === (forceReducedMotion ? 'none' : 'starlight'), 'motion preference')
      window.publish({ ...state, onBattery:true })
      check(animation() === 'none', 'animation on battery')
      window.publish(state)
      click('#tile-rows > div:last-child button')
      check(options.scrollWidth <= options.clientWidth, 'tile editor overflow')
      click('#settings-save')
      await closeSettings()
      check(state.personalization.tiles[4].folder === 'Test folder' && state.personalization.keys &&
        state.personalization.effects && state.personalization.muted, 'save personalization')
      click('#links [title="Folder · Test folder"]')
      check(find('#links').textContent.includes('<b>Tile</b>') && !find('#links b'), 'literal folder item')
      click('#links button')
      const random = Math.random
      Math.random = () => .75
      click('#gaming-open')
      const hub = find('#game-hub')
      const puzzle = () => Array.from(find('#game-board').children, light => light.getAttribute('aria-pressed')).join(',')
      const freshPuzzle = puzzle()
      check(hub.open && hub.scrollWidth <= hub.clientWidth && hub.getBoundingClientRect().top >= 46, 'game layout')
      click('#light-4')
      const playedPuzzle = puzzle()
      check(playedPuzzle !== freshPuzzle && find('#game-score').textContent.includes('1 move'), 'offline puzzle')
      click('#gaming-close')
      click('#gaming-open')
      check(hub.open && puzzle() === playedPuzzle && find('#game-score').textContent.includes('1 move'),
        'reopening the hub in the same workspace reset the puzzle')
      const savedPersonalization = state.personalization
      const personalWorkspace = state.workspaces[0]
      const personalTab = personalWorkspace.active
      personalWorkspace.tabs.push({ id: 'personal-home', url: 'about:blank' })
      personalWorkspace.active = 'personal-home'
      state.active = personalWorkspace.id
      state.personalization = { ...savedPersonalization, tiles: null }
      window.publish(state)
      check(!hub.open && !find('#gaming-open').hidden, 'switching workspaces did not close the opted-in game hub')
      click('#gaming-open')
      check(hub.open && puzzle() === freshPuzzle && find('#game-score').textContent === '0 moves',
        'puzzle board or move count carried across workspaces')
      click('#gaming-close')
      Math.random = random
      personalWorkspace.tabs.pop()
      personalWorkspace.active = personalTab
      state.active = active.id
      state.personalization = savedPersonalization
      window.publish(state)
      await openSettings()
      click('[data-panel=newtab]')
      click('#tile-rows > div:nth-child(5) button:last-child')
      check(find('#tile-rows').children.length === 5, 'remove tile')
      click('#restore-tiles')
      click('#settings-reset')
      click('#settings-save')
      await closeSettings()
      check(find('#gaming-open').hidden && !find('#player').muted && find('#links').children.length === 5 &&
        !root.hasAttribute('data-live'), 'workspace reset')
      check(find('#tab-list').scrollWidth > find('#tab-list').clientWidth, 'missing overflow case')
      check(find('#new-tab').getBoundingClientRect().right <= innerWidth - 145, 'new tab hidden by window controls')
      check(find('#tab-extra0').getBoundingClientRect().height >= 32, 'squashed tab')
      find('#engine').value = 'bing'
      find('#engine').dispatchEvent(new Event('change'))
      issued('searchEngine', 'bing')
      canSave = false
      find('#engine').value = 'duckduckgo'
      await find('#engine').onchange({ target: find('#engine') })
      check(find('#engine').value === 'google', 'failed preference remained selected')
      canSave = true
      find('#query').value = 'local fixture'
      find('#search-form').requestSubmit()
      issued('navigate', 'local fixture')
      const from = find('#tab-extra0').parentElement
      const to = find('#tab-extra1').parentElement
      const dataTransfer = new DataTransfer()
      for (const [el, type] of [[from,'dragstart'],[to,'dragover'],[to,'drop']]) {
        el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
      }
      check(commands.some(([c, arg]) => c === 'move' && arg.id === 'extra0' && arg.toIndex === 2), 'drag reorder')
      const linkData = new DataTransfer()
      const dropEvent = type => to.dispatchEvent(new DragEvent(type, { dataTransfer: linkData, bubbles: true, cancelable: true }))
      linkData.setData('text/plain', 'plain text')
      dropEvent('drop')
      linkData.setData('text/plain', 'javascript:void(0)')
      dropEvent('drop')
      check(!commands.some(([c]) => c === 'dropLink'), 'invalid drop or reorder opened a link')
      linkData.setData('text/plain', 'https://example.test/path?q=1#anchor')
      check(!dropEvent('dragover') && find('#new-tab').classList.contains('link-drop'), 'missing link drop indicator')
      dropEvent('drop')
      const drops = commands.filter(([c]) => c === 'dropLink')
      check(drops.length === 1 && drops[0][1].url === linkData.getData('text/plain') &&
        drops[0][1].tabId === active.active && !find('#new-tab').classList.contains('link-drop'), 'link drop routing')
      find('#address').focus()
      active.tabs.push(...active.tabs.splice(1, 1))
      window.publish(structuredClone(state))
      const strip = find('#tab-list').getBoundingClientRect()
      check(from.getBoundingClientRect().right <= strip.right + 1, 'active tab lost offscreen after moving')
      check(document.activeElement === address, 'reordering stole address focus')
      const backgroundClose = find('#close-two')
      backgroundClose.focus()
      active.tabs.at(-1).loading = true
      window.publish(structuredClone(state))
      check(document.activeElement === backgroundClose, 'loading changed focused button')
      check(backgroundClose.getBoundingClientRect().left >= strip.left - 1, 'loading hid focused button')
      check(find('.logo img')?.naturalWidth === 1024, 'missing brand mark')
      check(find('.wordmark')?.naturalWidth === 1024, 'missing primary logo')
      check(find('#tab-extra0 img')?.getAttribute('src') === 'brand/omnid-mark.png', 'missing new tab logo')
      const library = find('#library-dialog')
      const ready = async () => {
        await Promise.resolve() // Settings acquires the native overlay before entering Library.
        for (let i = 0; i < 20 && library.hasAttribute('aria-busy'); i++) await Promise.resolve()
        check(!library.hasAttribute('aria-busy'), 'library did not settle')
      }
      check(find('#address').getBoundingClientRect().width >= 120, 'address too narrow')
      click('#library-btn')
      await ready()
      check(library.open && library.getBoundingClientRect().top >= 46, 'library under caption')
      check(find('#library-items').textContent.includes('<b>Reading</b>') && !find('#library-items b'), 'unsafe folder')
      for (const section of ['history', 'downloads', 'permissions', 'bookmarks']) {
        click('[data-section=' + section + ']')
        await ready()
        check(library.scrollWidth <= library.clientWidth, section + ' overflow')
        const panel = find('#library-scroll')
        check(panel.scrollWidth <= panel.clientWidth, section + ' controls clipped')
        check(find('#library-close').getBoundingClientRect().right <= innerWidth, 'close offscreen')
      }
      library.dispatchEvent(new Event('cancel', { cancelable: true }))
      await ready()
      check(!library.open && document.activeElement.id === 'library-btn', 'library lost focus')

      const regressions = []
      const verify = (condition, message) => { if (!condition) regressions.push(message) }
      const filter = find('#library-filter')
      const timers = new Map()
      const { setTimeout: setTimer, clearTimeout: clearTimer } = window
      let timerId = -1
      const fireTimers = () => {
        for (const [id, callback] of timers) {
          timers.delete(id)
          callback()
        }
      }
      const setFilter = value => {
        filter.value = value
        filter.dispatchEvent(new Event('input'))
      }
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 120) return setTimer(callback, delay, ...args)
        timers.set(timerId, () => callback(...args))
        return timerId--
      }
      window.clearTimeout = id => {
        if (!timers.delete(id)) clearTimer(id)
      }
      try {
        click('#library-btn')
        await ready()
        const search = holdLibraryRead()
        setFilter('older filter')
        fireTimers()
        setFilter('intermediate filter')
        fireTimers()
        setFilter('latest filter')
        fireTimers()
        search.resolve()
        await ready()
        verify(find('#library-items').textContent.includes('latest filter') &&
          commands.some(([cmd, arg]) => cmd === 'library' && arg.workspaceId === 'b' &&
            arg.section === 'bookmarks' && arg.offset === 0 && arg.filter === 'latest filter'),
        'latest filter was lost during a delayed read')
        verify(!commands.some(([cmd, arg]) => cmd === 'library' && arg.filter === 'intermediate filter'),
          'a superseded filter was read')

        click('[data-section=permissions]')
        await ready()
        find('#permission-type').value = 'camera'
        click('[data-section=bookmarks]')
        await ready()
        const towardHistory = holdLibraryRead()
        click('[data-section=history]')
        setFilter('stale section filter')
        fireTimers()
        towardHistory.resolve()
        await ready()
        verify(!commands.some(([cmd, arg]) => cmd === 'library' && arg.filter === 'stale section filter') &&
          filter.value === '', 'queued filter followed the section change')

        find('#bookmark-folder').value = 'Private draft'
        click('#clear-history')
        setFilter('stale owner filter')
        click('#library-close')
        await ready()
        verify(!timers.size, 'closing library retained a search timer')
      } finally {
        window.setTimeout = setTimer
        window.clearTimeout = clearTimer
      }

      const ownerLabel = find('#library-workspace')
      const cleanLibrary = () => !find('#library-items').textContent && !find('#bookmark-page').textContent
        && !find('#permission-site').textContent && !find('#library-hint').textContent && !filter.value
        && find('#permission-type').value === 'notifications' && !find('#bookmark-folder').value
        && !find('#library-heading').textContent && !find('#library-nav [aria-pressed=true]')
        && filter.hidden && find('#add-bookmark').hidden && find('#site-settings').hidden
        && find('#clear-history').hidden && find('#clear-confirm').hidden
        && find('#library-prev').disabled && find('#library-next').disabled
      verify(cleanLibrary() && !ownerLabel.textContent && !ownerLabel.dataset.color &&
        !find('#library-status').textContent, 'close retained the previous library presentation')
      state.active = 'a'
      window.publish(state)
      const firstRead = holdLibraryRead()
      click('#library-btn')
      await Promise.resolve()
      verify(library.open && ownerLabel.textContent === 'Personal' && ownerLabel.dataset.color === 'teal' &&
        cleanLibrary(), 'new owner was displayed with the previous library presentation')
      firstRead.reject(Error('synthetic read failure'))
      await ready()
      verify(library.open && cleanLibrary() && find('#library-status').classList.contains('issue'),
        'failed first read left stale controls or lost the error')
      click('[data-section=permissions]')
      await ready()
      verify(!find('#site-settings').hidden && find('#permission-site').textContent === 'https://personal.test',
        'navigation could not recover from a failed first read')
      const nextRead = holdLibraryRead()
      click('[data-section=bookmarks]')
      nextRead.reject(Error('synthetic read failure'))
      await ready()
      verify(cleanLibrary() && find('#library-status').classList.contains('issue'),
        'failed section read retained the earlier view')
      click('#library-close')
      await ready()
      const failedOpen = holdLibraryRead()
      click('#library-btn')
      await Promise.resolve()
      failedOpen.reject(Error('synthetic read failure'))
      await ready()
      click('#library-close')
      await ready()
      verify(!library.open && document.activeElement.id === 'library-btn' && !ownerLabel.textContent,
        'close could not recover from a failed first read')
      state.active = 'b'
      window.publish(state)
      check(!regressions.length, regressions.join(' | '))

      click('#manage-workspaces')
      await managerReady(() => find('#workspace-manager').open)
      const manager = find('#workspace-manager')
      check(manager?.open && manager.getBoundingClientRect().top >= 46, 'manager hidden or under caption')
      check(manager.scrollWidth <= manager.clientWidth, 'manager horizontal overflow')
      check(find('#manager-close').getBoundingClientRect().right <= innerWidth, 'manager close clipped')
      issued('manage', true)
      click('#manage-a')
      find('#edit-name').value = 'Studio'
      find('#edit-label').value = 'Desk'
      click('#colors [value="teal"]')
      find('#workspace-details').requestSubmit()
      await managerReady(() => find('#manager-message').textContent.length)
      check(commands.some(([cmd, arg]) => cmd === 'updateWorkspace' && arg.id === 'a'
        && arg.name === 'Studio' && arg.label === 'Desk' && arg.color === 'teal'), 'workspace edit')
      click('#manager-close')
      await managerReady(() => !manager.open)
      issued('manage', false)
      check(!manager.open && document.activeElement.id === 'manage-workspaces', 'manager focus return')
      check(find('#account-entry'), 'missing account setup entry')
      click('#account-entry')
      await managerReady(() => manager.open)
      check(document.activeElement.id === 'open-google', 'Google action should receive focus')
      check(!find('#google-step').hidden && !find('#chatgpt-step').hidden, 'setup steps hidden')
      check(find('#workspace-fields').hidden && find('.lifecycle').hidden, 'unrelated actions in setup')
      check(!commands.some(([cmd]) => cmd === 'openProvider'), 'automatic provider visit')
      find('#edit-label').value = 'Unsaved'
      click('#open-google')
      check(!commands.some(([cmd]) => cmd === 'openProvider'), 'unsaved label lost')
      find('#edit-label').value = ''
      click('#open-google')
      await managerReady(() => find('#manager-message').textContent.includes('Could not open'))
      check(manager.open, 'failed launch closed setup')
      allowLaunch = true
      click('#open-chatgpt')
      await managerReady(() => !manager.open)
      const launches = commands.filter(([cmd]) => cmd === 'openProvider').map(([, arg]) => arg)
      check(launches.length === 2 && launches[0].provider === 'google' && launches[1].provider === 'chatgpt'
        && launches.every(v => v.workspaceId === 'b' && Object.keys(v).length === 2), 'wrong launch payload')
      click('#account-tools')
      await managerReady(() => manager.open)
      click('#manage-a')
      check(find('#setup-toggle').hidden && find('#google-step').hidden, 'inactive setup allowed')
      click('#manager-close')
      await managerReady(() => !manager.open)
      check(document.activeElement.id === 'account-tools', 'setup lost focus')
      Object.assign(active, { name: 'Updated', color: 'teal' })
      state.workspaces[0].archived = true
      window.publish(structuredClone(state))
      check(!find('#workspace-a') && find('#workspace-label').textContent === 'Updated', 'stale workspace rail')
      click('#workspace-label')
      await managerReady(() => manager.open)
      check(find('#archive-workspace').disabled && find('#delete-workspace').disabled, 'last active guard')
      click('#manage-a')
      check(find('#archive-workspace').textContent === 'Restore', 'missing restore')
      check(find('#setup-toggle').hidden, 'archived workspace setup allowed')
      const remove = async result => {
        deleteResult = result
        click('#delete-workspace')
        await managerReady(() => find('#manager-message').textContent.length)
        return find('#manager-message').textContent
      }
      check((await remove('cancel')) === 'Deletion cancelled.', 'native cancel')
      check((await remove('disk-error')).includes('Deletion failed'), 'write failure was not reported')
      check(!find('#workspace-details').hidden, 'write failure removed intact workspace')
      check((await remove('pending')).includes('Retry deletion'), 'no pending deletion message')
      check(find('#workspace-details').hidden && find('#archive-workspace').hidden, 'pending deletion was usable')
      check(rendererErrors.length === 0, 'unexpected renderer errors: ' + rendererErrors.join('; '))
      document.body.dataset.result = 'pass'
    } catch (error) {
      document.body.dataset.result = error.message
    }
  })
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-renderer-'))
try {
  const src = path.join(__dirname, '../src')
  fs.cpSync(path.join(src, 'brand'), path.join(root, 'brand'), { recursive: true })
  for (const file of ['personalize.css', 'personalize.js', 'wallpaper.js', 'arrow.svg', 'style.css', 'browser-chrome.js', 'ui.js', 'landscape.js', 'manager.css', 'manager.js', 'library.css', 'library.js',
    'settings.css', 'settings.js', 'resources.css', 'resources.js', 'organizer.js', 'organizer.css']) {
    fs.copyFileSync(path.join(src, file), path.join(root, file))
  }
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8')
  const index = path.join(root, 'index.html')
  fs.writeFileSync(index, html.replace('<script src="browser-chrome.js">', '<script src="fixture.js"></script><script src="browser-chrome.js">'))
  for (const [width, height, reducedMotion = false] of [[1280, 820, true], [640, 420], [640, 820], [1280, 820]]) {
    fs.writeFileSync(path.join(root, 'fixture.js'), '(' + fixture.toString() + ')(' + reducedMotion + ')')
    const scenario = width + 'x' + height + (reducedMotion ? ' with OS reduced motion' : '')
    const dom = execFileSync(chrome, [
      '--headless', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + path.join(root, 'profile'), '--window-size=' + width + ',' + height,
      ...(reducedMotion ? ['--force-prefers-reduced-motion'] : []),
      '--dump-dom', pathToFileURL(index).href
    ], { windowsHide: true, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    assert.equal(dom.match(/data-result="([^"]*)"/)?.[1], 'pass', 'Renderer at ' + scenario)
    console.log('Passed renderer controls at ' + scenario)
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
