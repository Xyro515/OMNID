const { randomUUID } = require('node:crypto');
const { parseAppearance } = require('./appearance.cjs');
const { normalize, organize } = require('./organization.cjs');

const blankURL = 'about:blank';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const localHost = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i;
const host = /^(?:[a-z\d-]+\.)+[a-z\d-]+(?=[:/?#]|$)/i;
const hostPort = /^(?:localhost|(?:[a-z\d-]+\.)+[a-z\d-]+|\[[a-f\d:]+\]):\d+(?=[/?#]|$)/i;
const noArgument = new Set(['tab', 'back', 'forward', 'reload', 'stop', 'chooseUpdate']);
const tabCommand = new Set(['select', 'close', 'pin', 'duplicate', 'tabMenu']);
const workspaceColors = ['rose', 'violet', 'teal', 'blue', 'amber', 'lime'];
const searchEngines = new Map([
  ['google', 'https://www.google.com/search?q='],
  ['duckduckgo', 'https://duckduckgo.com/?q='],
  ['bing', 'https://www.bing.com/search?q='],
]);
const providerURLs = new Map([
  ['google', 'https://accounts.google.com/'],
  ['chatgpt', 'https://chatgpt.com/'],
]);
const sensitiveRoute = /(?:^|[^a-z0-9])(?:auth(?:entication|orize)?|oauth\d*|oidc|saml|sso|mfa|2fa|callback|redirect|invite|invitation|reset(?:password)?|password|recover(?:y)?|verify|verification|activate|activation|magic[-_]?link|sign[-_]?(?:in|up|on|out)|log[-_]?(?:in|out)|register|enroll(?:ment)?|token)(?=$|[^a-z0-9])/i;

function providerURL(provider) {
  return providerURLs.get(provider);
}

function pageURL(value) {
  if (value === blankURL) return blankURL;
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  const url = URL.parse(value);
  return url && !url.username && !url.password ? url.href : null;
}

function droppedURL(value) {
  return typeof value === 'string' && value.length < 8192 && value !== blankURL &&
    !/[\s\p{Cc}]/u.test(value) && pageURL(value);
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

// Chromium reports ordinary target=_blank links and window.open(url) as tabs.
// Keep dedicated dialogs and script-populated blank windows on the popup path.
function opensTab({ url, disposition, features = '' }) {
  return (disposition === 'foreground-tab' || disposition === 'background-tab' ||
    (disposition === 'new-window' && !features)) &&
    url !== blankURL && !!pageURL(url) && !/(?:^|,)\s*popup\s*(?:,|$|=\s*(?:yes|1|true)\b)/i.test(features);
}

function newTab() {
  return { id: randomUUID(), url: blankURL, title: 'New tab' };
}

function newWorkspace(name, index = 0) {
  const tab = newTab();
  return {
    id: randomUUID(), name, color: workspaceColors[index % workspaceColors.length],
    archived: false, deleting: false, active: tab.id, tabs: [tab],
  };
}

function workspaceName(value) {
  return typeof value === 'string' && value.length <= 40 && Boolean(value.trim());
}

function workspaceLabel(value) {
  return typeof value === 'string' && value.length <= 80;
}

function usableWorkspace(workspace) {
  return Boolean(workspace && !workspace.archived && !workspace.deleting);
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

function reopenURL(value) {
  const safe = pageURL(value);
  if (!safe || safe === blankURL) return safe;
  const { origin, pathname } = new URL(safe);
  return origin + (ordinaryPath(origin, pathname) ? pathname : '/');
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
    workspaces: state.workspaces.map((workspace, index) => {
      const { id, name, color, label, archived, deleting, active } = workspace;
      const mappedTabs = workspace.tabs.map(tab => {
        const safe = pageURL(tab.url);
        const mapped = !safe || safe === blankURL
          ? { id: tab.id, url: blankURL, title: 'New tab' }
          : transform(tab, new URL(safe));
        if (tab.pinned === true) mapped.pinned = true;
        return mapped;
      });
      const { groups, emoji, vertical, tabs } = normalize({ ...workspace, tabs: mappedTabs });
      return {
        id, name, active,
        color: workspaceColors.includes(color) ? color : workspaceColors[index % workspaceColors.length],
        ...(workspaceLabel(label) && label.trim() ? { label: label.trim() } : {}),
        archived: archived === true || deleting === true,
        deleting: deleting === true,
        tabs,
        ...(groups?.length ? { groups } : {}),
        ...(emoji && Object.keys(emoji).length ? { emoji } : {}),
        ...(vertical ? { vertical } : {}),
      };
    }),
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
  const firstUsable = state.workspaces.find(usableWorkspace);
  if (!firstUsable) return null;
  if (!usableWorkspace(state.workspaces.find(workspace => workspace.id === state.active))) {
    state.active = firstUsable.id;
  }
  return state;
}

function pinnedCount(workspace) {
  return workspace.tabs.filter(tab => tab.pinned).length;
}

const sections = ['history', 'bookmarks', 'downloads', 'permissions'];
const sitePermissions = ['notifications', 'geolocation', 'camera', 'microphone'];

function permissionOrigin(value) {
  const safe = pageURL(value);
  if (!safe || safe === blankURL) return null;
  const url = new URL(safe);
  return url.protocol === 'https:' || localHost.test(url.host) ? url.origin : null;
}

function canRun(state, command, arg) {
  if (command === 'get') return arg === undefined;
  if (command === 'manage') return typeof arg === 'boolean';
  if (command === 'create') return workspaceName(arg);
  if (command === 'searchEngine') return searchEngines.has(arg);
  if (command === 'setAppearance') return parseAppearance(arg) !== null;
  if (command === 'workspace') return state.workspaces.some(workspace => workspace.id === arg && usableWorkspace(workspace));
  if (command === 'archiveWorkspace' || command === 'restoreWorkspace' || command === 'deleteWorkspace') {
    const target = state.workspaces.find(workspace => workspace.id === arg);
    if (!target) return false;
    if (command === 'restoreWorkspace') return target.archived === true && !target.deleting;
    if (!usableWorkspace(target)) return command === 'deleteWorkspace';
    return state.workspaces.some(workspace => workspace !== target && usableWorkspace(workspace));
  }
  const objectArg = arg && typeof arg === 'object' && !Array.isArray(arg);
  function exact(...fields) {
    return !!objectArg && Reflect.ownKeys(arg).length === fields.length
      && fields.every(field => Object.hasOwn(arg, field));
  }
  if (command === 'updateWorkspace') {
    return Boolean((exact('id', 'name', 'color') || exact('id', 'name', 'color', 'label'))
      && workspaceName(arg.name) && workspaceColors.includes(arg.color)
      && (arg.label === undefined || (Object.hasOwn(arg, 'label') && workspaceLabel(arg.label)))
      && state.workspaces.some(workspace => workspace.id === arg.id && !workspace.deleting));
  }
  const workspace = state.workspaces.find(workspace => workspace.id === state.active);
  if (!usableWorkspace(workspace)) return false;
  function scoped(...fields) {
    return exact('workspaceId', ...fields) && arg.workspaceId === workspace.id;
  }
  if (command === 'privacy' || command === 'privateWindow') return scoped();
  if (command === 'profileAdd') return scoped('name') && workspaceName(arg.name);
  if (command === 'profileSwitch') return scoped('id') && typeof arg.id === 'string'
    && (arg.id === 'default' || uuid.test(arg.id));
  if (command === 'shieldMode') return scoped('mode') && ['standard','strict','off'].includes(arg.mode);
  if (command === 'shieldUpdates') return scoped('updates') && typeof arg.updates === 'boolean';
  if (command === 'blocking') return scoped('enabled') && typeof arg.enabled === 'boolean';
  if (command === 'allowSite') return scoped('site', 'allow') && typeof arg.allow === 'boolean'
    && typeof arg.site === 'string' && /^https?:/.test(arg.site) && URL.parse(arg.site)?.origin === arg.site;
  if (command === 'cleanPreview') return scoped('categories', 'range')
    && ['hour', 'day', 'all'].includes(arg.range) && Array.isArray(arg.categories)
    && arg.categories.length > 0 && arg.categories.length <= 3
    && new Set(arg.categories).size === arg.categories.length
    && [...arg.categories].every(key => ['history', 'downloads'].includes(key)
      || (key === 'permissions' && arg.range === 'all'));
  if (command === 'cleanApply') return scoped('token') && typeof arg.token === 'string' && uuid.test(arg.token);
  const validId = id => typeof id === 'string' && uuid.test(id);
  switch (command) {
    case 'dropLink':
      return exact('tabId', 'url') && arg.tabId === workspace.active && !!droppedURL(arg.url);
    case 'organize':
      return organize(workspace, arg) !== null;
    case 'resources':
      return scoped();
    case 'suspendTab':
      return scoped('tabId') && validId(arg.tabId) && arg.tabId !== workspace.active
        && workspace.tabs.some(tab => tab.id === arg.tabId);
    case 'library':
      return (scoped('section', 'offset') || (scoped('section', 'offset', 'filter')
        && ['history', 'bookmarks'].includes(arg.section) && typeof arg.filter === 'string'
        && arg.filter.length <= 100 && !arg.filter.includes('\0'))) && sections.includes(arg.section)
        && Number.isSafeInteger(arg.offset) && arg.offset >= 0;
    case 'saveBookmark':
      return scoped('tabId', 'url', 'folder') && arg.tabId === workspace.active
        && typeof arg.url === 'string' && arg.url.length < 8192 && arg.url !== blankURL && reopenURL(arg.url) === arg.url
        && typeof arg.folder === 'string' && arg.folder.length <= 60 && !/[\p{Cc}\p{Bidi_Control}]/u.test(arg.folder);
    case 'openEntry':
    case 'removeEntry':
      return scoped('section', 'id') && validId(arg.id)
        && (command === 'openEntry' ? ['bookmarks', 'history'] : sections).includes(arg.section);
    case 'clearHistory':
      return scoped();
    case 'cancelDownload':
      return scoped('id') && validId(arg.id);
    case 'setPermission':
      return scoped('tabId', 'origin', 'permission', 'decision') && arg.tabId === workspace.active
        && typeof arg.origin === 'string' && permissionOrigin(arg.origin) === arg.origin
        && sitePermissions.includes(arg.permission) && ['allow', 'block'].includes(arg.decision);
  }
  if (command === 'openProvider') {
    return Boolean(scoped('provider') && validId(arg.workspaceId) && providerURL(arg.provider));
  }
  if (noArgument.has(command)) return arg === undefined;
  if (command === 'navigate') return typeof arg === 'string' && arg.length < 8192;
  if (tabCommand.has(command)) return workspace.tabs.some(tab => tab.id === arg);
  if (command === 'moveToWorkspace' && exact('id', 'workspaceId')) {
    return workspace.tabs.some(tab => tab.id === arg.id && reopenURL(tab.url))
      && state.workspaces.some(target => target.id === arg.workspaceId && target !== workspace && usableWorkspace(target));
  }
  if (command === 'move' && exact('id', 'toIndex')) {
    const { id, toIndex } = arg;
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= workspace.tabs.length) return false;
    const tab = workspace.tabs.find(candidate => candidate.id === id);
    return Boolean(tab && Boolean(tab.pinned) === (toIndex < pinnedCount(workspace)));
  }
  return false;
}

module.exports = { address, canRun, droppedURL, newTab, newWorkspace, opensTab, pageURL, permissionOrigin, pinnedCount, protectPath, providerURL, reopenURL,
  restore, restorePath, snapshot, usableWorkspace };
