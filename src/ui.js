const call = (name, arg) => window.browser.command(name, arg);
const workspaceForm = $('workspace-form');
const workspaceName = $('workspace-name');
let drag;
let spaceSignature;
const initials = name => Array.from(name).slice(0, 2).join('').toUpperCase();

function closeWorkspaceForm() {
  workspaceForm.hidden = true;
  workspaceForm.reset();
  nav.hidden = false;
}

function focusAddress() {
  $('shortcuts').close();
  closeWorkspaceForm();
  address.focus();
  address.select();
}

function cancelWorkspace() {
  closeWorkspaceForm();
  $('new-workspace').focus();
}

function renderSpaces(spaces) {
  const rail = $('spaces');
  const focused = rail.contains(document.activeElement) && document.activeElement.id;
  rail.replaceChildren();
  for (const space of spaces) {
    const choice = button('workspace-' + space.id, space.name, () => call('workspace', space.id));
    choice.textContent = initials(space.name);
    choice.dataset.color = space.color || 'rose';
    if (space.id === workspace.id) {
      choice.className = 'active';
      choice.setAttribute('aria-current', 'true');
    }
    rail.append(choice);
  }
  const add = button('new-workspace', 'New workspace', () => {
    workspaceForm.hidden = false;
    nav.hidden = true;
    workspaceName.focus();
  });
  add.append(icon('plus'));
  rail.append(add);
  if (focused) $(focused)?.focus({ preventScroll: true });
}

function openMenu(id) {
  call('tabMenu', id);
}

function clearDrop() {
  list.querySelector('[data-drop]')?.removeAttribute('data-drop');
}

list.addEventListener('dragstart', event => {
  const item = event.target.closest('.tab');
  if (!item) return;
  drag = item.dataset.id;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('application/x-identity-tab', drag);
});
list.addEventListener('dragover', event => {
  const item = event.target.closest('.tab');
  const tabs = workspace.tabs;
  const from = tabs.findIndex(t => t.id === drag);
  const to = tabs.findIndex(t => t.id === item?.dataset.id);
  clearDrop();
  if (from < 0 || to < 0 || from === to || !!tabs[from].pinned !== !!tabs[to].pinned) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  item.dataset.drop = from < to ? 'after' : 'before';
});
list.addEventListener('drop', event => {
  event.preventDefault();
  const item = event.target.closest('[data-drop]');
  if (item && drag) {
    const toIndex = workspace.tabs.findIndex(t => t.id === item.dataset.id);
    call('move', { id: drag, toIndex });
  }
  clearDrop();
  drag = null;
});
list.addEventListener('dragend', () => { clearDrop(); drag = null; });
function render(state) {
  const next = state.workspaces.find(w => w.id === state.active);
  const tab = next.tabs.find(t => t.id === next.active);
  const switched = current?.id !== tab.id;
  const switchedWorkspace = workspace?.id !== next.id;
  workspace = next;
  current = tab;
  renderAppearance(state);
  renderOrganizer(state);
  const spaces = state.workspaces.filter(w => !w.archived && !w.deleting);
  const signature = JSON.stringify(spaces.map(w => [w.id, w.name, w.color]));
  if (switchedWorkspace || spaceSignature !== signature) {
    spaceSignature = signature;
    renderSpaces(spaces);
    $('workspace-label').dataset.color = next.color || 'rose';
    $('account-entry').dataset.color = next.color || 'rose';
    $('account-name').textContent = next.name;
    $('account-tools').title = 'Account setup · ' + next.name;
    $('account-tools').setAttribute('aria-label', 'Account setup for ' + next.name);
    $('workspace-label').textContent = next.name;
    $('workspace-label').title = 'Manage workspaces · ' + next.name;
    $('workspace-label').setAttribute('aria-label', 'Manage workspaces, current workspace ' + next.name);
    $('workspace-' + next.id).scrollIntoView({ block: 'nearest' });
  }
  if (switched) {
    closeWorkspaceForm();
    $('shortcuts').close();
    $('query').value = '';
  }
  const shield = $('shield-btn');
  shield.dataset.mode = state.shieldMode || 'standard';
  shield.title = 'OMNID Shield (' + shield.dataset.mode + ')';
  shield.setAttribute('aria-label', shield.title);
  renderNavigation(tab, switched, state);
}

bindNavigation();
$('tab-actions').onclick = () => openMenu(current.id);
$('help').onclick = () => $('shortcuts').showModal();
const renderAppearance = createSettings(call);
const renderOrganizer = createOrganizer();
window.browser.subscribe(render);
window.browser.onFocusAddress(focusAddress);
call('get').then(state => {
  configureUpdates(state.build, call);
  render(state);
});
address.onfocus = () => {
  // Native focus can return mid-edit when a provider tab finishes loading.
  if (address.value === current?.url) address.select();
};
workspaceForm.onsubmit = async event => {
  event.preventDefault();
  if (await call('create', workspaceName.value)) focusAddress();
  else workspaceName.select();
};
$('cancel-workspace').onclick = cancelWorkspace;
workspaceForm.onkeydown = event => { if (event.key === 'Escape') cancelWorkspace(); };
