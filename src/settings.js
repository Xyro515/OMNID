// Preview only in the trusted shell. The main process owns the saved settings.
function createSettings(call) {
  const dialog = $('settings-dialog');
  const form = $('appearance-form');
  const saveButton = $('settings-save');
  const status = $('settings-message');
  const defaults = {
    theme: 'graphite', accent: 'rose', wallpaper: 'twilight', density: 'comfortable',
    clock: '24h', quickLinks: true, reduceMotion: false,
  };
  const themeNames = { graphite: 'Graphite', midnight: 'Midnight', plum: 'Plum' };
  const accentNames = { rose: 'Rose', violet: 'Violet', blue: 'Blue', teal: 'Teal', amber: 'Amber', lime: 'Lime' };
  const wallpapers = { twilight: 'Twilight', aurora: 'Aurora', orbit: 'Orbit', solid: 'Plain' };
  const tabs = [...$('settings-nav').querySelectorAll('button')];
  const search = $('settings-search');
  const tools = {
    workspaces: createWorkspaceManager(call, open, close),
    library: createLibraryDialog(call, open, close),
    resources: createResourceMonitor(call, open, close),
  };
  for (const tool of Object.values(tools)) dialog.append(tool.dialog);
  const terms = {
    appearance: 'shader dark colors mods packs exceptions music sounds keyboard mute cursor theme accent color density motion',
    newtab: 'speed dial links folder tiles shortcuts live gaming game hub search engine google duckduckgo bing video gif wallpaper background clock links new tab',
    workspaces: 'account setup label archive restore delete',
    library: 'history bookmarks downloads permissions camera microphone notifications location',
    privacy: 'shield protection private window blocker ads trackers panic profiles cleaner clear data',
    resources: 'monitor cpu memory ram suspend tabs',
    about: 'version updates installer',
  };
  let tool;
  let saved = defaults;
  let draft, opener, busy;
  let lastClock;
  setupGameHub(call);
  const personal = createPersonalization(call, pack => {
    if (pack) fill({ ...draft, ...pack });
    preview();
  }, notice);

  function choices(name, entries) {
    for (const [value, title] of Object.entries(entries)) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = name;
      input.value = value;
      input.setAttribute('aria-label', title);
      label.title = title;
      label.append(input);
      if (name === 'accent') {
        label.dataset.color = value;
      } else {
        const caption = document.createElement('span');
        caption.textContent = title;
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        if (name === 'theme') {
          const frame = document.createElement('div');
          frame.className = 'sample-window';
          frame.dataset.theme = value;
          frame.append(canvas);
          label.append(frame, caption);
        } else {
          canvas.dataset.scene = value;
          label.append(canvas, caption);
        }
      }
      label.append(icon('check'));
      $(name + '-choices').append(label);
    }
  }
  choices('theme', themeNames);
  choices('accent', accentNames);
  choices('wallpaper', wallpapers);

  function notice(message = '') {
    status.textContent = message;
  }

  function paint(options) {
    const root = document.documentElement;
    root.dataset.theme = options.theme;
    root.dataset.accent = options.accent;
    root.dataset.density = options.density;
    root.toggleAttribute('data-reduce-motion', options.reduceMotion);
    $('links').hidden = !options.quickLinks;
    $('clock').hidden = $('date').hidden = options.clock === 'hidden';
    if (lastClock !== options.clock) {
      lastClock = options.clock;
      root.dataset.clock = options.clock;
      updateTime();
    }
    const canvas = $('landscape');
    if (canvas.dataset.scene !== options.wallpaper) {
      canvas.dataset.scene = options.wallpaper;
      refreshLandscape();
    }
  }

  function dirty() {
    return draft && (personal.dirty() || Object.keys(defaults).some(key => saved[key] !== draft[key]));
  }

  function preview() {
    paint(draft);
    personal.paint();
    saveButton.disabled = !dirty();
    notice();
    for (const canvas of form.querySelectorAll('canvas')) {
      if (canvas.clientWidth) drawLandscape(canvas, canvas.dataset.scene || draft.wallpaper);
    }
    dialog.querySelector('.preview-links').hidden = !draft.quickLinks;
  }

  function fill(options) {
    draft = { ...options };
    for (const [name, value] of Object.entries(draft)) {
      const field = form.elements.namedItem(name);
      if (typeof value === 'boolean') field.checked = value;
      else field.value = value;
    }
  }

  const engine = $('settings-engine');
  for (const option of $('engine').options) engine.add(option.cloneNode(true));
  engine.onchange = async () => {
    engine.disabled = true;
    notice();
    try {
      if (!await call('searchEngine', engine.value)) throw Error();
    } catch {
      engine.value = $('engine').value;
      notice('Could not change the search engine. Try again.');
    } finally {
      engine.disabled = false;
    }
  };

  function filter() {
    const query = search.value.trim().toLowerCase();
    for (const tab of tabs) {
      tab.hidden = !(tab.textContent.toLowerCase() + ' ' + terms[tab.dataset.panel]).includes(query);
    }
    $('settings-empty').hidden = tabs.some(tab => !tab.hidden);
    $('settings-nav').classList.toggle('filtered', !!query);
  }

  function section(name, detail) {
    if (tool?.locked?.()) return;
    const nextTool = tools[name];
    if (tool !== nextTool && tool?.canLeave?.() === false) return;
    if (nextTool && dirty()) return notice('Save or cancel your appearance changes first.');
    const query = search.value.trim().toLowerCase();
    if (query && name === 'library') {
      detail ||= ['history', 'downloads', 'permissions'].find(key => key.includes(query));
      if (['camera', 'microphone', 'notifications', 'location'].includes(query)) detail = 'permissions';
    }
    search.value = '';
    filter();
    if (tool === tools.workspaces && tool === nextTool) return;
    tool?.leave();
    tool = nextTool;
    form.hidden = !!tool;
    if (name === 'newtab') engine.value = $('engine').value;
    if (name === 'privacy') loadPrivacy();
    else cancelReview();
    for (const tab of tabs) {
      const selected = tab.dataset.panel === name;
      tab.setAttribute('aria-pressed', String(selected));
      const panel = $('panel-' + tab.dataset.panel);
      if (panel) panel.hidden = !selected;
      if (selected) {
        $('settings-heading').textContent = tab.textContent;
        tab.focus();
      }
    }
    if (tool) {
      tool.enter(detail);
      return;
    }
    if (name === 'privacy' && query) {
      if ('profiles'.includes(query)) $('profiles').open = true;
      if ('cleaner'.includes(query) || query === 'clear data') $('cleaner').open = true;
    }
    $('settings-scroll').scrollTop = 0;
    personal.reveal(query);
    preview();
  }
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      tabs.find(tab => !tab.hidden)?.click();
    }
  };

  async function open(name, button, detail) {
    if (busy || !workspace || document.querySelector('dialog[open]')) return;
    busy = true;
    opener = button;
    try {
      if (!await call('manage', true)) throw Error();
      dialog.showModal();
      personal.begin();
      fill(saved);
      section(name, detail);
    } catch {
      tool?.leave();
      tool = undefined;
      dialog.close();
      draft = undefined;
      personal.end();
      await call('manage', false).catch(() => {});
      button.title = 'Settings unavailable. Try again.';
      button.focus();
    } finally {
      busy = false;
    }
  }

  async function close(commit = false) {
    if (busy || !dialog.open) return false;
    if (commit && personal.checking()) {
      notice('Wait for the wallpaper preview before saving.');
      return false;
    }
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    form.inert = true;
    let persisted = false;
    try {
      if (commit && dirty()) {
        if (personal.dirty()) {
          if (!await personal.save(draft)) {
            notice('Could not save. Check shortcut names, public URLs and disk space, then retry.');
            return false;
          }
        } else if (!await call('setAppearance', draft)) throw Error();
        saved = { ...draft };
        persisted = true;
      }
      if (!await call('manage', false)) throw Error();
      tool?.leave();
      tool = undefined;
      dialog.close();
      draft = undefined;
      personal.end();
      paint(saved);
      (opener?.offsetWidth ? opener : $('settings-btn')).focus();
      return true;
    } catch {
      if (tool) {
        tool.dialog.querySelector('[role=status]').textContent = 'Could not close Settings. Try again.';
      }
      notice(persisted || !commit ? 'Couldn’t close settings. Try again.' : 'Couldn’t save. Check disk space and try again.');
      return false;
    } finally {
      busy = false;
      form.inert = false;
      dialog.removeAttribute('aria-busy');
      if (dialog.open) {
        saveButton.disabled = !dirty();
        (saveButton.disabled ? $('settings-close') : saveButton).focus();
      }
    }
  }

  for (const tab of tabs) tab.onclick = () => { if (!busy) section(tab.dataset.panel); };
  for (const button of form.querySelectorAll('[data-library]')) {
    button.onclick = async () => {
      section('library', button.dataset.library);
    };
  }
  form.onchange = ({ target }) => {
    if (busy || !draft || !Object.hasOwn(defaults, target.name)) return;
    draft[target.name] = target.type === 'checkbox' ? target.checked : target.value;
    preview();
  };
  form.onsubmit = event => { event.preventDefault(); close(true); };
  let siteOrigin, privacyOwner, currentProfile, reviewToken, serial = 0;
  function cancelReview() {
    reviewToken = undefined;
    $('clean-review').hidden = true;
    $('clean-preview').hidden = false;
  }
  function loadPrivacy() {
    privacyOwner = workspace.id;
    $('privacy-owner').textContent = workspace.name;
    $('privacy-controls').disabled = true;
    $('profiles').open = $('cleaner').open = false;
    $('profile-name').value = '';
    cancelReview();
    request('privacy');
  }
  function profileSelection() {
    $('profile-switch').disabled = $('profile-select').value === currentProfile;
  }
  async function request(command, data = {}) {
    const owner = privacyOwner;
    const ticket = ++serial;
    const valid = () => ticket === serial && dialog.open && workspace.id === owner && !$('panel-privacy').hidden;
    notice();
    try {
      const result = await call(command, { workspaceId: owner, ...data });
      if (!valid()) return;
      if (!result) throw Error();
      if (command === 'privateWindow' || command === 'profileSwitch') return;
      if (command === 'cleanPreview') {
        reviewToken = result.token;
        const labels = { history: 'visits', permissions: 'site permissions', downloads: 'download records' };
        const counts = Object.entries(result.counts).map(([key, count]) => count + ' ' + labels[key]);
        $('clean-summary').textContent = workspace.name + ' · ' + $('clean-range').selectedOptions[0].text + ' · ' + counts.join(', ') + '. This cannot be undone.';
        $('clean-preview').hidden = true;
        $('clean-review').hidden = false;
        $('clean-cancel').focus();
        return;
      }
      if (command === 'cleanApply') {
        cancelReview();
        notice('Selected records cleared.');
        $('clean-preview').focus();
        return;
      }
      if (!result.profiles) throw Error();
      siteOrigin = result.site;
      currentProfile = result.current;
      const selected = result.profiles.find(p => p.id === currentProfile);
      $('privacy-owner').textContent = selected.name + '  /  ' + workspace.name;
      $('profile-select').replaceChildren(...result.profiles.map(p => new Option(p.name, p.id)));
      $('profile-select').value = command === 'profileAdd' ? result.profiles.at(-1).id : currentProfile;
      if (command === 'profileAdd') {
        $('profile-name').value = '';
        notice('Profile created. Switch when ready.');
      }
      profileSelection();
      $('shield-mode').value = result.mode || (result.enabled ? 'standard' : 'off');
      $('shield-updates').checked = !!result.updates;
      $('shield-total').textContent = (result.total || 0) + ' blocked in this workspace this session';
      $('allow-site').checked = result.excepted;
      $('allow-site').disabled = !result.site || !result.enabled;
      $('site-report').textContent = result.site ? result.site + ' · ' + result.count + ' blocked' : 'Visit a website first.';
      $('privacy-controls').disabled = false;
    } catch {
      if (!valid()) return;
      cancelReview();
      if (['shieldMode','shieldUpdates','allowSite'].includes(command)) $('privacy-controls').disabled = true;
      notice(command === 'profileAdd' ? 'Choose a unique profile name and check disk access.'
        : command === 'profileSwitch' ? 'Switch cancelled or unavailable. Finish downloads first.'
        : 'Could not complete this action. Reopen Privacy and try again.');
    }
  }
  $('shield-mode').onchange = event => request('shieldMode', { mode: event.target.value });
  $('shield-updates').onchange = event => request('shieldUpdates', { updates: event.target.checked });
  $('shield-btn').onclick = () => open('privacy', $('shield-btn'));
  $('allow-site').onchange = event => request('allowSite', { site: siteOrigin, allow: event.target.checked });
  $('private-window').onclick = () => request('privateWindow');
  $('profile-select').onchange = profileSelection;
  $('profile-switch').onclick = () => {
    if (dirty()) return notice('Save or cancel appearance changes before switching profiles.');
    request('profileSwitch', { id: $('profile-select').value });
  };
  $('profile-add').onclick = () => request('profileAdd', { name: $('profile-name').value.trim() });
  $('profile-name').onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); $('profile-add').click(); }
  };
  $('cleaner').onchange = () => {
    serial++;
    cancelReview();
    const permissions = $('cleaner').querySelector('[value=permissions]');
    permissions.disabled = $('clean-range').value !== 'all';
    if (permissions.disabled) permissions.checked = false;
  };
  $('clean-preview').onclick = () => {
    const categories = [...$('cleaner').querySelectorAll('input:checked')].map(field => field.value);
    if (!categories.length) return notice('Select a category first.');
    request('cleanPreview', { categories, range: $('clean-range').value });
  };
  $('clean-confirm').onclick = () => request('cleanApply', { token: reviewToken });
  $('clean-cancel').onclick = () => { cancelReview(); $('clean-preview').focus(); };
  dialog.oncancel = event => {
    event.preventDefault();
    if (tool) tool.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    else if (reviewToken && !$('panel-privacy').hidden && $('cleaner').open) $('clean-cancel').click();
    else close();
  };
  $('settings-reset').onclick = () => {
    personal.reset();
    fill(defaults);
    preview();
  };
  $('settings-cancel').onclick = $('settings-close').onclick = () => close();
  $('settings-btn').onclick = () => open('appearance', $('settings-btn'));
  $('customize').onclick = () => open('newtab', $('customize'));
  window.browser.onSettings($('settings-btn').onclick);
  const redraw = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (target.clientWidth && draft) drawLandscape(target, target.dataset.scene || draft.wallpaper);
    }
  });
  for (const canvas of form.querySelectorAll('canvas')) redraw.observe(canvas);
  return state => {
    personal.render(state);
    saved = state.appearance || defaults;
    if (!draft) paint(saved);
  };
}

function configureUpdates(build, command) {
  const button = $('update-install');
  const status = $('update-status');
  const queued = 'Update queued. Save your work and close all OMNID windows to install it.';
  $('about-version').textContent = 'OMNID ' + build.version + ' · Chromium ' + window.browser.engineVersion;
  status.textContent = build.queued ? queued : build.updates
    ? 'Choose a newer, signed OMNID installer (.msi) on this PC.'
    : 'Updates are disabled in development and unsigned builds.';
  button.disabled = !build.updates || build.queued;
  button.onclick = async () => {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    status.textContent = 'Waiting for a verified installer…';
    let result;
    try {
      result = await command('chooseUpdate');
    } catch {
      result = 'unavailable';
    }
    status.textContent = result === 'queued' ? queued : result === 'cancelled'
      ? 'Update cancelled.' : 'Could not verify this update. Choose a newer, signed OMNID x64 installer.';
    button.removeAttribute('aria-busy');
    button.disabled = result === 'queued';
    if (!button.disabled && button.offsetWidth && document.activeElement === document.body) button.focus();
  };
}
