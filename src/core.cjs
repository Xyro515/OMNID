const { randomUUID } = require('node:crypto');

const blankURL = 'about:blank';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const localHost = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i;
const host = /^(?:[a-z\d-]+\.)+[a-z\d-]+(?=[:/?#]|$)/i;
const hostPort = /^(?:localhost|(?:[a-z\d-]+\.)+[a-z\d-]+|\[[a-f\d:]+\]):\d+(?=[/?#]|$)/i;
const noArgument = new Set(['get', 'tab', 'back', 'forward', 'reload', 'stop']);
const tabCommand = new Set(['select', 'close', 'pin', 'duplicate', 'tabMenu']);
const searchEngines = new Map([
  ['google', 'https://www.google.com/search?q='],
  ['duckduckgo', 'https://duckduckgo.com/?q='],
  ['bing', 'https://www.bing.com/search?q='],
]);
const sensitiveRoute = /(?:^|[^a-z0-9])(?:auth(?:entication|orize)?|oauth\d*|oidc|saml|sso|mfa|2fa|callback|redirect|invite|invitation|reset(?:password)?|password|recover(?:y)?|verify|verification|activate|activation|magic[-_]?link|sign[-_]?(?:in|up|on|out)|log[-_]?(?:in|out)|register|enroll(?:ment)?|token)(?=$|[^a-z0-9])/i;

function pageURL(value) {
  if (value === blankURL) return blankURL;
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  const url = URL.parse(value);
  return url && !url.username && !url.password ? url.href : null;
}

function address(value, engine = 'google') {
  if (typeof value !== 'string' || value.length >= 8192) return null;
  value = value.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value) || value === blankURL) return pageURL(value);
  if (hostPort.test(value) || localHost.test(value) || host.test(value)) {
    return pageURL((localHost.test(value) ? 'http://' : 'https://') + value);
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) || /^[\\/]/.test(value) || /^[^\s/?#]+@/.test(value)) {
    return null;
  }
  return (searchEngines.get(engine) ?? searchEngines.get('google')) + encodeURIComponent(value.toWellFormed());
}

function newTab() {
  return { id: randomUUID(), url: blankURL, title: 'New tab' };
}

function newWorkspace(name) {
  const tab = newTab();
  return { id: randomUUID(), name, active: tab.id, tabs: [tab] };
}

function workspaceName(value) {
  return typeof value === 'string' && value.length <= 40 && Boolean(value.trim());
}

function ordinaryPath(origin, pathname) {
  if (!pathname.startsWith('/') || pathname === '/') return false;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.startsWith('//') || /[%\\\p{Cc}]/u.test(decoded) || sensitiveRoute.test(decoded)) return false;
  const roundTrip = URL.parse(pathname, origin);
  return roundTrip?.href === origin + pathname && roundTrip.pathname === pathname;
}

function protectPath(url, storage) {
  if (!ordinaryPath(url.origin, url.pathname)) return undefined;
  try {
    if (storage?.isEncryptionAvailable()) {
      return storage.encryptString(url.origin + url.pathname).toString('base64');
    }
  } catch {
    // The OS may fail to protect the path. The origin is still restorable.
  }
}

function restorePath(origin, ciphertext, storage) {
  if (typeof ciphertext !== 'string' || !ciphertext) return origin + '/';
  try {
    if (!storage?.isEncryptionAvailable()) return origin + '/';
    const bytes = Buffer.from(ciphertext, 'base64');
    if (bytes.toString('base64') !== ciphertext) return origin + '/';
    const value = storage.decryptString(bytes);
    if (typeof value === 'string' && value.startsWith(origin + '/')
        && ordinaryPath(origin, value.slice(origin.length))) return value;
  } catch {
    // A saved path may no longer be decryptable by this OS user.
  }
  return origin + '/';
}

function mapTabs(state, transform) {
  return {
    active: state.active,
    searchEngine: searchEngines.has(state.searchEngine) ? state.searchEngine : 'google',
    workspaces: state.workspaces.map(({ id, name, active, tabs }) => ({
      id, name, active,
      tabs: tabs.map(tab => {
        const safe = pageURL(tab.url);
        const mapped = !safe || safe === blankURL
          ? { id: tab.id, url: blankURL, title: 'New tab' }
          : transform(tab, new URL(safe));
        if (tab.pinned === true) mapped.pinned = true;
        return mapped;
      }),
    })),
  };
}

function snapshot(state, storage) {
  return mapTabs(state, (tab, url) => {
    const saved = { id: tab.id, url: url.origin + '/', title: url.host };
    const pathCiphertext = protectPath(url, storage);
    if (pathCiphertext) saved.pathCiphertext = pathCiphertext;
    return saved;
  });
}

function restore(value, storage) {
  const ids = new Set();
  function claim(id) {
    if (typeof id !== 'string' || !uuid.test(id) || ids.has(id.toLowerCase())) return false;
    ids.add(id.toLowerCase());
    return true;
  }

  if (!Array.isArray(value?.workspaces)) return null;
  for (const workspace of value.workspaces) {
    if (!claim(workspace?.id) || !workspaceName(workspace.name) || !Array.isArray(workspace.tabs)) return null;
    for (const tab of workspace.tabs) {
      if (!claim(tab?.id) || typeof tab.url !== 'string' || typeof tab.title !== 'string') return null;
    }
    if (!workspace.tabs.some(tab => tab.id === workspace.active)) return null;
  }
  if (!value.workspaces.some(workspace => workspace.id === value.active)) return null;
  const state = mapTabs(value, (tab, url) => ({
    id: tab.id,
    url: restorePath(url.origin, tab.pathCiphertext, storage),
    title: url.host,
  }));
  for (const workspace of state.workspaces) {
    workspace.tabs.sort((first, second) => Number(Boolean(second.pinned)) - Number(Boolean(first.pinned)));
  }
  return state;
}

function pinnedCount(workspace) {
  return workspace.tabs.filter(tab => tab.pinned).length;
}

function canRun(state, command, arg) {
  if (noArgument.has(command)) return arg === undefined;
  if (command === 'create') return workspaceName(arg);
  if (command === 'navigate') return typeof arg === 'string' && arg.length < 8192;
  if (command === 'searchEngine') return searchEngines.has(arg);
  if (command === 'workspace') return state.workspaces.some(workspace => workspace.id === arg);
  const workspace = state.workspaces.find(workspace => workspace.id === state.active);
  if (tabCommand.has(command)) return workspace.tabs.some(tab => tab.id === arg);
  if (command === 'move' && arg && typeof arg === 'object' && !Array.isArray(arg)) {
    const { id, toIndex } = arg;
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= workspace.tabs.length) return false;
    const tab = workspace.tabs.find(candidate => candidate.id === id);
    return Boolean(tab && Boolean(tab.pinned) === (toIndex < pinnedCount(workspace)));
  }
  return false;
}

module.exports = { address, canRun, newTab, newWorkspace, pageURL, pinnedCount, restore, snapshot };
