// Keep the website detached for the entire modal lifetime, including native confirmations.
function createWorkspaceManager(call) {
  const dialog = $('workspace-manager');
  const list = $('workspace-list');
  const form = $('workspace-details');
  const name = $('edit-name');
  const account = $('edit-label');
  const message = $('manager-message');
  const archive = $('archive-workspace');
  const remove = $('delete-workspace');
  const choose = $('switch-workspace');
  const setupToggle = $('setup-toggle');
  const summary = $('manager-summary');
  let setup = false;
  let selected;
  let opener;
  let busy = false;

  for (const color of ['rose', 'violet', 'teal', 'blue', 'amber', 'lime']) {
    const option = document.createElement('input');
    option.type = 'radio';
    option.name = 'color';
    option.value = color;
    option.dataset.color = color;
    option.title = color[0].toUpperCase() + color.slice(1);
    option.setAttribute('aria-label', option.title);
    $('colors').append(option);
  }

  function notice(text, error = false) {
    message.textContent = text;
    message.classList.toggle('issue', error);
    if (text) message.scrollIntoView({ block: 'nearest' });
  }

  function setMode(showSetup) {
    setup = showSetup && !setupToggle.hidden;
    dialog.classList.toggle('setting-up', setup);
    setupToggle.textContent = setup ? 'Details' : 'Account setup';
    $('workspace-fields').hidden = setup;
    name.disabled = setup;
    dialog.querySelector('.lifecycle').hidden = setup;
    for (const id of ['google-step', 'chatgpt-step', 'label-step', 'setup-note']) $(id).hidden = !setup;
    $('save-workspace').textContent = setup ? 'Save label' : 'Save changes';
    summary.textContent = setup ? 'Account setup · Current workspace' : summary.dataset.details;
    notice('');
    dialog.querySelector('.detail-scroll').scrollTop = 0;
  }

  function present(state, id, showSetup = false) {
    const spaces = state.workspaces;
    selected = spaces.find(w => w.id === id) || spaces.find(w => w.id === state.active);
    const current = selected.id === state.active;
    const last = current && spaces.filter(w => !w.archived).length === 1;
    const archived = !!selected.archived;
    const pending = !!selected.deleting;
    list.replaceChildren();
    for (const group of [false, true]) {
      const rows = spaces.filter(w => !!w.archived === group);
      if (group && rows.length) {
        const title = document.createElement('h3');
        title.textContent = 'Archived';
        list.append(title);
      }
      for (const space of rows) {
        const row = button('manage-' + space.id, space.name, () => {
          if (!busy) present(state, space.id);
        });
        row.dataset.color = space.color || 'rose';
        row.setAttribute('aria-pressed', String(space.id === selected.id));
        const text = document.createElement('span');
        text.textContent = space.name;
        row.append(text);
        if (space.id === state.active) {
          row.setAttribute('aria-current', 'true');
          row.setAttribute('aria-label', space.name + ', current workspace');
          row.append(icon('check'));
        }
        list.append(row);
      }
    }
    const count = selected.tabs.length;
    const status = pending ? 'Deletion incomplete' : archived ? 'Archived' : current ? 'Current workspace' : 'Available';
    summary.dataset.details = status + ' · ' + count + (count === 1 ? ' tab' : ' tabs');
    $('manager-title').textContent = selected.name;
    $('manager-title').title = selected.name;
    const badge = $('manager-badge');
    badge.textContent = initials(selected.name);
    badge.dataset.color = selected.color || 'rose';
    name.value = selected.name;
    name.setCustomValidity('');
    account.value = selected.label || '';
    form.elements.namedItem('color').value = selected.color || 'rose';
    form.hidden = pending;
    choose.hidden = archived || current;
    archive.hidden = pending;
    archive.textContent = archived ? 'Restore' : 'Archive';
    archive.disabled = last;
    remove.disabled = last;
    remove.textContent = pending ? 'Retry deletion…' : 'Delete…';
    $('lifecycle-info').textContent = last ? 'Keep at least one active workspace.'
      : pending ? 'This workspace is locked. Retry deletion to finish clearing its site data.'
      : archived ? 'Restore to use these tabs and site data again.'
      : 'Archiving closes tabs and popups but keeps saved addresses and site data.';
    setupToggle.hidden = !current || archived || pending;
    setMode(showSetup);
    if (setup) $('open-google').focus({ preventScroll: true });
    else $('manage-' + selected.id).focus();
  }

  async function open(event) {
    if (busy || dialog.open) return;
    busy = true;
    opener = event.currentTarget;
    try {
      if (!await call('manage', true)) throw Error();
      const state = await call('get');
      dialog.showModal();
      present(state, state.active, opener === $('account-entry') || opener === $('account-tools'));
    } catch {
      dialog.close();
      await call('manage', false);
      opener.title = 'Could not open workspaces. Try again.';
    } finally {
      busy = false;
    }
  }

  async function close() {
    if (busy) return;
    busy = true;
    try {
      if (!await call('manage', false)) throw Error();
      dialog.close();
      (opener?.offsetWidth ? opener : $('account-tools')).focus();
      return true;
    } catch {
      notice('Could not return to the browser. Try again.', true);
    } finally {
      busy = false;
    }
  }

  async function run(command, arg, success) {
    if (busy) return;
    busy = true;
    const id = selected.id;
    dialog.setAttribute('aria-busy', 'true');
    try {
      const ok = await call(command, arg);
      const state = await call('get');
      if (!ok && command !== 'deleteWorkspace') {
        notice('Could not complete this change. Review the workspace details.', true);
        return false;
      }
      present(state, id, setup);
      if (setup) $('save-workspace').focus({ preventScroll: true });
      if (selected.deleting) notice('Some site data may remain. Retry deletion.', true);
      else if (ok) notice(success);
      else notice('Deletion cancelled.');
      return ok;
    } catch {
      if (command === 'deleteWorkspace') {
        // Refresh the pending flag before offering another action.
        const state = await call('get').catch(() => null);
        if (state) present(state, id);
        notice(selected.deleting ? 'Some site data may remain. Retry deletion.'
          : 'Deletion failed. Check the workspace and try again.', true);
      } else {
        notice('Could not complete this change. Try again.', true);
      }
      return false;
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
    }
  }

  function hasDraft() {
    return name.value !== selected.name || form.elements.namedItem('color').value !== (selected.color || 'rose')
      || account.value !== (selected.label || '');
  }

  async function openProvider(provider) {
    if (busy || !setup || !dialog.open) return;
    if (hasDraft()) {
      notice('Save the label or undo your edit before opening a site.', true);
      account.focus();
      return;
    }
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    try {
      if (!await call('openProvider', { workspaceId: selected.id, provider })) throw Error();
    } catch {
      notice('Could not open the site. Check the active workspace and try again.', true);
      return;
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
    }
    await close();
  }

  $('manage-workspaces').onclick = $('workspace-label').onclick = open;
  $('account-entry').onclick = $('account-tools').onclick = open;
  setupToggle.onclick = () => {
    if (busy) return;
    if (hasDraft()) return notice('Save your changes or undo your edits first.', true);
    setMode(!setup);
    (setup ? $('open-google') : name).focus();
  };
  $('open-google').onclick = () => openProvider('google');
  $('open-chatgpt').onclick = () => openProvider('chatgpt');
  $('manager-close').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  $('manager-new').onclick = async () => {
    if (await close()) $('new-workspace').click();
  };
  name.oninput = () => name.setCustomValidity(name.value.trim() ? '' : 'Enter a workspace name.');
  form.onsubmit = event => {
    event.preventDefault();
    run('updateWorkspace', {
      id: selected.id, name: name.value.trim(), color: form.elements.namedItem('color').value, label: account.value.trim(),
    }, setup ? (account.value.trim() ? 'Label saved on this device.' : 'Label cleared.') : 'Changes saved.');
  };
  choose.onclick = async () => {
    if (await run('workspace', selected.id, 'Workspace selected.')) await close();
  };
  archive.onclick = () => selected.archived
    ? run('restoreWorkspace', selected.id, 'Workspace restored.')
    : run('archiveWorkspace', selected.id, 'Workspace archived.');
  remove.onclick = () => run('deleteWorkspace', selected.id, 'Workspace deleted.');
}
