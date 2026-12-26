const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function validName(name) {
  return typeof name === 'string' && !!name.trim() && name.length <= 40
    && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name);
}

// Root stays the default profile. Only generated identifiers become path components.
function openProfiles(root) {
  const file = path.join(root, 'profiles.json');
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { current: 'default', list: [{ id: 'default', name: 'Default' }] };
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  if (!Array.isArray(data.list) || data.list[0]?.id !== 'default'
      || !data.list.some(row => row.id === data.current)
      || data.list.some(({id, name}, i) => !validName(name) || (i && (typeof id !== 'string' || !uuid.test(id))))
      || new Set(data.list.map(row => row.id)).size !== data.list.length) throw Error('Invalid profile registry');
  function save(next) {
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx', flush: true });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
    Object.assign(data, next);
  }
  const directory = data.current === 'default' ? root : path.join(root, 'Profiles', data.current);
  if (directory !== root) {
    fs.mkdirSync(directory, { recursive: true });
    if (fs.realpathSync(directory) !== path.join(fs.realpathSync(root), 'Profiles', data.current)) {
      throw Error('Unexpected profile path');
    }
  }
  return {
    current: data.current, directory,
    list: () => data.list.map(({ id, name }) => ({ id, name })),
    add(name) {
      if (!validName(name) || data.list.some(row => row.name.toLowerCase() === name.trim().toLowerCase())) {
        throw Error('Invalid profile name');
      }
      const id = randomUUID();
      save({ ...data, list: [...data.list, { id, name: name.trim() }] });
      return id;
    },
    select(id) {
      if (!data.list.some(row => row.id === id)) throw Error('Unknown profile');
      save({ ...data, current: id });
    },
  };
}

const domains = new Set([
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adnxs.com',
  'adsrvr.org', 'taboola.com', 'outbrain.com', 'amazon-adsystem.com', 'criteo.com',
  'google-analytics.com', 'analytics.google.com', 'hotjar.com', 'scorecardresearch.com',
  'clarity.ms', 'pixel.wp.com', 'bat.bing.com', 'ads.linkedin.com',
]);

// One filter per workspace session. No browsing log or online rule downloads.
function createFilter() {
  const exceptions = new Set();
  const counts = new Map();
  let enabled = true;
  function block(site, url, type) {
    if (!enabled || type === 'mainFrame' || !site || exceptions.has(site)) return false;
    const target = URL.parse(url);
    if (!target) return false;
    const adPath = /^\/(?:ads\/(?:banner|adserver)\.js|tracking\/pixel\.gif)$/.test(target.pathname);
    let host = target.hostname.toLowerCase().replace(/\.$/, '');
    while (adPath || host.includes('.')) {
      if (adPath || domains.has(host)) {
        counts.set(site, (counts.get(site) || 0) + 1);
        if (counts.size > 1000) counts.delete(counts.keys().next().value);
        return true;
      }
      host = host.slice(host.indexOf('.') + 1);
    }
    return false;
  }
  return {
    block,
    status: site => ({ site, enabled, excepted: exceptions.has(site), count: counts.get(site) || 0 }),
    enable(value) { enabled = value; },
    allow(site, value) { if (value) exceptions.add(site); else exceptions.delete(site); },
    install(partition) {
      partition.webRequest?.onBeforeSendHeaders({ urls: ['http://*/*','https://*/*'] }, (request, done) => {
        let cancel = false;
        try {
          const contents = request.webContents;
          const page = contents && !contents.isDestroyed() && contents.session === partition
            ? URL.parse(contents.getURL()) : null;
          if (page && /^https?:$/.test(page.protocol)) cancel = block(page.origin, request.url, request.resourceType);
        } catch { /* The page may have closed. */ }
        done({ cancel });
      });
    },
  };
}

module.exports = { openProfiles, createFilter, validName };
