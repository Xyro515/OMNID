const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const source = 'https://raw.githubusercontent.com/Xyro515/OMNID/main/src/shield-hosts.txt';
function parseRules(text) {
  const rules = new Map();
  if (text.length > 65536) throw Error('Shield list too large');
  for (const line of text.trim().split(/\r?\n/)) {
    const match = /^(strict )?((?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,24})$/.exec(line);
    if (!match || match[2].length > 253) throw Error('Invalid Shield domain');
    rules.set(match[2], match[1] ? 2 : 1);
  }
  if (!rules.has('doubleclick.net')) throw Error('Incomplete Shield list');
  return rules;
}
const bundled = parseRules(fs.readFileSync(path.join(__dirname, 'shield-hosts.txt'), 'utf8'));
const digest = site => createHash('sha256').update(site).digest('hex');
const youtube = host => /(^|\.)youtube(?:-nocookie)?\.com$/.test(host);
const ads = /^\/(?:ads\/(?:banner|adserver)\.js|tracking\/pixel\.gif)$/;
const videoAds = /^\/(?:api\/stats\/ads|pagead|youtubei\/v1\/player\/ad_break)(?:\/|$)/;
const strictAds = /^\/(?:adserver|adsystem|adservice|adverts|advertisements|tracking\/pixel|doubleclick)(?:\/|$)/;

function createFilter(file, download = globalThis.fetch) {
  let mode = 'standard', exceptions = new Set(), updates = false, updated = 0, extra = '';
  let rules = bundled, pending, disposed = false;
  const counts = new Map();
  let total = 0;
  if (file && fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (['standard','strict','off'].includes(saved.mode)) mode = saved.mode;
      if (Array.isArray(saved.exceptions)) exceptions = new Set(saved.exceptions.filter(s => /^[a-f0-9]{64}$/.test(s)));
      if (saved.updates === true && typeof saved.extra === 'string') {
        if (saved.extra) rules = new Map([...parseRules(saved.extra), ...bundled]);
        updates = true;
        extra = saved.extra;
        if (Number.isSafeInteger(saved.updated)) updated = saved.updated;
      }
    } catch { /* Keep local protection available even if the cache is unreadable. */ }
  }
  function save(changes) {
    if (!file || disposed) return;
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify({ mode, exceptions: [...exceptions], updates, updated, extra, ...changes }),
        { flag: 'wx', flush: true });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  async function refresh() {
    if (!updates || disposed || pending || Date.now() - updated < 86400000) return;
    const controller = pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await download(source, { signal: controller.signal, redirect: 'error', credentials: 'omit' });
      if (!res.ok) return;
      let text = '';
      for await (const chunk of res.body) {
        if (text.length + chunk.length > 65536) return;
        text += Buffer.from(chunk).toString('utf8');
      }
      const next = new Map([...parseRules(text), ...bundled]);
      if (!updates || disposed || controller.signal.aborted) return;
      const now = Date.now();
      save({ extra: text, updated: now });
      extra = text;
      updated = now;
      rules = next;
    } catch { /* Offline or invalid update. Keep the last working list. */ }
    finally { clearTimeout(timeout); if (pending === controller) pending = undefined; }
  }
  const excepted = site => !!site && exceptions.size > 0 && exceptions.has(digest(site));
  const active = site => !disposed && mode !== 'off' && site && !excepted(site);
  function block(site, url, type) {
    if (type === 'mainFrame' || !active(site)) return false;
    const target = URL.parse(url);
    if (!target || !/^https?:$/.test(target.protocol)) return false;
    let host = target.hostname.replace(/\.$/, '');
    const route = target.pathname;
    let match = ads.test(route) || (youtube(host) && videoAds.test(route)) ||
      (mode === 'strict' && strictAds.test(route));
    while (!match && host.includes('.')) {
      match = rules.get(host) <= (mode === 'strict' ? 2 : 1);
      host = host.slice(host.indexOf('.') + 1);
    }
    if (!match) return false;
    counts.set(site, (counts.get(site) || 0) + 1);
    if (counts.size > 1000) counts.delete(counts.keys().next().value);
    total++;
    return true;
  }
  function setMode(value) {
    if (!['standard','strict','off'].includes(value)) throw Error('Unknown mode');
    save({ mode: value });
    mode = value;
  }
  function origin(contents) {
    const page = URL.parse(contents.getURL());
    return page && /^https?:$/.test(page.protocol) ? page.origin : null;
  }
  return {
    block, refresh, mode: setMode,
    status: site => ({ site, mode, enabled: mode !== 'off', excepted: excepted(site),
      count: counts.get(site) || 0, total, updates, updated }),
    enable(value) { setMode(value ? 'standard' : 'off'); },
    allow(site, value) {
      const next = new Set(exceptions);
      if (value) next.add(digest(site)); else next.delete(digest(site));
      save({ exceptions: [...next] });
      exceptions = next;
    },
    auto(value) {
      if (!file || typeof value !== 'boolean') throw Error('Invalid Shield setting');
      save({ updates: value, extra: '', updated: 0 });
      updates = value;
      extra = '';
      updated = 0;
      rules = bundled;
      pending?.abort();
      pending = undefined;
      return refresh();
    },
    remove() {
      disposed = true;
      pending?.abort();
      if (file) fs.rmSync(file, { force: true });
    },
    popup(contents, url) { return block(origin(contents), url, 'popup'); },
    attach(contents) {
      contents.on('will-redirect', event => {
        if (event.isMainFrame && block(origin(contents), event.url, 'redirect')) event.preventDefault();
      });
      contents.on('dom-ready', () => {
        const site = origin(contents);
        if (!active(site)) return;
        let selectors = youtube(new URL(site).hostname)
          ? 'ytd-ad-slot-renderer,ytd-promoted-sparkles-web-renderer,ytm-promoted-sparkles-web-renderer,ytd-display-ad-renderer,#masthead-ad,.ytp-ad-overlay-container' : '';
        if (mode === 'strict') selectors += (selectors ? ',' : '') + 'ins.adsbygoogle,[data-ad-slot],iframe[id^="google_ads_iframe_"]';
        if (selectors) contents.insertCSS(selectors + '{display:none!important}', { cssOrigin:'user' }).catch(() => {});
      });
    },
    install(partition) {
      refresh();
      partition.webRequest?.onBeforeSendHeaders({ urls: ['http://*/*','https://*/*'] }, (request, done) => {
        let cancel = false;
        try {
          const contents = request.webContents;
          if (contents && !contents.isDestroyed() && contents.session === partition) {
            cancel = block(origin(contents), request.url, request.resourceType);
          }
        } catch { /* A tab may have closed. */ }
        done({ cancel });
      });
    },
  };
}

module.exports = { createFilter, parseRules };
