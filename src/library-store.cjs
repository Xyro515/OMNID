const { randomUUID } = require('node:crypto');
const { pageURL, protectPath, restorePath } = require('./core.cjs');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sections = ['history', 'bookmarks', 'downloads', 'permissions'];
const urlSections = ['history', 'bookmarks'];
const permissions = ['notifications', 'geolocation', 'camera', 'microphone'];
const decisions = ['allow', 'block'];
const statuses = ['progressing', 'completed', 'cancelled', 'interrupted'];
const workspaceReference = 'TEXT NOT NULL COLLATE NOCASE REFERENCES workspaces (id) DEFERRABLE INITIALLY DEFERRED';
const timeColumn = `INTEGER NOT NULL CHECK (time BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER})`;
// SQLite uses the parent's NOCASE collation to check the FK. Match that index
// first and then require the workspace's exact spelling for scoped operations.
const exactWorkspace = 'workspace_id = ? AND workspace_id COLLATE BINARY = ?';

function allowed(column, values) {
  return `TEXT NOT NULL CHECK (${column} IN (${values.map(value => `'${value}'`).join(', ')}))`;
}

const librarySchema = [
  `CREATE TABLE history (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id ${workspaceReference},
    origin TEXT NOT NULL,
    path_ciphertext TEXT,
    time ${timeColumn}
  ) STRICT`,
  `CREATE TABLE bookmarks (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id ${workspaceReference},
    origin TEXT NOT NULL,
    path_ciphertext TEXT,
    folder TEXT NOT NULL,
    time ${timeColumn}
  ) STRICT`,
  `CREATE TABLE downloads (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id ${workspaceReference},
    path_ciphertext TEXT,
    status ${allowed('status', statuses)},
    time ${timeColumn}
  ) STRICT`,
  `CREATE TABLE permissions (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id ${workspaceReference},
    origin TEXT NOT NULL,
    permission ${allowed('permission', permissions)},
    decision ${allowed('decision', decisions)},
    UNIQUE (workspace_id, origin, permission)
  ) STRICT`,
  ...sections.map(section => `CREATE INDEX ${section}_workspace ON ${section} (workspace_id${
    section === 'permissions' ? '' : ', time DESC'})`),
];

function validID(id) {
  return typeof id === 'string' && uuid.test(id);
}

function validTime(time) {
  return Number.isSafeInteger(time) && time >= 0;
}

function validText(value) {
  return typeof value === 'string' && !value.includes('\0') && value.isWellFormed();
}

function webURL(value) {
  const safe = pageURL(value);
  if (safe && safe !== 'about:blank') return new URL(safe);
}

function validOrigin(origin) {
  return typeof origin === 'string' && webURL(origin)?.origin === origin;
}

function validCiphertext(value) {
  return typeof value === 'string' && value.length > 0
    && Buffer.from(value, 'base64').toString('base64') === value;
}

function protectFilePath(path, storage) {
  if (path) {
    try {
      if (storage?.isEncryptionAvailable()) {
        const bytes = storage.encryptString(path);
        if (Buffer.isBuffer(bytes) && bytes.length) return bytes.toString('base64');
      }
    } catch {
      // Keep the download record when OS encryption is unavailable.
    }
  }
  return null;
}

function restoreFilePath(ciphertext, storage) {
  try {
    if (validCiphertext(ciphertext) && storage?.isEncryptionAvailable()) {
      const path = storage.decryptString(Buffer.from(ciphertext, 'base64'));
      if (validText(path)) return path;
    }
  } catch {
    // Keep the download visible without its protected file path.
  }
  return '';
}

function libraryRow(section, row, storage) {
  if (!row || !validID(row.id)) return undefined;
  const { id, time, origin, path_ciphertext: ciphertext } = row;
  if (section === 'permissions') {
    const { permission, decision } = row;
    if (validOrigin(origin) && permissions.includes(permission) && decisions.includes(decision)) {
      return { id, origin, permission, decision };
    }
    return undefined;
  }
  if (!validTime(time)) return undefined;
  if (section === 'downloads') {
    if (statuses.includes(row.status)) return { id, path: restoreFilePath(ciphertext, storage), status: row.status, time };
    return undefined;
  }
  if (!validOrigin(origin)) return undefined;
  const url = restorePath(origin, ciphertext, storage);
  if (section === 'history') return { id, url, time };
  if (validText(row.folder)) return { id, url, folder: row.folder, time };
}

function purgeRemovedWorkspaces(db, workspaces) {
  const retained = new Set(workspaces.map(({ id }) => id));
  const removed = db.prepare('SELECT id FROM workspaces').all().filter(({ id }) => !retained.has(id));
  if (!removed.length) return;
  for (const section of sections) {
    const purge = db.prepare(`DELETE FROM ${section} WHERE ${exactWorkspace}`);
    for (const { id } of removed) purge.run(id, id);
  }
}

function validateLibraryOwners(db) {
  for (const section of sections) {
    if (db.prepare(`SELECT 1 FROM ${section} AS entry
      WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = entry.workspace_id AND id COLLATE BINARY = entry.workspace_id)
      LIMIT 1`).get()) {
      throw new Error('Invalid library workspace reference');
    }
  }
}

function createLibrary(db, storage) {
  const owner = db.prepare('SELECT 1 FROM workspaces WHERE id = ? AND id COLLATE BINARY = ?');
  const ownsScope = w => validID(w) && owner.get(w, w);
  // Each insert resolves its exact workspace ID in the same statement as the write.
  const fromWorkspace = 'FROM workspaces WHERE id = ? AND id COLLATE BINARY = ?';
  const list = new Map(sections.map(section => {
    const search = section === 'bookmarks' ? "origin || ' ' || folder" : 'origin';
    const filter = urlSections.includes(section) ? ` AND instr(lower(${search}), lower(?)) > 0` : '';
    return [section, db.prepare(`SELECT * FROM ${section} WHERE ${exactWorkspace}${filter}
      ORDER BY ${section === 'permissions' ? '' : 'time DESC, '}rowid DESC LIMIT ? OFFSET ?`)];
  }));
  const lookup = new Map(urlSections.map(section => [section, db.prepare(`SELECT * FROM ${section}
    WHERE ${exactWorkspace} AND id = ? AND id COLLATE BINARY = ?`)]));
  const remove = new Map(sections.map(section => [section, db.prepare(`DELETE FROM ${section}
    WHERE ${exactWorkspace} AND id = ? AND id COLLATE BINARY = ?${
      section === 'downloads' ? " AND status <> 'progressing'" : ''}`)]));
  const visit = db.prepare(`INSERT INTO history (id, workspace_id, origin, path_ciphertext, time)
    SELECT ?, id, ?, ?, ? ${fromWorkspace} RETURNING *`);
  const bookmark = db.prepare(`INSERT INTO bookmarks (id, workspace_id, origin, path_ciphertext, folder, time)
    SELECT ?, id, ?, ?, ?, ? ${fromWorkspace} RETURNING *`);
  const clearHistory = db.prepare(`DELETE FROM history WHERE ${exactWorkspace}`);
  const cleanable = new Map(['history', 'downloads', 'permissions'].map(section => {
    const where = exactWorkspace + (section === 'permissions' ? '' : ' AND time BETWEEN ? AND ?')
      + (section === 'downloads' ? " AND status <> 'progressing'" : '');
    return [section, {
      ids: db.prepare(`SELECT id FROM ${section} WHERE ${where} ORDER BY id`),
      remove: db.prepare(`DELETE FROM ${section} WHERE ${where}`),
    }];
  }));
  const findPermission = db.prepare(`SELECT * FROM permissions WHERE ${exactWorkspace} AND origin = ? AND permission = ?`);
  const setPermission = db.prepare(`INSERT INTO permissions (id, workspace_id, origin, permission, decision)
    SELECT ?, id, ?, ?, ? ${fromWorkspace}
    ON CONFLICT (workspace_id, origin, permission) DO UPDATE SET decision = excluded.decision
    WHERE permissions.workspace_id COLLATE BINARY = excluded.workspace_id RETURNING *`);
  const download = db.prepare(`INSERT INTO downloads (id, workspace_id, path_ciphertext, status, time)
    SELECT ?, id, ?, ?, ? ${fromWorkspace}
    ON CONFLICT (id) DO UPDATE SET path_ciphertext = excluded.path_ciphertext, status = excluded.status, time = excluded.time
    WHERE downloads.workspace_id COLLATE BINARY = excluded.workspace_id AND downloads.id COLLATE BINARY = excluded.id
    RETURNING *`);

  return {
    previewCleanup(w, categories, since, until) {
      if (!ownsScope(w) || !validTime(since) || !validTime(until) || since > until) throw Error('Invalid range');
      const plan = categories.map(section => {
        const query = cleanable.get(section);
        if (!query || (section === 'permissions' && since)) throw Error('Invalid category');
        const args = section === 'permissions' ? [w, w] : [w, w, since, until];
        const read = () => query.ids.all(...args).map(row => row.id);
        return { section, ids: read(), read, remove: () => query.remove.run(...args) };
      });
      return {
        counts: Object.fromEntries(plan.map(item => [item.section, item.ids.length])),
        apply() {
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const item of plan) {
              if (item.read().join() !== item.ids.join()) throw Error('Preview changed');
              item.remove();
            }
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        },
      };
    },
    list(w, section, offset, limit, filter = '') {
      const read = list.get(section);
      if (!read || !validTime(offset) || !validTime(limit) || !ownsScope(w)) return [];
      const search = urlSections.includes(section) ? [filter] : [];
      return read.all(w, w, ...search, limit, offset).map(row => libraryRow(section, row, storage)).filter(Boolean);
    },
    visit(w, url) {
      if (!ownsScope(w)) return undefined;
      const page = webURL(url);
      if (!page) return undefined;
      const row = visit.get(randomUUID(), page.origin, protectPath(page, storage) ?? null, Date.now(), w, w);
      return libraryRow('history', row, storage);
    },
    bookmark(w, url, folder) {
      if (!validText(folder) || !ownsScope(w)) return undefined;
      const page = webURL(url);
      if (!page) return undefined;
      const row = bookmark.get(randomUUID(), page.origin, protectPath(page, storage) ?? null, folder, Date.now(), w, w);
      return libraryRow('bookmarks', row, storage);
    },
    lookup(w, section, id) {
      const read = lookup.get(section);
      if (!read || !validID(id) || !ownsScope(w)) return undefined;
      return libraryRow(section, read.get(w, w, id, id), storage);
    },
    remove(w, section, id) {
      const write = remove.get(section);
      if (!write || !validID(id) || !ownsScope(w)) return false;
      return write.run(w, w, id, id).changes === 1;
    },
    clearHistory(w) {
      if (ownsScope(w)) clearHistory.run(w, w);
    },
    permission(w, origin, permission) {
      if (!validOrigin(origin) || !permissions.includes(permission) || !ownsScope(w)) return undefined;
      return libraryRow('permissions', findPermission.get(w, w, origin, permission), storage)?.decision;
    },
    setPermission(w, origin, permission, decision) {
      if (!validOrigin(origin) || !permissions.includes(permission) || !decisions.includes(decision)
          || !ownsScope(w)) return undefined;
      const row = setPermission.get(randomUUID(), origin, permission, decision, w, w);
      return libraryRow('permissions', row, storage);
    },
    download(w, entry) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
      const { id, path, status, time } = entry;
      if (!validID(id) || !validText(path) || !statuses.includes(status) || !validTime(time)
          || !ownsScope(w)) return undefined;
      const row = download.get(id, protectFilePath(path, storage), status, time, w, w);
      return libraryRow('downloads', row, storage);
    },
  };
}

module.exports = { createLibrary, librarySchema, purgeRemovedWorkspaces, validCiphertext, validateLibraryOwners };
