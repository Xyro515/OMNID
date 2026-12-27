const $ = id => document.getElementById(id);
const address = $('address');
const nav = $('nav');
const list = $('tab-list');
let current;
let workspace;
function icon(name) {
  if (name === 'brand') {
    const mark = document.createElement('img');
    mark.src = 'brand/omnid-mark.png';
    mark.alt = '';
    mark.draggable = false;
    return mark;
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function button(id, label, action) {
  const element = document.createElement('button');
  element.id = id;
  element.type = 'button';
  element.title = label;
  element.setAttribute('aria-label', label);
  element.onclick = action;
  return element;
}

function siteIcon(tab, fallback) {
  if (tab.error) return icon('warning');
  if (tab.favicon?.byteLength !== 4096) return icon(tab.suspended ? 'moon' : fallback);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(tab.favicon), 32, 32), 0, 0);
  return canvas;
}

function tabItem(tab) {
  const item = document.createElement('div');
  item.className = 'tab';
  item.dataset.id = tab.id;
  item.draggable = !window.privateBrowsing;
  item.setAttribute('role', 'presentation');
  const choose = button('tab-' + tab.id, tab.title, () => call('select', tab.id));
  choose.className = 'choose';
  choose.setAttribute('role', 'tab');
  choose.onkeydown = event => {
    const tabs = workspace.tabs.filter(t => !$('tab-' + t.id).parentElement.hidden);
    const i = tabs.findIndex(t => t.id === tab.id);
    const positions = {
      ArrowUp: (i + tabs.length - 1) % tabs.length,
      ArrowDown: (i + 1) % tabs.length,
      ArrowLeft: (i + tabs.length - 1) % tabs.length,
      ArrowRight: (i + 1) % tabs.length,
      Home: 0, End: tabs.length - 1,
    };
    if (event.key === 'F10' && event.shiftKey) {
      event.preventDefault();
      openMenu(tab.id);
    } else if (Object.hasOwn(positions, event.key) && !event.altKey && !event.ctrlKey) {
      event.preventDefault();
      const next = tabs[positions[event.key]].id;
      $('tab-' + next).focus();
      call('select', next);
    }
  };
  const close = button('close-' + tab.id, 'Close tab', () => call('close', tab.id));
  close.className = 'close';
  close.append(icon('cross'));
  close.draggable = false;
  item.oncontextmenu = event => {
    event.preventDefault();
    openMenu(tab.id);
  };
  item.onauxclick = event => {
    if (event.button === 1) call('close', tab.id);
  };
  item.append(choose, close);
  return item;
}

const recoveryMessages = {
  interrupted: {
    title: 'OMNID closed unexpectedly',
    reason: 'Your tabs are back. This page is paused in case it caused the interruption.',
    action: 'Restore tab',
  },
  crashed: {
    title: 'This tab stopped responding',
    reason: 'The page closed unexpectedly. Unsaved changes on this page may be lost.',
    action: 'Reload tab',
  },
};

function renderTabs(changed) {
  const focused = list.contains(document.activeElement) && document.activeElement.id;
  const selectedIndex = workspace.tabs.findIndex(t => t.id === current.id);
  const moved = list.querySelectorAll('.tab')[selectedIndex]?.dataset.id !== current.id;
  const memberships = new Map();
  for (const group of workspace.groups || []) {
    for (const id of group.tabIds) memberships.set(id, group);
  }
  let position = 0;
  const headers = new Map([...list.querySelectorAll('.island')].map(el => [el.dataset.key, el]));
  const keep = new Set(workspace.tabs.map(t => t.id));
  for (const child of [...list.children]) {
    if (child.classList.contains('tab') && !keep.has(child.dataset.id)) child.remove();
  }
  workspace.tabs.forEach((tab, i) => {
    const item = $('tab-' + tab.id)?.parentElement || tabItem(tab);
    const group = memberships.get(tab.id);
    if (group?.tabIds[0] === tab.id) {
      const header = headers.get(group.id) || button('group-' + group.id, group.name, () =>
        call('organize', { workspaceId: workspace.id, action: 'collapse', id: group.id }));
      headers.delete(group.id);
      header.dataset.key = group.id;
      header.className = 'island';
      header.dataset.group = group.color;
      header.setAttribute('aria-expanded', String(!group.collapsed));
      header.title = group.name;
      header.setAttribute('aria-label', group.name + ', ' + group.tabIds.length + ' tabs');
      const caption = document.createElement('span');
      caption.textContent = (group.collapsed ? '▸ ' : '▾ ') + group.name + ' · ' + group.tabIds.length;
      header.replaceChildren(caption);
      if (list.children[position] !== header) list.insertBefore(header, list.children[position] || null);
      position++;
    }
    if (group) item.dataset.group = group.color;
    else delete item.dataset.group;
    item.hidden = !!group?.collapsed && tab.id !== current.id;
    if (list.children[position] !== item) list.insertBefore(item, list.children[position] || null);
    position++;
    const [choice, close] = item.children;
    const selected = tab.id === current.id;
    item.classList.toggle('active', selected);
    item.classList.toggle('pinned', !!tab.pinned);
    choice.tabIndex = selected ? 0 : -1;
    choice.setAttribute('aria-selected', String(selected));
    const badge = workspace.emoji?.[tab.id];
    const title = (badge ? badge + ' ' : '') + (tab.url === 'about:blank' ? 'New tab' : tab.title || tab.url);
    const mark = tab.error ? 'warning' : tab.suspended ? 'moon' : tab.pinned ? 'pin' : tab.url === 'about:blank' ? 'brand' : 'globe';
    const action = recoveryMessages[tab.error]?.action;
    const label = (tab.suspended ? 'Suspended · ' : '') + (tab.pinned ? 'Pinned · ' : '') + title + (action ? ' · ' + action : '');
    if (choice.iconRevision !== tab.iconRevision || !choice.firstChild || choice.title !== label || choice.dataset.mark !== mark) {
      choice.iconRevision = tab.iconRevision;
      choice.title = label;
      choice.setAttribute('aria-label', label);
      choice.dataset.mark = mark;
      const text = document.createElement('span');
      const logo = siteIcon(tab, mark);
      text.textContent = tab.pinned ? badge || (logo.localName === 'canvas' ? '' : Array.from(title)[0].toUpperCase()) : title;
      choice.replaceChildren(logo, text);
    }
    choice.setAttribute('aria-busy', String(!!tab.loading));
    close.hidden = !!tab.pinned;
    close.setAttribute('aria-label', 'Close ' + title);
  });
  for (const header of headers.values()) header.remove();
  const active = $('tab-' + current.id);
  if (focused && (!$(focused) || $(focused).hidden || !list.contains(document.activeElement))) active.focus();
  if (changed || moved) active.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

list.addEventListener('wheel', event => {
  if (list.scrollWidth <= list.clientWidth || !event.deltaY) return;
  event.preventDefault();
  list.scrollLeft += event.deltaY;
}, { passive: false });

let displayedAddress;
function showAddress() {
  address.value = current.url === 'about:blank' ? '' : current.url;
  displayedAddress = address.value;
  address.parentElement.classList.remove('invalid');
  address.removeAttribute('aria-invalid');
}

function renderNavigation(tab, switched, state) {
  renderTabs(switched);
  // A native page can have focus while the shell still remembers the address input.
  if (switched || document.activeElement !== address ||
      (!document.hasFocus() && address.value === displayedAddress)) showAddress();
  $('back').disabled = !tab.canGoBack;
  $('forward').disabled = !tab.canGoForward;
  nav.classList.toggle('loading', !!tab.loading);
  const reload = $('reload');
  reload.title = tab.loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
  reload.setAttribute('aria-label', tab.loading ? 'Stop' : 'Reload');
  reload.querySelector('use').setAttribute('href', tab.loading ? '#cross' : '#refresh');
  const blank = tab.url === 'about:blank';
  if ($('star-tab')) $('star-tab').disabled = blank || !!tab.loading || !!tab.error;
  const mark = tab.error ? 'warning' : blank ? 'search' : tab.url.startsWith('https:') ? 'lock' : 'globe';
  $('site-icon').querySelector('use').setAttribute('href', '#' + mark);
  const enteringFailure = switched || $('failure').hidden;
  $('home').hidden = !blank || !!tab.error;
  $('failure').hidden = !tab.error;
  if (tab.error) {
    const recovery = recoveryMessages[tab.error];
    $('failure-title').textContent = recovery?.title ?? 'Page couldn’t load';
    $('retry').textContent = recovery?.action ?? 'Try again';
    $('return').hidden = !!recovery;
    $('return').disabled = !tab.canGoBack;
    $('reason').textContent = recovery?.reason ?? (tab.error === 'certificate'
      ? 'The secure connection failed. Check the website address and certificate.'
      : 'Check the address and your internet connection, then try again.');
    if (recovery && enteringFailure && document.activeElement === document.body) $('retry').focus();
  }
  const engine = $('engine');
  engine.value = state.searchEngine || 'google';
  const google = engine.value === 'google';
  document.querySelector('.engine-logo').toggleAttribute('hidden', !google);
  $('engine-name').hidden = google;
  $('engine-name').textContent = engine.selectedOptions[0].textContent;
  $('engine-picker').title = 'Search with ' + engine.selectedOptions[0].textContent;
}

async function navigate(input) {
  const value = input.value.trim();
  if (!value) return;
  const id = current.id;
  const accepted = await call('navigate', value);
  if (id !== current.id || input.value.trim() !== value) return;
  if (accepted) {
    input.blur();
  } else {
    input.focus();
    input.select();
    input.setAttribute('aria-invalid', 'true');
    input.parentElement.classList.add('invalid');
  }
}

function bindLinkDrops() {
  const strip = $('tabs');
  const plus = $('new-tab');
  strip.addEventListener('dragover', event => {
    const { types } = event.dataTransfer;
    if (types.includes('application/x-identity-tab') || types.includes('Files') ||
        !(types.includes('text/uri-list') || types.includes('text/plain'))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    plus.classList.add('link-drop');
  });
  strip.addEventListener('dragleave', event => {
    if (!strip.contains(event.relatedTarget)) plus.classList.remove('link-drop');
  });
  strip.addEventListener('drop', event => {
    plus.classList.remove('link-drop');
    const data = event.dataTransfer;
    if (data.types.includes('application/x-identity-tab')) return;
    event.preventDefault();
    if (!current || data.types.includes('Files')) return;
    const uri = data.getData('text/uri-list').split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'));
    const url = (uri || data.getData('text/plain')).trim();
    if (/^https?:\/\/\S+$/i.test(url)) call('dropLink', { tabId: current.id, url });
  });
}

function bindNavigation() {
  bindLinkDrops();
  for (const id of ['back', 'forward']) $(id).onclick = () => call(id);
  $('reload').onclick = () => call(current.loading ? 'stop' : 'reload');

  $('return').onclick = () => call('back');
  $('retry').onclick = () => call('reload');
  $('engine').onchange = async event => {
    if (!await call('searchEngine', event.target.value)) render(await call('get'));
  };
  $('links').onclick = event => {
    const choice = event.target.closest('button[data-url]');
    if (choice) call('navigate', choice.dataset.url);
  };

  $('new-tab').onclick = async () => {
    if (await call('tab')) focusAddress();
  };
  for (const input of [address, $('query')]) {
    input.form.onsubmit = event => {
      event.preventDefault();
      navigate(input);
    };
    input.oninput = () => {
      input.parentElement.classList.remove('invalid');
      input.removeAttribute('aria-invalid');
    };
    input.onkeydown = event => {
      if (event.key === 'Escape') {
        if (input === address) showAddress();
        else input.value = '';
        input.blur();
      }
    };
  }
}

let timeTimer;
function updateTime() {
  clearTimeout(timeTimer);
  const now = new Date();
  const twelve = document.documentElement.dataset.clock === '12h';
  const clock = $('clock');
  clock.textContent = now.toLocaleTimeString(twelve ? 'en-US' : 'en-GB', {
    hour: twelve ? 'numeric' : '2-digit', minute: '2-digit',
  });
  if ($('preview-time')) $('preview-time').textContent = clock.hidden ? '' : clock.textContent;
  $('date').textContent = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  timeTimer = setTimeout(updateTime, 60000 - (Date.now() % 60000));
}
updateTime();
