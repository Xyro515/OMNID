// Preview only in the trusted shell. The main process owns the saved settings.
function createSettings(call, openLibrary) {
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
  let saved = defaults;
  let draft, opener, busy;
  let lastClock;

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
    return draft && Object.keys(defaults).some(key => saved[key] !== draft[key]);
  }

  function preview() {
    paint(draft);
    saveButton.disabled = !dirty();
    notice();
    for (const canvas of dialog.querySelectorAll('canvas')) {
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

  function section(name) {
    for (const tab of tabs) {
      const selected = tab.dataset.panel === name;
      tab.setAttribute('aria-pressed', String(selected));
      $('panel-' + tab.dataset.panel).hidden = !selected;
      if (selected) $('settings-heading').textContent = tab.textContent;
    }
    $('settings-scroll').scrollTop = 0;
    preview();
  }

  async function open(name, button) {
    if (busy || !workspace || document.querySelector('dialog[open]')) return;
    busy = true;
    opener = button;
    try {
      if (!await call('manage', true)) throw Error();
      dialog.showModal();
      fill(saved);
      section(name);
      tabs.find(tab => tab.dataset.panel === name).focus();
    } catch {
      dialog.close();
      draft = undefined;
      await call('manage', false).catch(() => {});
      button.title = 'Settings unavailable. Try again.';
      button.focus();
    } finally {
      busy = false;
    }
  }

  async function close(commit = false) {
    if (busy || !dialog.open) return false;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    form.inert = true;
    let persisted = false;
    try {
      if (commit && dirty()) {
        if (!await call('setAppearance', draft)) throw Error();
        saved = { ...draft };
        persisted = true;
      }
      if (!await call('manage', false)) throw Error();
      dialog.close();
      draft = undefined;
      paint(saved);
      (opener?.offsetWidth ? opener : $('settings-btn')).focus();
      return true;
    } catch {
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
      if (dirty()) return notice('Save or cancel your changes before opening the library.');
      if (await close()) openLibrary(button.dataset.library, $('settings-btn'));
    };
  }
  form.onchange = ({ target }) => {
    if (busy || !draft || !Object.hasOwn(defaults, target.name)) return;
    draft[target.name] = target.type === 'checkbox' ? target.checked : target.value;
    preview();
  };
  form.onsubmit = event => { event.preventDefault(); close(true); };
  dialog.oncancel = event => { event.preventDefault(); close(); };
  $('settings-reset').onclick = () => {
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
  for (const canvas of dialog.querySelectorAll('canvas')) redraw.observe(canvas);
  return options => {
    saved = options || defaults;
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
