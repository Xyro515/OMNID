const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const { defaultAppearance, parseAppearance } = require('./appearance.cjs');
const { pageURL, restore, snapshot } = require('./core.cjs');
const { defaults, parsePersonalization } = require('./personalization.cjs');
const { createLibrary, librarySchema, purgeRemovedWorkspaces, validCiphertext, validateLibraryOwners } =
  require('./library-store.cjs');

const databaseName = 'workspaces.sqlite';
const markerName = 'workspaces.sqlite.cutover';
const reservationName = 'workspaces.sqlite.pending';
const stagePrefix = '.workspaces-sqlite-';
const applicationID = 0x49425753;
const { wallpaperType } = require('./wallpaper.js');
const schemaVersion = 6;
const workspaceSchema = [
  `CREATE TABLE workspaces (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    label TEXT,
    archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
    deleting INTEGER NOT NULL CHECK (deleting IN (0, archived)),
    active_tab_id TEXT NOT NULL,
    FOREIGN KEY (id, active_tab_id) REFERENCES tabs (workspace_id, id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  `CREATE TABLE tabs (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id),
    position INTEGER NOT NULL CHECK (position >= 0),
    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
    origin TEXT NOT NULL,
    path_ciphertext TEXT,
    UNIQUE (workspace_id, id),
    UNIQUE (workspace_id, position)
  ) STRICT`,
  `CREATE TABLE preferences (
    key TEXT PRIMARY KEY CHECK (key = 'searchEngine'),
    value TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE restore_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active_workspace_id TEXT NOT NULL REFERENCES workspaces (id) DEFERRABLE INITIALLY DEFERRED,
    clean_exit INTEGER NOT NULL CHECK (clean_exit IN (0, 1)),
    window_x INTEGER,
    window_y INTEGER,
    window_width INTEGER,
    window_height INTEGER,
    window_maximized INTEGER
  ) STRICT`,
];
const themesSchema = `CREATE TABLE themes (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  theme TEXT NOT NULL CHECK (theme IN ('graphite', 'midnight', 'plum')),
  accent TEXT NOT NULL CHECK (accent IN ('rose', 'violet', 'blue', 'teal', 'amber', 'lime')),
  wallpaper TEXT NOT NULL CHECK (wallpaper IN ('twilight', 'aurora', 'orbit', 'solid')),
  clock TEXT NOT NULL CHECK (clock IN ('24h', '12h', 'hidden')),
  quick_links INTEGER NOT NULL CHECK (quick_links IN (0, 1)),
  reduce_motion INTEGER NOT NULL CHECK (reduce_motion IN (0, 1)),
  density TEXT NOT NULL CHECK (density IN ('comfortable', 'compact'))
) STRICT`;
const versionTwoSchema = [...workspaceSchema, ...librarySchema];
const versionThreeSchema = [...versionTwoSchema, themesSchema];
const organizationSchema = `CREATE TABLE tab_organization (
  workspace_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES workspaces (id),
  settings TEXT NOT NULL
) STRICT`;
const versionFourSchema = [...versionThreeSchema, organizationSchema];
const personalizationSchema = `CREATE TABLE workspace_personalization (
  workspace_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES workspaces (id) DEFERRABLE INITIALLY DEFERRED,
  settings TEXT NOT NULL
) STRICT`;
const versionFiveSchema = [...versionFourSchema, personalizationSchema];
const wallpaperSchema = `CREATE TABLE workspace_wallpapers (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces (id) DEFERRABLE INITIALLY DEFERRED,
  media BLOB NOT NULL CHECK(length(media) BETWEEN 12 AND 26214400)
) STRICT`;
const schema = [...versionFiveSchema, wallpaperSchema];
const schemas = new Map([
  [1, workspaceSchema], [2, versionTwoSchema], [3, versionThreeSchema], [4, versionFourSchema], [5, versionFiveSchema], [6, schema],
]);

function appearanceValues({ theme, accent, wallpaper, clock, quickLinks, reduceMotion, density }) {
  return [theme, accent, wallpaper, clock, Number(quickLinks), Number(reduceMotion), density];
}

function seedAppearance(db) {
  db.prepare('INSERT INTO themes VALUES (1, ?, ?, ?, ?, ?, ?, ?)').run(...appearanceValues(defaultAppearance));
}

function writeAppearance(db, appearance) {
  const { changes } = db.prepare(`UPDATE themes SET theme = ?, accent = ?, wallpaper = ?, clock = ?,
    quick_links = ?, reduce_motion = ?, density = ? WHERE id = 1`).run(...appearanceValues(appearance));
  if (changes !== 1) throw new Error('Missing appearance settings');
}

function readAppearance(db) {
  const row = db.prepare('SELECT * FROM themes WHERE id = 1').get();
  if (!row) throw new Error('Missing appearance settings');
  const { theme, accent, wallpaper, clock, quick_links, reduce_motion, density } = row;
  if (![0, 1].includes(quick_links) || ![0, 1].includes(reduce_motion)) {
    throw new Error('Invalid appearance settings');
  }
  const appearance = parseAppearance({
    theme, accent, wallpaper, clock, quickLinks: Boolean(quick_links), reduceMotion: Boolean(reduce_motion), density,
  });
  if (!appearance) throw new Error('Invalid appearance settings');
  return appearance;
}

function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    write();
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function openDatabase(filename) {
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true });
  try {
    db.exec('PRAGMA synchronous = EXTRA; PRAGMA trusted_schema = OFF');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function livePath(value) {
  const url = pageURL(value);
  if (!url || url === 'about:blank') return url;
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

function restorePaths(saved, storage) {
  const failed = new Set();
  const protectedTabs = new Map();
  const live = restore(saved, {
    isEncryptionAvailable: () => true,
    decryptString(bytes) {
      try {
        if (storage?.isEncryptionAvailable()) return storage.decryptString(bytes);
      } catch {
        // Retain the ciphertext when the OS cannot currently decrypt it.
      }
      failed.add(bytes.toString('base64'));
    },
  });
  if (!live) throw new Error('Invalid workspace metadata');

  const ciphertexts = new Map(saved.workspaces.flatMap(workspace =>
    workspace.tabs.map(tab => [tab.id, tab.pathCiphertext])));
  for (const { tabs } of live.workspaces) {
    for (const tab of tabs) {
      const ciphertext = ciphertexts.get(tab.id);
      if (!validCiphertext(ciphertext) || tab.url === 'about:blank') continue;
      const origin = new URL(tab.url).origin + '/';
      if (tab.url !== origin || failed.has(ciphertext)) {
        protectedTabs.set(tab.id, { url: tab.url, ciphertext });
      }
    }
  }
  return { live, protectedTabs };
}

function prepareState(value, storage, previousPaths = new Map()) {
  const saved = snapshot(value, storage);
  const state = restore(saved);
  if (!state) throw new Error('Invalid workspace metadata');

  const liveURLs = new Map(value.workspaces.flatMap(workspace =>
    workspace.tabs.map(tab => [tab.id, livePath(tab.url)])));
  const encrypted = new Map(saved.workspaces.flatMap(workspace =>
    workspace.tabs.map(tab => [tab.id, tab.pathCiphertext])));
  const paths = new Map();
  for (const { tabs } of state.workspaces) {
    for (const tab of tabs) {
      const url = liveURLs.get(tab.id);
      const previous = previousPaths.get(tab.id);
      const ciphertext = previous && previous.url === url ? previous.ciphertext : encrypted.get(tab.id);
      if (validCiphertext(ciphertext)) {
        tab.pathCiphertext = ciphertext;
        paths.set(tab.id, { url, ciphertext });
      }
    }
  }
  return { state, paths };
}

function writeState(db, state) {
  purgeRemovedWorkspaces(db, state.workspaces);
  db.exec('DELETE FROM tab_organization; DELETE FROM tabs; DELETE FROM workspaces');
  const insertWorkspace = db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const insertTab = db.prepare('INSERT INTO tabs VALUES (?, ?, ?, ?, ?, ?)');
  const insertOrganization = db.prepare('INSERT INTO tab_organization VALUES (?, ?)');
  state.workspaces.forEach((workspace, position) => {
    insertWorkspace.run(workspace.id, position, workspace.name, workspace.color, workspace.label ?? null,
      Number(workspace.archived), Number(workspace.deleting), workspace.active);
    workspace.tabs.forEach((tab, tabPosition) => {
      insertTab.run(tab.id, workspace.id, tabPosition, Number(Boolean(tab.pinned)), tab.url, tab.pathCiphertext ?? null);
    });
    const { groups, emoji, vertical } = workspace;
    if (groups || emoji || vertical) insertOrganization.run(workspace.id, JSON.stringify({ groups, emoji, vertical }));
  });
  // The deferred reference retains rows through snapshot replacement for surviving workspace IDs.
  db.exec(`DELETE FROM workspace_wallpapers AS entry
    WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = entry.workspace_id AND id COLLATE BINARY = entry.workspace_id)`);
  db.exec(`DELETE FROM workspace_personalization AS entry
    WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = entry.workspace_id AND id COLLATE BINARY = entry.workspace_id)`);
  db.prepare("UPDATE preferences SET value = ? WHERE key = 'searchEngine'").run(state.searchEngine);
  db.prepare('UPDATE restore_state SET active_workspace_id = ? WHERE id = 1').run(state.active);
}

function validateWindow(bounds) {
  const { x, y, width, height, maximized } = bounds;
  if (![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0
      || typeof maximized !== 'boolean') throw new Error('Invalid window metadata');
  return { x, y, width, height, maximized };
}

function readWindow(row) {
  const { window_x: x, window_y: y, window_width: width, window_height: height, window_maximized: flag } = row;
  if ([x, y, width, height, flag].every(value => value === null)) return null;
  if (flag !== 0 && flag !== 1) throw new Error('Invalid window metadata');
  return validateWindow({ x, y, width, height, maximized: Boolean(flag) });
}

function readOrganization(db, byWorkspace) {
  for (const { workspace_id: id, settings } of db.prepare('SELECT * FROM tab_organization').iterate()) {
    const workspace = byWorkspace.get(id);
    const metadata = JSON.parse(settings);
    if (!workspace || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new Error('Invalid tab organization metadata');
    }
    const keys = Object.keys(metadata);
    if (!keys.length || keys.some(key => !['groups', 'emoji', 'vertical'].includes(key))) {
      throw new Error('Invalid tab organization metadata');
    }
    Object.assign(workspace, metadata);
  }
}

function readPersonalization(settings) {
  const value = JSON.parse(settings);
  const parsed = parsePersonalization(value);
  if (!parsed || !isDeepStrictEqual(parsed, value)) throw new Error('Invalid personalization settings');
  return parsed;
}

function readState(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const expectedSchema = schemas.get(version);
  const objects = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL').all().map(row => row.sql);
  if (db.prepare('PRAGMA application_id').get().application_id !== applicationID
      || !expectedSchema
      || db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete'
      || !isDeepStrictEqual(objects.sort(), [...expectedSchema].sort())) throw new Error('Unknown workspace database');
  const checks = db.prepare('PRAGMA quick_check').all();
  if (checks.length !== 1 || checks[0].quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Invalid workspace database');
  }
  if (version >= 2) validateLibraryOwners(db);
  const appearance = version >= 3 ? readAppearance(db) : defaultAppearance;

  const row = db.prepare('SELECT * FROM restore_state WHERE id = 1').get();
  const preferences = db.prepare("SELECT value FROM preferences WHERE key = 'searchEngine'").get();
  if (!row || !preferences) throw new Error('Missing workspace metadata');
  if (row.clean_exit !== 0 && row.clean_exit !== 1) throw new Error('Invalid workspace exit marker');
  const saved = { active: row.active_workspace_id, searchEngine: preferences.value, workspaces: [] };
  const paths = new Map();
  const byWorkspace = new Map();
  for (const item of db.prepare('SELECT * FROM workspaces ORDER BY position').iterate()) {
    const workspace = { id: item.id, name: item.name, active: item.active_tab_id, color: item.color,
      ...(item.label === null ? {} : { label: item.label }), archived: Boolean(item.archived),
      deleting: Boolean(item.deleting), tabs: [] };
    if (item.position !== saved.workspaces.length) throw new Error('Invalid workspace positions');
    if (![0, 1].includes(item.archived) || ![0, item.archived].includes(item.deleting)) {
      throw new Error('Invalid workspace lifecycle');
    }
    saved.workspaces.push(workspace);
    byWorkspace.set(item.id, workspace);
  }

  for (const item of db.prepare('SELECT * FROM tabs ORDER BY workspace_id, position').iterate()) {
    const workspace = byWorkspace.get(item.workspace_id);
    if (!workspace || item.position !== workspace.tabs.length) throw new Error('Invalid tab positions');
    if (item.pinned !== 0 && item.pinned !== 1) throw new Error('Invalid tab pin');
    const url = pageURL(item.origin);
    if (!url) throw new Error('Invalid tab origin');
    const blank = url === 'about:blank';
    if (item.path_ciphertext !== null) {
      if (blank || !validCiphertext(item.path_ciphertext)) throw new Error('Invalid protected tab path');
      paths.set(item.id, item.path_ciphertext);
    }
    workspace.tabs.push({ id: item.id, url: item.origin, title: blank ? 'New tab' : new URL(url).host,
      ...(item.pinned ? { pinned: true } : {}) });
  }

  if (version >= 4) readOrganization(db, byWorkspace);
  if (version >= 5) {
    for (const { workspace_id: id, settings } of db.prepare('SELECT * FROM workspace_personalization').iterate()) {
      if (!byWorkspace.has(id)) throw new Error('Invalid personalization workspace reference');
      readPersonalization(settings);
    }
  }
  if (!isDeepStrictEqual(restore(saved), saved)) throw new Error('Invalid workspace metadata');
  for (const { tabs } of saved.workspaces) {
    for (const tab of tabs) {
      if (paths.has(tab.id)) tab.pathCiphertext = paths.get(tab.id);
    }
  }
  return { version, saved, appearance, windowState: readWindow(row), unclean: row.clean_exit === 0 };
}

function entry(filename, directory = false) {
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false, bigint: true });
  if (stat && !(directory ? stat.isDirectory() : stat.isFile())) throw new Error('Invalid workspace storage entry');
  return stat;
}

function syncDirectory(directory) {
  // Node cannot open directory handles on Windows. SQLite and the marker file still flush their data there.
  if (process.platform === 'win32') return;
  const handle = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

function checkSidecars(filename, installed) {
  for (const suffix of ['-journal', '-wal', '-shm']) {
    if (entry(filename + suffix) && (!installed || suffix !== '-journal')) {
      throw new Error('Unexpected workspace database sidecar');
    }
  }
}

function sameEntry(first, second) {
  return first && second && first.dev === second.dev && first.ino === second.ino;
}

function stageLocation(directory, marker) {
  const stageName = fs.readFileSync(marker, 'utf8');
  if (!/^\.workspaces-sqlite-[a-zA-Z0-9]{6}$/.test(stageName)) throw new Error('Invalid workspace cutover marker');
  const stage = path.join(directory, stageName);
  const stagedMarker = path.join(stage, markerName);
  const stageMarkerStat = entry(stage, true) && entry(stagedMarker);
  return { stage, stagedMarker, owned: sameEntry(stageMarkerStat, entry(marker)) };
}

function installStage(directory, filename, marker, installed) {
  const { stage, stagedMarker, owned } = stageLocation(directory, marker);
  const stagedDatabase = path.join(stage, databaseName);
  const staged = owned && entry(stagedDatabase);
  if (!installed) {
    if (!staged) throw new Error('Workspace database is missing after cutover');
    checkSidecars(stagedDatabase, false);
    const db = openDatabase(stagedDatabase);
    try {
      readState(db);
    } finally {
      db.close();
    }
    fs.linkSync(stagedDatabase, filename);
    syncDirectory(directory);
  } else if (staged && !sameEntry(staged, installed)) {
    throw new Error('Workspace database conflicts with staged cutover');
  }
  if (!owned) return;

  if (staged) fs.unlinkSync(stagedDatabase);
  fs.unlinkSync(stagedMarker);
  syncDirectory(stage);
  if (fs.readdirSync(stage).length === 0) fs.rmdirSync(stage);
  syncDirectory(directory);
}

function reserveStage(directory, reservation) {
  const stage = fs.mkdtempSync(path.join(directory, stagePrefix));
  const stagedMarker = path.join(stage, markerName);
  fs.writeFileSync(stagedMarker, path.basename(stage), { flag: 'wx', flush: true });
  syncDirectory(stage);
  fs.linkSync(stagedMarker, reservation);
  return { stage, stagedMarker };
}

function readInitialState(directory, freshState, storage) {
  const legacy = path.join(directory, 'workspaces.json');
  if (!entry(legacy)) return prepareState(freshState(), storage).state;
  const { live, protectedTabs } = restorePaths(JSON.parse(fs.readFileSync(legacy, 'utf8')), storage);
  return prepareState(live, undefined, protectedTabs).state;
}

function completeStage(directory, marker, reservation, freshState, storage) {
  let initial;
  let location;
  if (entry(reservation)) {
    location = stageLocation(directory, reservation);
    if (!location.owned) throw new Error('Missing workspace staging reservation');
  } else {
    initial = readInitialState(directory, freshState, storage);
    location = reserveStage(directory, reservation);
  }

  // Persist the reservation before SQLite can write any workspace metadata.
  syncDirectory(directory);
  const { stage, stagedMarker } = location;
  const stagedDatabase = path.join(stage, databaseName);
  checkSidecars(stagedDatabase, entry(stagedDatabase));
  const db = openDatabase(stagedDatabase);
  try {
    // A hot rollback journal leaves an empty schema. A committed stage can be published as-is.
    if (db.prepare('PRAGMA application_id').get().application_id === 0
        && db.prepare('PRAGMA user_version').get().user_version === 0
        && db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete'
        && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      initial ??= readInitialState(directory, freshState, storage);
      transaction(db, () => {
        db.exec(`${schema.join(';')}; PRAGMA application_id = ${applicationID}; PRAGMA user_version = ${schemaVersion};`);
        seedAppearance(db);
        db.exec("INSERT INTO preferences VALUES ('searchEngine', 'google')");
        db.prepare('INSERT INTO restore_state (id, active_workspace_id, clean_exit) VALUES (1, ?, 1)').run(initial.active);
        writeState(db, initial);
      });
    } else {
      readState(db);
    }
  } finally {
    db.close();
  }
  checkSidecars(stagedDatabase, false);
  syncDirectory(stage);
  // Cutover is published only after the initial transaction commits.
  fs.linkSync(stagedMarker, marker);
}

function openStore(profileDirectory, freshState, pathStorage) {
  fs.mkdirSync(profileDirectory, { recursive: true });
  const filename = path.join(profileDirectory, databaseName);
  const marker = path.join(profileDirectory, markerName);
  const reservation = path.join(profileDirectory, reservationName);
  const installed = entry(filename);
  checkSidecars(filename, installed);
  if (!entry(marker)) {
    if (installed) throw new Error('Workspace database has no cutover marker');
    completeStage(profileDirectory, marker, reservation, freshState, pathStorage);
  }
  const reserved = entry(reservation);
  if (reserved) {
    if (!sameEntry(reserved, entry(marker))) throw new Error('Workspace cutover conflicts with staging reservation');
    syncDirectory(profileDirectory);
    fs.unlinkSync(reservation);
    syncDirectory(profileDirectory);
  }
  installStage(profileDirectory, filename, marker, installed);

  const db = openDatabase(filename);
  try {
    const { version, saved, appearance, windowState, unclean } = readState(db);
    const { live: state, protectedTabs } = restorePaths(saved, pathStorage);
    let previous = saved;
    let paths = protectedTabs;
    let currentAppearance = appearance;
    transaction(db, () => {
      if (version === 1) db.exec(librarySchema.join(';'));
      if (version < 3) {
        db.exec(themesSchema);
        seedAppearance(db);
      }
      if (version < 4) db.exec(organizationSchema);
      if (version < 5) db.exec(personalizationSchema);
      if (version < 6) {
        db.exec(wallpaperSchema);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      }
      db.exec(`UPDATE downloads SET status = 'interrupted' WHERE status = 'progressing';
        UPDATE restore_state SET clean_exit = 0 WHERE id = 1 AND clean_exit = 1`);
    });
    const personalizationRow = db.prepare(`SELECT entry.settings FROM workspaces AS owner
      LEFT JOIN workspace_personalization AS entry ON owner.id COLLATE BINARY = entry.workspace_id
      WHERE owner.id = ? AND owner.id COLLATE BINARY = ?`);
    return {
      state, windowState, unclean, library: createLibrary(db, pathStorage),
      get appearance() { return { ...currentAppearance }; },
      saveAppearance(value) {
        const next = parseAppearance(value);
        if (!next) throw new Error('Invalid appearance settings');
        transaction(db, () => writeAppearance(db, next));
        currentAppearance = next;
      },
      personalization(workspaceId) {
        if (typeof workspaceId !== 'string') return undefined;
        const row = personalizationRow.get(workspaceId, workspaceId);
        if (row) return row.settings === null ? defaults() : readPersonalization(row.settings);
      },
      wallpaper(workspaceId) {
        const data = db.prepare('SELECT media FROM workspace_wallpapers WHERE workspace_id = ?').get(workspaceId)?.media;
        return wallpaperType(data) ? data : null;
      },
      savePersonalization(workspaceId, value, appearance, wallpaper) {
        if (wallpaper != null && !wallpaperType(wallpaper)) throw new Error('Invalid wallpaper');
        if (typeof workspaceId !== 'string') throw new Error('Invalid workspace ID');
        const next = parsePersonalization(value);
        if (!next) throw new Error('Invalid personalization settings');
        const nextAppearance = appearance === undefined ? undefined : parseAppearance(appearance);
        if (nextAppearance === null) throw new Error('Invalid appearance settings');
        transaction(db, () => {
          const { changes } = db.prepare(`INSERT INTO workspace_personalization (workspace_id, settings)
            SELECT id, ? FROM workspaces WHERE id = ? AND id COLLATE BINARY = ?
            ON CONFLICT(workspace_id) DO UPDATE SET settings = excluded.settings`)
            .run(JSON.stringify(next), workspaceId, workspaceId);
          if (changes !== 1) throw new Error('Invalid workspace ID');
          if (wallpaper === null) {
            db.prepare('DELETE FROM workspace_wallpapers WHERE workspace_id = ?').run(workspaceId);
          } else if (wallpaper !== undefined) {
            db.prepare(`INSERT INTO workspace_wallpapers VALUES (?, ?)
              ON CONFLICT(workspace_id) DO UPDATE SET media = excluded.media`).run(workspaceId, wallpaper);
          }
          if (nextAppearance) writeAppearance(db, nextAppearance);
        });
        if (nextAppearance) currentAppearance = nextAppearance;
      },
      save(nextState) {
        const next = prepareState(nextState, pathStorage, paths);
        if (!isDeepStrictEqual(previous, next.state)) transaction(db, () => writeState(db, next.state));
        previous = next.state;
        paths = next.paths;
      },
      saveWindow(bounds) {
        const { x, y, width, height, maximized } = validateWindow(bounds);
        db.prepare(`UPDATE restore_state SET window_x = ?, window_y = ?, window_width = ?, window_height = ?,
          window_maximized = ? WHERE id = 1`).run(x, y, width, height, Number(maximized));
      },
      close(clean = false) {
        try {
          if (clean === true) db.exec('UPDATE restore_state SET clean_exit = 1 WHERE id = 1');
        } finally {
          db.close();
        }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openStore };
