// Private chrome never loads this module or receives workspace tiles.
function createPersonalization(call, changed, notice) {
  const defaults = { tiles: null, live: false, keys: false, effects: false, muted: false,
    cursor: 'system', dark: false, shader: 'none', exceptions: [], gaming: false };
  const links = $('links');
  const original = [...links.children];
  const initial = original.map(el => ({ name: el.textContent.trim(), url: el.dataset.url, folder: '' }));
  const controls = [...document.querySelectorAll('[data-option]')];
  const root = document.documentElement;
  const player = $('player');
  let saved = defaults, draft, owner, site, sound, displayed, selectedTab, track;
  const active = () => draft || saved;
  const wallpaper = setupWallpaper(call, () => active().live, (enable = true) => {
    if (enable) {
      draft.live = true;
      document.querySelector('[data-option=live]').checked = true;
    }
    changed();
  });

  function action(label, text, fn) {
    const el = document.createElement('button');
    el.type = 'button';
    el.title = label;
    el.setAttribute('aria-label', label);
    el.textContent = text;
    el.onclick = fn;
    return el;
  }

  function displayTiles(tiles, folder = '') {
    links.replaceChildren();
    links.scrollLeft = 0;
    if (!tiles) return links.append(...original);
    if (folder) links.append(action('Back to Speed Dial', '← All', () => {
      displayTiles(tiles);
      [...links.children].find(el => el.title === 'Folder · ' + folder)?.focus();
    }));
    const seen = new Set();
    for (const item of tiles) {
      if (folder && item.folder !== folder) continue;
      const group = !folder && item.folder;
      if (group && seen.has(group)) continue;
      if (group) seen.add(group);
      const name = group || item.name;
      const tile = action(group ? 'Folder · ' + name : name, '', () => {
        if (!group) return call('navigate', item.url);
        displayTiles(tiles, group);
        links.firstElementChild.focus();
      });
      const mark = document.createElement('span');
      const caption = document.createElement('strong');
      caption.textContent = name;
      const stock = initial.findIndex(entry => entry.url === item.url);
      if (group) mark.append(icon('folder'));
      else if (stock >= 0) mark.append(original[stock].firstElementChild.firstElementChild.cloneNode(true));
      else mark.textContent = Array.from(name)[0]?.toUpperCase() ?? '';
      tile.append(mark, caption);
      links.append(tile);
    }
    if (!tiles.length) links.append(action('Customize Speed Dial', '+ Add', () => $('customize').click()));
  }

  function paint() {
    const value = active();
    root.dataset.cursor = value.cursor;
    root.toggleAttribute('data-live', value.live);
    wallpaper.refresh();
    player.muted = value.muted;
    $('gaming-open').hidden = !value.gaming;
    const signature = JSON.stringify(value.tiles);
    if (signature !== displayed) {
      displayed = signature;
      displayTiles(value.tiles);
    }
  }

  function editTiles(focus) {
    const rows = $('tile-rows');
    rows.replaceChildren();
    const tiles = draft.tiles || initial;
    $('add-tile').disabled = tiles.length >= 40;
    function modify(fn, next) {
      draft.tiles ||= structuredClone(initial);
      fn(draft.tiles);
      editTiles(next);
      changed();
    }
    tiles.forEach((tile, index) => {
      const row = document.createElement('div');
      for (const [field, label, max] of [['name','Name',40], ['url','https://example.org',2048], ['folder','Folder (optional)',32]]) {
        const input = document.createElement('input');
        input.value = tile[field];
        input.placeholder = label;
        input.setAttribute('aria-label', field + ' for shortcut ' + (index + 1));
        input.maxLength = max;
        input.autocomplete = 'off';
        input.oninput = () => {
          draft.tiles ||= structuredClone(initial);
          draft.tiles[index][field] = input.value;
          changed();
        };
        row.append(input);
      }
      for (const [step, arrow] of [[-1,'↑'],[1,'↓']]) {
        const target = index + step;
        const move = action('Move ' + (index + 1) + (step < 0 ? ' up' : ' down'), arrow,
          () => modify(items => items.splice(target, 0, ...items.splice(index, 1)), target));
        move.disabled = target < 0 || target >= tiles.length;
        row.append(move);
      }
      row.append(action('Remove shortcut ' + (index + 1), '×',
        () => modify(items => items.splice(index, 1), Math.max(0, index - 1))));
      rows.append(row);
    });
    if (focus !== undefined) (rows.children[focus]?.firstElementChild || $('add-tile')).focus();
    $('add-tile').onclick = () => modify(items => items.push({name:'',url:'',folder:''}), tiles.length);
    $('restore-tiles').onclick = () => { draft.tiles = null; editTiles(); changed(); };
  }

  function exceptions() {
    $('original-site').textContent = site || 'Open a website first.';
    $('original-colors').disabled = !site;
    $('original-colors').checked = draft.exceptions.includes(site);
    $('site-exceptions').replaceChildren(...draft.exceptions.map(origin =>
      action('Remove exception for ' + origin, origin + ' ×', () => {
        draft.exceptions = draft.exceptions.filter(item => item !== origin);
        exceptions();
        changed();
      })));
  }
  $('original-colors').onchange = event => {
    if (event.target.checked) draft.exceptions.push(site);
    else draft.exceptions = draft.exceptions.filter(item => item !== site);
    exceptions();
    changed();
  };
  function fill(value) {
    draft = structuredClone(value);
    for (const el of controls) {
      const key = el.type === 'checkbox' ? 'checked' : 'value';
      el[key] = draft[el.dataset.option];
      el.onchange = () => { draft[el.dataset.option] = el[key]; changed(); };
    }
    exceptions();
    editTiles();
  }
  $('packs').onclick = event => {
    const pack = event.target.dataset.pack;
    if (!pack) return;
    const reset = pack === 'reset';
    const night = pack === 'midnight';
    draft.dark = night;
    draft.shader = pack === 'plum' ? 'warm' : 'none';
    draft.cursor = reset ? 'system' : night ? 'pointer' : 'cross';
    fill(draft);
    changed({ theme: reset ? 'graphite' : pack, accent: reset ? 'rose' : night ? 'blue' : 'amber' });
  };

  // Single tactile ticks, never record text or observe web page input.
  function tick(type) {
    const options = active();
    if (options.muted || !options[type]) return;
    sound ||= new AudioContext();
    if (sound.state === 'suspended') sound.resume().catch(() => {});
    const pulse = sound.createOscillator();
    const gain = sound.createGain();
    const t = sound.currentTime;
    pulse.frequency.value = type === 'keys' ? 640 : 920;
    gain.gain.setValueAtTime(.035, t);
    gain.gain.exponentialRampToValueAtTime(.0001, t + .045);
    pulse.connect(gain).connect(sound.destination);
    pulse.start(t);
    pulse.stop(t + .05);
  }
  document.addEventListener('keydown', event => {
    if (event.isTrusted && !event.repeat && event.key.length === 1 && event.target.matches('input:not([type=password])')) tick('keys');
  });
  document.addEventListener('click', event => {
    if (event.isTrusted && event.target.closest('button')) tick('effects');
  });
  function clearTrack() {
    player.pause();
    player.removeAttribute('src');
    player.load();
    if (track) URL.revokeObjectURL(track);
    track = undefined;
    $('music-file').value = '';
  }
  $('music-clear').onclick = clearTrack;
  player.volume = .25;
  player.onvolumechange = () => {
    if (active().muted && !player.muted) player.muted = true;
  };
  player.onerror = () => { if (track) { clearTrack(); notice('Cannot play this audio file.'); } };
  $('music-file').onchange = event => {
    const file = event.target.files[0];
    if (!file) return;
    if (!['audio/mpeg','audio/wav','audio/x-wav','audio/ogg'].includes(file.type) || file.size > 25 * 1024 * 1024) {
      event.target.value = '';
      return notice('Choose an MP3, WAV or Ogg file up to 25 MB.');
    }
    clearTrack();
    const source = URL.createObjectURL(file);
    player.src = track = source;
    player.play().catch(() => {
      if (track === source) notice('Press Play to start the track.');
    });
  };
  function visibility() {
    root.toggleAttribute('data-paused', $('home').hidden);
    root.toggleAttribute('data-inactive', document.hidden);
  }
  document.addEventListener('visibilitychange', visibility);
  new MutationObserver(visibility).observe($('home'), { attributes:true, attributeFilter:['hidden'] });
  return {
    paint,
    render(state) {
      const changedOwner = owner !== state.active;
      if (changedOwner) {
        if (track) clearTrack();
        owner = state.active;
        wallpaper.load(owner);
        displayed = undefined;
        $('game-hub').dispatchEvent(new Event('workspacechange'));
      }
      root.toggleAttribute('data-battery', !!state.onBattery);
      saved = state.personalization || defaults;
      if (selectedTab !== current.id) {
        selectedTab = current.id;
        displayed = undefined;
        $('game-hub').close();
      }
      if (changedOwner && draft) {
        fill(saved);
        site = /^https?:/.test(current.url) ? new URL(current.url).origin : '';
        exceptions();
        document.querySelectorAll('.owner-note').forEach(el => el.textContent = 'Workspace · ' + workspace.name);
        paint();
      } else if (!draft) paint();
    },
    begin() {
      site = /^https?:/.test(current.url) ? new URL(current.url).origin : '';
      document.querySelectorAll('.owner-note').forEach(el => el.textContent = 'Workspace · ' + workspace.name);
      fill(saved);
    },
    reveal(query) {
      for (const [id, terms] of [['visuals','shader dark colors packs mods exceptions'],['sound','keyboard sounds music mute cursor'],['dial-editor','speed dial folder tiles shortcuts']]) {
        const el = $(id);
        el.open = !!query && terms.includes(query);
        if (el.open && el.offsetWidth) el.scrollIntoView({block:'nearest'});
      }
    },
    checking: wallpaper.checking,
    dirty: () => !!draft && (wallpaper.dirty() || JSON.stringify(saved) !== JSON.stringify(draft)),
    reset() {
      wallpaper.reset();
      fill({ ...defaults, tiles: draft.tiles });
      clearTrack();
    },
    async save(appearance) {
      const workspaceId = owner;
      const result = await call('personalize', { workspaceId, value: draft, appearance, ...wallpaper.change() });
      if (!result || owner !== workspaceId) return false;
      wallpaper.commit();
      saved = result;
      draft = structuredClone(saved);
      return true;
    },
    end() { draft = undefined; wallpaper.cancel(); paint(); },
  };
}

function setupGameHub(call) {
  const dialog = $('game-hub');
  const board = $('game-board');
  let lights, moves;
  function flip(index) {
    for (let i = 0; i < 9; i++) {
      const distance = Math.abs(i % 3 - index % 3) + Math.abs(Math.floor(i / 3) - Math.floor(index / 3));
      if (distance <= 1) lights[i] = !lights[i];
    }
  }
  function draw() {
    const solved = !lights.some(Boolean);
    Array.from(board.children).forEach((tile, i) => {
      tile.setAttribute('aria-pressed', String(lights[i]));
      tile.textContent = lights[i] ? '●' : '○';
    });
    $('game-score').textContent = (solved ? 'Solved! ' : '') + moves + (moves === 1 ? ' move' : ' moves');
  }
  function reset() {
    lights = Array(9).fill(false);
    moves = 0;
    // Reversible moves from the solved board always produce a solvable puzzle.
    for (let i = 0; i < 9; i++) if (Math.random() < .5) flip(i);
    if (!lights.some(Boolean)) flip(4);
    draw();
  }
  for (let i = 0; i < 9; i++) {
    board.append(button('light-' + i, 'Light ' + (i + 1), () => {
      if (!lights.some(Boolean)) return;
      flip(i);
      moves++;
      draw();
    }));
  }
  $('game-reset').onclick = reset;
  dialog.addEventListener('workspacechange', () => {
    dialog.close();
    if (lights) reset();
  });
  $('gaming-open').onclick = () => {
    if (!lights) reset();
    dialog.showModal();
  };
  $('gaming-close').onclick = () => dialog.close();
  $('game-collections').onclick = event => {
    const link = event.target.closest('[data-url]');
    if (!link) return;
    dialog.close();
    call('navigate', link.dataset.url);
  };
}
