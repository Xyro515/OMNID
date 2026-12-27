const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pageURL, permissionOrigin, usableWorkspace } = require('./core.cjs');
const { allowCopy } = require('./editing.cjs');

function requestedPermissions(permission, details, checking) {
  if (permission === 'notifications') return ['notifications'];
  if (permission === 'geolocation' || permission === 'geolocation-approximate') return ['geolocation'];
  if (permission !== 'media') return [];
  const types = checking ? [details.mediaType] : details.mediaTypes;
  if (!Array.isArray(types) || types.some(type => type !== 'audio' && type !== 'video')) return [];
  return types.map(type => type === 'audio' ? 'microphone' : 'camera');
}

function suggestedName(value) {
  const name = path.win32.basename(value).replace(/[<>:"|?*\p{Cc}\p{Bidi_Control}]/gu, '_')
    .replace(/[ .]+$/, '').trimStart();
  return !name || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? 'download' : name;
}

function downloadOrigin(item, contents) {
  const value = item.getURL();
  const url = URL.parse(value);
  if (!url || url.origin === 'null') return;
  if (url.protocol !== 'blob:') return pageURL(value) ? url.origin : undefined;
  if (pageURL(url.pathname) && url.origin === contents.mainFrame?.origin
      && url.origin === item.getInitiatorOrigin?.()) return url.origin;
}

// One instance per browser, one set of handlers per persistent partition.
function createServices({ library, currentPage, owns, chooseFile, changed, failed }) {
  const live = new Map();
  const pending = new Map();
  const mediaDocuments = new WeakSet();

  function install(partition, workspace) {
    const owner = workspace.id;
    function permitted(contents, permission, origin, details, checking) {
      try {
        if (!usableWorkspace(workspace) || !details) return false;
        const page = currentPage(workspace);
        if (!page || !owns(workspace, page) || page.session !== partition) return false;
        const site = permissionOrigin(page.getURL());
        if (!site || site !== page.mainFrame.origin || site !== permissionOrigin(origin)) return false;
        if (details.embeddingOrigin && permissionOrigin(details.embeddingOrigin) !== site) return false;
        // Chromium can check notifications without a WebContents. Never grant a
        // document-less request for media, location, or a different origin.
        if (!contents) {
          if (!checking || permission !== 'notifications' || details.requestingUrl) return false;
        } else if (page !== contents || details.isMainFrame !== true
            || permissionOrigin(details.requestingUrl) !== site) return false;
        if (details.securityOrigin && permissionOrigin(details.securityOrigin) !== site) return false;
        const keys = requestedPermissions(permission, details, checking);
        return keys.length > 0 && keys.every(key => library.permission(owner, site, key) === 'allow');
      } catch {
        return false;
      }
    }

    partition.setPermissionCheckHandler((contents, permission, origin, details) =>
      permitted(contents, permission, origin, details, true));
    partition.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (permission === 'clipboard-sanitized-write') {
        allowCopy(contents, details, () => usableWorkspace(workspace) && currentPage(workspace) === contents &&
          contents.session === partition && owns(workspace, contents)).then(callback);
        return;
      }
      const allowed = permitted(contents, permission, details?.requestingUrl, details, false);
      if (allowed && permission === 'media' && !mediaDocuments.has(contents)) {
        mediaDocuments.add(contents);
        // Keep protection through in-page navigation and uncommitted loads.
        const clear = () => {
          mediaDocuments.delete(contents);
          contents.removeListener('did-navigate', clear);
          contents.removeListener('destroyed', clear);
        };
        contents.prependOnceListener('did-navigate', clear);
        contents.once('destroyed', clear);
      }
      callback(allowed);
    });
    partition.setDevicePermissionHandler(() => false);
    partition.setDisplayMediaRequestHandler((_request, callback) => callback({}));

    partition.on('will-download', (event, item, contents) => {
      const valid = () => usableWorkspace(workspace) && contents && contents.session === partition
        && owns(workspace, contents);
      let record;
      try {
        if (!valid()) return event.preventDefault();
        const origin = downloadOrigin(item, contents);
        if (!origin) return event.preventDefault();
        record = { id: randomUUID(), path: '', status: 'cancelled', time: Date.now() };
        const target = chooseFile(workspace, suggestedName(item.getFilename()), origin);
        if (!valid() || downloadOrigin(item, contents) !== origin) return event.preventDefault();
        if (!target) {
          event.preventDefault();
          library.download(owner, record);
          changed(owner);
          return;
        }
        if (!path.isAbsolute(target)) return event.preventDefault();
        item.setSavePath(target);
        record.path = target;
        record.status = 'progressing';
        if (!library.download(owner, record)) throw Error('Could not start download');
      } catch {
        event.preventDefault();
        failed();
        return;
      }
      live.set(record.id, { owner, item });
      changed(owner);
      let lastUpdate = 0;
      item.on('updated', () => {
        if (Date.now() - lastUpdate < 400) return;
        lastUpdate = Date.now();
        changed(owner);
      });
      item.once('done', (_event, status) => {
        live.delete(record.id);
        record.status = status;
        try {
          library.download(owner, record);
        } catch {
          pending.set(record.id, { owner, record });
          failed();
        }
        changed(owner);
      });
    });
  }

  return {
    install,
    hasMediaAccess(contents) {
      return mediaDocuments.has(contents);
    },
    flushDownloads(owner) {
      for (const [id, entry] of pending) {
        if (owner && entry.owner !== owner) continue;
        library.download(entry.owner, entry.record);
        pending.delete(id);
      }
    },
    forget(owner) {
      for (const [id, entry] of pending) {
        if (entry.owner === owner) pending.delete(id);
      }
    },
    busy(owner) {
      return [...live.values()].some(entry => entry.owner === owner);
    },
    cancel(owner, id) {
      const entry = live.get(id);
      if (entry?.owner !== owner) return false;
      entry.item.cancel();
      return true;
    },
    progress(owner, row) {
      const entry = live.get(row.id);
      if (entry?.owner !== owner) return row;
      return { ...row, received: entry.item.getReceivedBytes(), total: entry.item.getTotalBytes() };
    },
  };
}

module.exports = { createServices };
