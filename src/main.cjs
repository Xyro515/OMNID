const { app, BrowserWindow, WebContentsView, dialog, ipcMain, safeStorage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { address, canRun, newTab, newWorkspace, pageURL, restore, snapshot } = require('./core.cjs');

const chromeFile = path.join(__dirname, 'index.html');
const chromeURL = pathToFileURL(chromeFile).href;
const pathStorage = process.platform === 'win32' ? safeStorage : undefined;
const securePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
};

let win;
let state;
let stateFile;
let visible;
let lastSnapshot;
const views = new Map();
const workspaceSessions = new Map();

function freshState() {
  const personal = newWorkspace('Personal');
  const work = newWorkspace('Work');
  return { active: personal.id, workspaces: [personal, work] };
}

function readState() {
  let raw;
  try {
    raw = fs.readFileSync(stateFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return freshState();
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return restore(parsed, pathStorage);
}

function save() {
  const serialized = JSON.stringify(snapshot(state, pathStorage), null, 2);
  if (serialized === lastSnapshot) return;
  const temporary = stateFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, serialized);
  fs.renameSync(temporary, stateFile);
  lastSnapshot = serialized;
}

function publish() {
  save();
  if (!win.isDestroyed()) win.webContents.send('state', state);
}

function currentWorkspace() {
  return state.workspaces.find(workspace => workspace.id === state.active);
}

function workspaceSession(workspace) {
  if (!workspaceSessions.has(workspace.id)) {
    const partition = session.fromPartition('persist:workspace-' + workspace.id);
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    partition.setDevicePermissionHandler(() => false);
    partition.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    workspaceSessions.set(workspace.id, partition);
  }
  return workspaceSessions.get(workspace.id);
}

function bindAddressShortcut(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.shift || input.meta
        || input.key.toLowerCase() !== 'l') return;
    if (win.isDestroyed()) return;
    if (contents !== win.webContents && contents !== visible?.webContents) return;
    event.preventDefault();
    win.focus();
    win.webContents.focus();
    win.webContents.send('focus-address');
  });
}

function protect(contents, partition) {
  function guard(event, url) {
    if (!pageURL(event.url ?? url?.url ?? url)) event.preventDefault();
  }
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(({ url }) => {
    if (!pageURL(url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: { ...securePreferences, session: partition },
      },
    };
  });
  contents.on('did-create-window', child => protect(child.webContents, partition));
}

function tabView(workspace, tab) {
  if (views.has(tab.id)) return views.get(tab.id);
  const partition = workspaceSession(workspace);
  const view = new WebContentsView({ webPreferences: { ...securePreferences, session: partition } });
  const contents = view.webContents;
  views.set(tab.id, view);
  protect(contents, partition);
  bindAddressShortcut(contents);

  function update() {
    if (win.isDestroyed() || views.get(tab.id) !== view) return;
    const url = pageURL(contents.getURL());
    if (!url) return;
    const title = contents.getTitle() || (url === 'about:blank' ? 'New tab' : new URL(url).host);
    if (tab.url === url && tab.title === title) return;
    tab.url = url;
    tab.title = title;
    publish();
  }

  contents.on('did-navigate', update);
  contents.on('did-navigate-in-page', update);
  contents.on('page-title-updated', update);
  contents.loadURL(tab.url).catch(() => {});
  return view;
}

function layout() {
  if (!visible) return;
  const [width, height] = win.getContentSize();
  visible.setBounds({ x: 76, y: 108, width: Math.max(0, width - 76), height: Math.max(0, height - 108) });
}

function activeView(workspace) {
  const tab = workspace.tabs.find(candidate => candidate.id === workspace.active);
  return tabView(workspace, tab);
}

function show() {
  const view = activeView(currentWorkspace());
  if (visible !== view) {
    if (visible) win.contentView.removeChildView(visible);
    win.contentView.addChildView(view);
    visible = view;
  }
  layout();
  publish();
}

function closeTab(workspace, id) {
  const view = views.get(id);
  if (view) {
    views.delete(id);
    if (visible === view) {
      win.contentView.removeChildView(view);
      visible = undefined;
    }
    view.webContents.close();
  }
  const index = workspace.tabs.findIndex(tab => tab.id === id);
  workspace.tabs.splice(index, 1);
  if (!workspace.tabs.length) workspace.tabs.push(newTab());
  if (workspace.active === id) workspace.active = workspace.tabs[Math.max(0, index - 1)].id;
}

function command(event, name, arg) {
  if (event.sender !== win.webContents || !event.senderFrame
      || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== chromeURL) {
    throw new Error('Unauthorized');
  }
  if (!canRun(state, name, arg)) return false;

  const workspace = currentWorkspace();
  switch (name) {
    case 'get':
      return state;
    case 'workspace':
      state.active = arg;
      break;
    case 'create': {
      const created = newWorkspace(arg.trim());
      state.workspaces.push(created);
      state.active = created.id;
      break;
    }
    case 'tab': {
      const tab = newTab();
      workspace.tabs.push(tab);
      workspace.active = tab.id;
      break;
    }
    case 'select':
      workspace.active = arg;
      break;
    case 'close':
      closeTab(workspace, arg);
      break;
    case 'navigate': {
      const url = address(arg);
      if (!url) return false;
      const contents = activeView(workspace).webContents;
      contents.loadURL(url).catch(() => {});
      contents.focus();
      return true;
    }
    case 'back':
    case 'forward': {
      const history = activeView(workspace).webContents.navigationHistory;
      if (name === 'back' && history.canGoBack()) history.goBack();
      if (name === 'forward' && history.canGoForward()) history.goForward();
      return true;
    }
    case 'reload':
      activeView(workspace).webContents.reload();
      return true;
  }
  show();
  return true;
}

app.whenReady().then(() => {
  stateFile = path.join(app.getPath('userData'), 'workspaces.json');
  state = readState();
  if (!state) {
    dialog.showErrorBox(
      'Identity Browser could not read workspace state',
      'Repair the workspace file before reopening, or move it elsewhere to start fresh. ' +
      'The original file may contain private browsing data. Keep it private.\n\n' + stateFile,
    );
    app.quit();
    return;
  }
  save();
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#101014',
    webPreferences: { ...securePreferences, preload: path.join(__dirname, 'preload.cjs') },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  bindAddressShortcut(win.webContents);
  ipcMain.handle('command', command);
  win.webContents.once('did-finish-load', show);
  win.loadFile(chromeFile);
  win.on('resize', layout);
  win.on('closed', () => {
    for (const view of views.values()) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  });
}).catch(() => {
  console.error('Unable to start Identity Browser.');
  app.quit();
});
app.on('window-all-closed', () => app.quit());
