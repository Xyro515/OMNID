const $ = id => document.getElementById(id);
const call = (name, arg) => window.browser.command(name, arg);
const address = $('address');
const nav = $('nav');
const workspaceForm = $('workspace-form');
const workspaceName = $('workspace-name');
let displayedURL = '';

function button(id, label, action, active = false, description = label) {
  const element = document.createElement('button');
  element.id = id;
  element.type = 'button';
  element.textContent = label;
  element.title = description;
  element.setAttribute('aria-label', description);
  element.onclick = action;
  element.classList.toggle('active', active);
  return element;
}

function closeWorkspaceForm() {
  workspaceForm.hidden = true;
  workspaceForm.reset();
  nav.hidden = false;
}

function openWorkspaceForm() {
  workspaceForm.hidden = false;
  nav.hidden = true;
  workspaceName.focus();
}

function focusAddress() {
  if (!workspaceForm.hidden) closeWorkspaceForm();
  if (document.activeElement !== address) address.value = displayedURL;
  address.focus();
  address.select();
}

function cancelWorkspace() {
  closeWorkspaceForm();
  $('new-workspace').focus();
}

function render(state) {
  const workspace = state.workspaces.find(candidate => candidate.id === state.active);
  const tab = workspace.tabs.find(candidate => candidate.id === workspace.active);
  const activeElement = document.activeElement;
  const spaces = $('spaces');
  const tabs = $('tabs');
  const chromeButton = spaces.contains(activeElement) || tabs.contains(activeElement);

  spaces.replaceChildren();
  for (const candidate of state.workspaces) {
    spaces.append(button('workspace-' + candidate.id, candidate.name.slice(0, 2).toUpperCase(),
      () => call('workspace', candidate.id), candidate.id === workspace.id, candidate.name));
  }
  spaces.append(button('new-workspace', '+', openWorkspaceForm, false, 'New workspace'));

  tabs.replaceChildren();
  for (const candidate of workspace.tabs) {
    const item = document.createElement('div');
    item.className = 'tab';
    item.append(
      button('tab-' + candidate.id, candidate.title, () => call('select', candidate.id), candidate.id === tab.id),
      button('close-' + candidate.id, '\u00d7', () => call('close', candidate.id), false, 'Close tab'),
    );
    tabs.append(item);
  }
  tabs.append(button('new-tab', '+', () => call('tab'), false, 'New tab'));

  if (chromeButton) ($(activeElement.id) || $('tab-' + tab.id)).focus({ preventScroll: true });
  displayedURL = tab.url;
  if (document.activeElement !== address) address.value = displayedURL;
}

window.browser.subscribe(render);
window.browser.onFocusAddress(focusAddress);
call('get').then(render);

for (const command of ['back', 'forward', 'reload']) {
  $(command).onclick = () => call(command);
}

nav.onsubmit = async event => {
  event.preventDefault();
  const value = address.value;
  if (await call('navigate', value) && document.activeElement === address && address.value === value) {
    address.blur();
    address.value = displayedURL;
  }
};

workspaceForm.onsubmit = async event => {
  event.preventDefault();
  if (await call('create', workspaceName.value)) {
    closeWorkspaceForm();
    focusAddress();
  }
};

$('cancel-workspace').onclick = cancelWorkspace;
workspaceForm.onkeydown = event => {
  if (event.key === 'Escape') cancelWorkspace();
};
