function siteIcon(tab, fallback) {
  if (tab.error) return icon('warning');
  if (tab.favicon?.byteLength !== 4096) return icon(tab.suspended ? 'moon' : fallback);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(tab.favicon), 32, 32), 0, 0);
  return canvas;
}

function createOrganizer() {
  const modal = $('organizer');
  const search = $('tab-search');
  const results = $('org-results');
  const trigger = $('organize-tabs');
  const divider = $('divider');
  let pair, owner, target, busy, cursor, choices, editState, signature;
  const tones = ['rose', 'violet', 'blue', 'teal', 'amber'];
  const emoji = ['', '⭐', '🔥', '💡', '🎮', '🎵', '📚', '💼', '🛒', '💜', '🚀', '✅'];
  $('org-color').replaceChildren(...tones.map(t => new Option(t[0].toUpperCase() + t.slice(1), t)));
  $('org-emoji').replaceChildren(...emoji.map(e => new Option(e || 'None', e)));

  function tools(id) {
    target = id;
    const tab = workspace.tabs.find(t => t.id === id);
    $('org-tools').hidden = !tab;
    if (!tab) {
      editState = undefined;
      return;
    }
    const groups = workspace.groups || [];
    const group = groups.find(g => g.tabIds.includes(id));
    $('org-selected').textContent = (tab.pinned ? 'Pinned · ' : '') + (tab.title || tab.url);
    $('org-emoji').value = workspace.emoji?.[id] || '';
    const menu = $('org-group');
    menu.replaceChildren(new Option('No group', ''), ...groups.map(g => new Option(g.name, g.id)));
    menu.value = group?.id || '';
    menu.disabled = !!tab.pinned;
    menu.onchange = () => change(menu.value ? { action: 'add', id, groupId: menu.value } : { action: 'remove', id });
    $('org-emoji').onchange = event => change({ action: 'emoji', id, value: event.target.value });
    $('org-form').hidden = !!tab.pinned;
    const name = $('org-name');
    const color = $('org-color');
    const editingSameGroup = editState?.id === id && editState.groupId === group?.id && editState.pinned === tab.pinned;
    const next = { id, groupId: group?.id, pinned: tab.pinned, name: group?.name || '', color: group?.color || 'violet' };
    if (!editingSameGroup || name.value === editState.name) name.value = next.name;
    if (!editingSameGroup || color.value === editState.color) color.value = next.color;
    editState = next;
    $('org-save').textContent = group ? 'Save group' : 'Create group';
    $('org-form').onsubmit = event => {
      event.preventDefault();
      change({ action: group ? 'edit' : 'create', id: group?.id || id,
        name: $('org-name').value.trim(), color: $('org-color').value });
    };
    $('org-actions').hidden = !group;
    if (group) {
      $('org-earlier').disabled = workspace.tabs.find(t => !t.pinned)?.id === group.tabIds[0];
      $('org-later').disabled = workspace.tabs.at(-1).id === group.tabIds.at(-1);
      $('org-earlier').onclick = () => change({ action: 'shift', id: group.id, delta: -1 });
      $('org-later').onclick = () => change({ action: 'shift', id: group.id, delta: 1 });
      $('org-collapse').textContent = group.collapsed ? 'Expand' : 'Collapse';
      $('org-collapse').onclick = () => change({ action: 'collapse', id: group.id });
      $('org-ungroup').onclick = () => change({ action: 'ungroup', id: group.id });
    }
    const split = $('org-split');
    split.textContent = pair ? 'End split' : 'Split with active';
    split.disabled = !pair && (id === current.id || [tab, current].some(t => t.error || t.url === 'about:blank'));
    split.title = split.disabled ? 'Select another open web page to pair with the active page' : '';
    split.onclick = () => change({ id: pair ? null : id }, 'split', true);
    for (const row of results.children) row.classList.toggle('editing', row.dataset.id === id);
  }

  function draw(id) {
    const query = search.value.trim().toLowerCase();
    choices = workspace.tabs.filter(t => [t.title, t.url].some(s => s?.toLowerCase().includes(query)));
    cursor = Math.max(0, choices.findIndex(t => t.id === id));
    const focused = results.contains(document.activeElement) ? document.activeElement.id : '';
    results.replaceChildren();
    $('org-layout').textContent = workspace.vertical ? 'Horizontal tabs' : 'Vertical tabs';
    for (const tab of choices) {
      const row = document.createElement('div');
      row.dataset.id = tab.id;
      const title = tab.title || tab.url;
      const pick = button('open-' + tab.id, 'Open ' + title, () => select(tab.id));
      const text = document.createElement('span');
      text.textContent = (workspace.emoji?.[tab.id] || '') + ' ' + title;
      const host = document.createElement('small');
      host.textContent = tab.url === 'about:blank' ? 'New tab' : new URL(tab.url).host;
      pick.append(siteIcon(tab, tab.pinned ? 'pin' : tab.url === 'about:blank' ? 'brand' : 'globe'), text, host);
      const edit = button('edit-tab-' + tab.id, 'Organize ' + title, () => {
        cursor = choices.indexOf(tab);
        tools(tab.id);
        $('org-emoji').focus();
      });
      edit.textContent = 'Organize';
      row.append(pick, edit);
      results.append(row);
    }
    if (!choices.length) results.textContent = 'No tabs match in this workspace.';
    tools(choices[cursor]?.id);
    if (focused) ($(focused) || search).focus({ preventScroll: true });
    results.children[cursor]?.scrollIntoView({ block: 'nearest' });
  }

  async function change(arg, command = 'organize', dismiss = false) {
    if (busy || workspace.id !== owner) return;
    busy = true;
    $('org-status').textContent = '';
    try {
      if (!await call(command, { ...arg, workspaceId: owner })) throw Error();
      const state = await call('get');
      if (state.active !== owner) throw Error();
      render(state);
    } catch {
      $('org-status').textContent = 'Could not apply this change. Check the tab and try again.';
      return;
    } finally { busy = false; }
    if (dismiss) await close();
  }

  async function select(id) {
    if (workspace.id === owner && await call('select', id)) await close();
    else $('org-status').textContent = 'That tab is unavailable. Search again.';
  }
  async function open() {
    if (busy || document.querySelector('dialog[open]')) return;
    busy = true;
    owner = workspace.id;
    try {
      if (!await call('manage', true) || workspace.id !== owner) throw Error();
      $('org-owner').textContent = workspace.name;
      $('org-status').textContent = '';
      search.value = '';
      modal.showModal();
      refresh(current.id);
      search.focus();
    } catch {
      modal.close();
      await call('manage', false);
    } finally { busy = false; }
  }
  async function close() {
    if (busy || !modal.open) return;
    modal.close();
    results.replaceChildren();
    choices = [];
    editState = signature = undefined;
    await call('manage', false);
    trigger.focus();
  }
  $('org-layout').onclick = () => change({ action: 'vertical', value: !workspace.vertical });
  $('org-close').onclick = close;
  modal.oncancel = e => { e.preventDefault(); close(); };
  search.oninput = () => draw(target);
  search.onkeydown = event => {
    if (!choices.length) return;
    if (event.key === 'Enter') { event.preventDefault(); select(choices[cursor].id); }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      cursor = (cursor + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
      tools(choices[cursor].id);
      results.children[cursor].scrollIntoView({ block: 'nearest' });
    }
  };
  trigger.onclick = open;
  window.browser.onOrganizer(open);
  const resize = value => call('split', { workspaceId: workspace.id, ratio: Math.max(25, Math.min(75, Math.round(value))) });
  divider.onpointerdown = event => divider.setPointerCapture(event.pointerId);
  divider.onpointermove = event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const left = document.querySelector('main').getBoundingClientRect().left;
    resize(100 * (event.clientX - left - 6) / (innerWidth - left - 12));
  };
  divider.onkeydown = event => {
    if (pair && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      resize(pair.ratio + (event.key === 'ArrowLeft' ? -5 : 5));
    }
  };
  $('end-split').onclick = () => call('split', { workspaceId: workspace.id, id: null });
  function refresh(id) {
    const next = JSON.stringify([current.id, !!pair, workspace.vertical, workspace.groups, workspace.emoji,
      workspace.tabs.map(t => [t.id, t.title, t.url, t.pinned, t.error, t.suspended, t.iconRevision])]);
    if (next === signature) return;
    signature = next;
    draw(id);
  }
  return state => {
    pair = state.split;
    document.documentElement.toggleAttribute('data-vertical', !!workspace.vertical);
    list.setAttribute('aria-orientation', workspace.vertical ? 'vertical' : 'horizontal');
    divider.hidden = $('end-split').hidden = !pair;
    if (pair) {
      divider.setAttribute('aria-valuenow', pair.ratio);
      divider.style.setProperty('--ratio', pair.ratio / 100);
    }
    if (modal.open) {
      if (workspace.id !== owner) close();
      else refresh(target);
    }
  };
}
