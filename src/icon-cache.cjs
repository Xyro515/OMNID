const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const batchSize = 512;
const maxBatchBytes = 8 * 1024 * 1024;

// Optional thumbnails for lazy tabs. Never load a page or request an icon on restore.
function createIconCache(directory, storage, getState) {
  const file = path.join(directory, 'tab-icons.bin');
  let timer, saved;
  function* entries() {
    for (const workspace of getState().workspaces) {
      if (workspace.deleting) continue;
      for (const tab of workspace.tabs) {
        const url = URL.parse(tab.url);
        if (url && ['http:', 'https:'].includes(url.protocol)) {
          yield [JSON.stringify([workspace.id, tab.id, url.origin]), tab];
        }
      }
    }
  }
  try {
    if (!storage?.isEncryptionAvailable()) return;
  } catch { return; }

  function restore() {
    const tabs = new Map(entries());
    if (!tabs.size) return;
    const fd = fs.openSync(file, 'r');
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return;
      let remaining = stat.size;
      // Each batch starts with its ciphertext length. Stale cache data cannot set the read budget.
      const header = Buffer.alloc(4);
      // Allow one stale batch if a crash followed tab closures before the next flush.
      const batches = Math.ceil(tabs.size / batchSize) + 1;
      for (let i = 0; i < batches && tabs.size && remaining >= header.length; i++) {
        if (fs.readSync(fd, header) !== header.length) break;
        remaining -= header.length;
        const length = header.readUInt32BE();
        if (!length || length > maxBatchBytes || length > remaining) break;
        const encrypted = Buffer.alloc(length);
        if (fs.readSync(fd, encrypted) !== length) break;
        remaining -= length;
        const rows = JSON.parse(storage.decryptString(encrypted));
        if (!Array.isArray(rows) || !rows.length || rows.length > batchSize) break;
        for (const row of rows) {
          if (!Array.isArray(row) || row.length !== 2) continue;
          const [key, value] = row;
          const tab = tabs.get(key);
          if (!tab || typeof value !== 'string' || value.length !== 5464) continue;
          const pixels = Buffer.from(value, 'base64');
          if (pixels.length !== 4096) continue;
          tab.favicon = new Uint8Array(pixels);
          tab.iconRevision = -1;
          tabs.delete(key);
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  try { restore(); } catch { /* A corrupt or unavailable cache cannot prevent startup. */ }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    try {
      const rows = [];
      for (const [key, tab] of entries()) {
        if (!tab.error && tab.favicon?.byteLength === 4096) {
          rows.push([key, tab]);
        }
      }
      const signature = JSON.stringify(rows.map(([key, tab]) => [key, tab.iconRevision]));
      if (signature === saved) return;
      if (!rows.length) {
        fs.rmSync(file, { force: true });
      } else {
        const temp = file + '.' + randomUUID();
        const fd = fs.openSync(temp, 'wx', 0o600);
        try {
          try {
            const header = Buffer.alloc(4);
            for (let start = 0; start < rows.length; start += batchSize) {
              const batch = rows.slice(start, start + batchSize).map(([key, tab]) =>
                [key, Buffer.from(tab.favicon).toString('base64')]);
              const encrypted = storage.encryptString(JSON.stringify(batch));
              if (!encrypted.length || encrypted.length > maxBatchBytes) throw new Error('Invalid icon cache batch size');
              header.writeUInt32BE(encrypted.length);
              fs.writeFileSync(fd, header);
              fs.writeFileSync(fd, encrypted);
            }
          } finally {
            fs.closeSync(fd);
          }
          fs.renameSync(temp, file);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
      saved = signature;
    } catch { /* Best effort only. Retry on the next change or shutdown. */ }
  }

  return { flush, schedule() { timer ??= setTimeout(flush, 500); } };
}

module.exports = { createIconCache };
