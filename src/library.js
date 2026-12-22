function createLibraryDialog(call) {
  const dialog = $('library-dialog');
  const nav = $('library-nav');
  const list = $('library-items');
  const scroll = $('library-scroll');
  const status = $('library-status');
  const confirm = $('clear-confirm');
  const ownerLabel = $('library-workspace');
  const bookmarkForm = $('add-bookmark');
  const permissionForm = $('site-settings');
  const folder = $('bookmark-folder');
  const filter = $('library-filter');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const permissions = { notifications: 'Notifications', camera: 'Camera', microphone: 'Microphone', geolocation: 'Location' };
  const empty = {
    bookmarks: 'Use Ctrl+D on a page to save your first bookmark.',
    history: 'No visits in this workspace.',
    downloads: 'No downloads in this workspace.',
    permissions: 'No saved decisions. Access is blocked by default.',
  };
  let owner, opener, section, page, offset, busy, downloadsQueued, searchTimer, searchQueued;

  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle('issue', error);
  }

  function clearSearch() {
    clearTimeout(searchTimer);
    searchTimer = searchQueued = undefined;
    filter.value = '';
  }

  function resetView() {
    clearSearch();
    downloadsQueued = false;
    section = page = offset = undefined;
    bookmarkForm.reset();
    permissionForm.reset();
    for (const control of [bookmarkForm, permissionForm, confirm, filter, $('clear-history')]) control.hidden = true;
    filter.removeAttribute('placeholder');
    filter.removeAttribute('aria-label');
    for (const id of ['library-heading', 'bookmark-page', 'permission-site', 'library-hint']) $(id).textContent = '';
    for (const control of nav.querySelectorAll('button')) control.setAttribute('aria-pressed', 'false');
    $('library-prev').disabled = $('library-next').disabled = true;
    list.replaceChildren();
    scroll.scrollTop = 0;
    message('');
  }

  function item(row) {
    const entry = document.createElement('div');
    entry.className = 'library-item';
    const link = !!row.url;
    const transfer = row.status === 'progressing';
    const title = link ? row.url : row.origin || row.path || 'Download';
    const info = document.createElement(link ? 'button' : 'div');
    info.className = 'library-info';
    info.title = title;
    const text = document.createElement('span');
    text.textContent = title;
    const detail = document.createElement('small');
    const progress = transfer && row.total > 0 ? ' · ' + Math.floor(100 * row.received / row.total) + '%' : '';
    detail.textContent = row.permission ? permissions[row.permission] + ' · ' + (row.decision === 'allow' ? 'Allowed' : 'Blocked')
      : [row.folder, row.status && row.status + progress, date.format(row.time)].filter(Boolean).join(' · ');
    info.append(text, detail);
    if (link) {
      info.title = 'Open in a new tab · ' + title;
      info.onclick = () => run('openEntry', { section, id: row.id });
    }
    const label = transfer ? 'Cancel' : row.permission ? 'Reset' : 'Remove';
    const action = button('entry-' + row.id, label + ' ' + title, () => transfer
      ? run('cancelDownload', { id: row.id }) : run('removeEntry', { section, id: row.id }));
    action.textContent = label;
    entry.append(info, action);
    return entry;
  }

  async function load(next, start, refresh = false) {
    const searchable = next === 'bookmarks' || next === 'history';
    const query = searchable && next === section ? filter.value.trim() : '';
    let data;
    try {
      data = await call('library', { workspaceId: owner.id, section: next, offset: start,
        ...(query ? { filter: query } : {}) });
      if (!data) throw Error();
    } catch (error) {
      resetView();
      throw error;
    }
    if (searchable && next === section && query !== filter.value.trim()) return;
    if (start && !data.rows.length) return load(next, Math.max(0, start - 30));
    const focused = list.contains(document.activeElement) ? document.activeElement.id : null;
    const top = scroll.scrollTop;
    if (section !== next) clearSearch();
    section = next;
    filter.hidden = !searchable;
    filter.placeholder = section === 'history' ? 'Find site' : 'Find site or folder';
    filter.setAttribute('aria-label', filter.placeholder);
    offset = start;
    page = data;
    const selected = nav.querySelector('[data-section="' + section + '"]');
    for (const control of nav.querySelectorAll('button')) control.setAttribute('aria-pressed', String(control === selected));
    $('library-heading').textContent = selected.textContent;
    confirm.hidden = true;
    $('clear-history').hidden = section !== 'history' || !page.rows.length;
    bookmarkForm.hidden = section !== 'bookmarks' || !page.url;
    $('bookmark-page').textContent = page.url || '';
    permissionForm.hidden = section !== 'permissions' || !page.origin;
    $('permission-site').textContent = page.origin || '';
    $('library-hint').textContent = {
      bookmarks: 'Saved links omit queries, fragments and sensitive paths.',
      history: 'Visits include the site and, when protected, the page path.',
      downloads: 'Removing a record keeps the file on disk.',
      permissions: page.origin ? 'Changes apply to new requests on this site. Reload to end an existing session.'
        : 'Open a secure page to set access. Other requests are blocked by default.',
    }[section];
    list.replaceChildren(...page.rows.map(item));
    if (!page.rows.length) {
      const p = document.createElement('p');
      p.textContent = query ? 'No matches. Try a different search.' : empty[section];
      list.append(p);
    }
    $('library-prev').disabled = !offset;
    $('library-next').disabled = !page.more;
    message(page.rows.length ? (offset + 1) + '–' + (offset + page.rows.length) : '');
    scroll.scrollTop = refresh ? top : 0;
    if (focused !== null) ($(focused) || selected).focus({ preventScroll: true });
  }

  async function performAction(action) {
    if (busy) return;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    try {
      await action();
    } catch {
      message('Couldn’t complete that action. Try again.', true);
    } finally {
      dialog.removeAttribute('aria-busy');
      busy = false;
      const search = searchQueued;
      searchQueued = undefined;
      search?.();
      if (downloadsQueued) {
        downloadsQueued = false;
        refreshDownloads();
      }
    }
  }

  async function close() {
    resetView();
    if (!await call('manage', false)) throw Error();
    dialog.close();
    ownerLabel.textContent = '';
    delete ownerLabel.dataset.color;
    const focus = opener;
    owner = opener = undefined;
    (focus?.offsetWidth && !focus.disabled ? focus : $('library-btn')).focus();
  }

  function open(name, from = $('library-btn')) {
    if (document.querySelector('dialog[open]') || !workspace) return;
    const opening = workspace;
    performAction(async () => {
      resetView();
      if (!await call('manage', true)) throw Error();
      try {
        ownerLabel.textContent = opening.name;
        ownerLabel.dataset.color = opening.color;
        dialog.showModal();
        owner = opening;
        opener = from;
        await load(name === 'save' ? 'bookmarks' : name, 0);
        if (name === 'save' && page.url) folder.focus();
        else nav.querySelector('[aria-pressed="true"]').focus();
      } catch (error) {
        if (!dialog.open) {
          ownerLabel.textContent = '';
          delete ownerLabel.dataset.color;
          await call('manage', false);
        }
        throw error;
      }
    });
  }

  function run(command, arg, success) {
    performAction(async () => {
      if (!await call(command, { workspaceId: owner.id, ...arg })) throw Error();
      if (command === 'openEntry') return close();
      const adding = command === 'saveBookmark' || command === 'setPermission';
      if (command === 'saveBookmark') folder.value = '';
      if (adding || command === 'clearHistory') clearSearch();
      await load(section, adding ? 0 : offset, !adding);
      if (success) message(success);
    });
  }

  function refreshDownloads() {
    if (!dialog.open || section !== 'downloads') return;
    if (busy) downloadsQueued = true;
    else performAction(() => load(section, offset, true));
  }

  window.browser.onDownloads(refreshDownloads);
  filter.oninput = () => {
    if (filter.hidden) return;
    clearTimeout(searchTimer);
    searchQueued = undefined;
    const searchOwner = owner;
    const target = section;
    const search = () => {
      if (!dialog.open || owner !== searchOwner || section !== target) return;
      if (busy) searchQueued = search;
      else performAction(() => load(target, 0));
    };
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      search();
    }, 120);
  };
  window.browser.onLibrary(name => open(name));
  $('library-btn').onclick = () => open('bookmarks');
  $('star-tab').onclick = () => open('save', $('star-tab'));
  $('site-permissions').onclick = () => open('permissions', $('site-permissions'));
  nav.onclick = event => {
    const target = event.target.closest('button');
    if (target) performAction(() => load(target.dataset.section, 0));
  };
  $('library-prev').onclick = () => performAction(() => load(section, offset - 30));
  $('library-next').onclick = () => performAction(() => load(section, offset + 30));
  $('library-close').onclick = () => performAction(close);
  $('clear-history').onclick = () => {
    confirm.hidden = false;
    $('keep-history').focus();
  };
  $('keep-history').onclick = () => {
    confirm.hidden = true;
    $('clear-history').focus();
  };
  $('erase-history').onclick = () => run('clearHistory', {}, 'Visits cleared.');
  dialog.oncancel = event => {
    event.preventDefault();
    if (!confirm.hidden) $('keep-history').click();
    else performAction(close);
  };
  bookmarkForm.onsubmit = event => {
    event.preventDefault();
    if (bookmarkForm.hidden) return;
    run('saveBookmark', { tabId: page.tabId, url: page.url, folder: folder.value.trim() }, 'Bookmark saved.');
  };
  permissionForm.onsubmit = event => {
    event.preventDefault();
    if (permissionForm.hidden || !event.submitter) return;
    run('setPermission', { tabId: page.tabId, origin: page.origin, permission: $('permission-type').value,
      decision: event.submitter.value }, 'Permission saved.');
  };
  return open;
}
