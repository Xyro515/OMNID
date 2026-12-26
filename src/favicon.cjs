const { isIPv4 } = require('node:net');

// Decode in the owning page's isolated world. The trusted shell only receives
// a fixed-size pixel buffer, never a remote URL, SVG, or page-supplied markup.
async function pixels({ mime, base64 }) {
  let image;
  if (mime === 'image/svg+xml') {
    image = new Image(32, 32);
    image.src = 'data:' + mime + ';base64,' + base64;
    await image.decode();
  } else {
    // Byte-backed raster decoding also works when the page's CSP blocks data URLs.
    const bytes = Uint8Array.fromBase64(base64);
    image = await createImageBitmap(new Blob([bytes], { type: mime }), { resizeWidth: 32, resizeHeight: 32 });
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, 32, 32);
  image.close?.();
  return context.getImageData(0, 0, 32, 32).data.buffer;
}

const maxIconBytes = 256 * 1024;
const maxIconTime = 2500;
const maxCandidates = 5;
const maxURLLength = 32768;

function findIconLinks(maxCandidates, maxURLLength) {
  const links = document.getElementsByTagName('link');
  const candidates = new Set();
  for (let i = 0; i < Math.min(links.length, 128) && candidates.size < maxCandidates; i++) {
    const link = links[i];
    const rel = link.rel;
    if (!rel || rel.length > 256 || !/(^|[\t\n\f\r ])icon($|[\t\n\f\r ])/i.test(rel)) continue;
    const href = link.getAttribute('href');
    if (!href || href.length > maxURLLength || !href.trim()) continue;
    const url = link.href;
    if (url && url.length <= maxURLLength) candidates.add(url);
  }
  return [...candidates];
}

function boundedCandidates(urls) {
  if (!Array.isArray(urls)) return [];
  return urls.slice(0, maxCandidates).filter(url => typeof url === 'string' && url.length <= maxURLLength && url.trim());
}

function loopback(url) {
  const host = url.hostname;
  return host === 'localhost' || host === 'localhost.' || host === '[::1]'
    || (isIPv4(host) && host.startsWith('127.'));
}

function dataIcon(url) {
  const source = url.href.split('#', 1)[0];
  const separator = source.indexOf(',');
  if (separator === -1) return;
  const type = source.slice(5, separator).trim();
  const mime = type.split(';', 1)[0].trim().toLowerCase();
  if (!/^image\/[a-z0-9.+-]+$/.test(mime)) return;
  const payload = source.slice(separator + 1).replace(/%([0-9a-f]{2})/gi,
    (_escape, hex) => String.fromCharCode(parseInt(hex, 16)));
  const bytes = Buffer.from(/;base64$/i.test(type) ? atob(payload) : payload, 'latin1');
  if (bytes.length && bytes.length <= maxIconBytes) return { mime, base64: bytes.toString('base64') };
}

async function fetchIcon(session, candidate, page, signal) {
  const url = new URL(candidate, page);
  if (url.protocol === 'data:') return dataIcon(url);
  if (url.username || url.password) return;
  // Keep local development icons available across loopback ports.
  const allowedHTTP = url.protocol === 'http:' && page.protocol === 'http:'
    && (url.origin === page.origin || (loopback(page) && loopback(url)));
  if (url.protocol !== 'https:' && !allowedHTTP) return;

  const response = await session.fetch(url.href, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
  });
  if (!response.body) return;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > maxIconBytes) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxIconBytes) return;
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (!size) return;
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  // The bitmap decoder sniffs raster formats. SVG needs its declared image type.
  const mime = type === 'image/svg+xml' ? type : 'image/png';
  return { mime, base64: Buffer.concat(chunks, size).toString('base64') };
}

let nextIcon = 1;

function trackIcon(contents, tab, live, publish) {
  let revision = 0;
  let timer, pending;
  let finished = false;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    pending?.abort();
    pending = undefined;
    revision++;
  }

  function clearPixels() {
    delete tab.favicon;
    delete tab.iconRevision;
  }

  function currentPage() {
    if (!live() || contents.isDestroyed() || tab.error) return;
    const page = contents.getURL();
    if (page === tab.url && /^https?:/.test(page)) return URL.parse(page);
  }

  function fallback(documentURL) {
    if (finished && !tab.favicon && timer === undefined && !pending) schedule(documentURL);
  }

  function schedule(documentURL, eventCandidates) {
    const token = revision;
    timer = setTimeout(async () => {
      timer = undefined;
      const stale = () => !live() || revision !== token || tab.error || contents.isDestroyed()
        || URL.parse(contents.getURL())?.origin !== documentURL.origin;
      if (stale()) return;
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      const timeout = setTimeout(() => controller.abort(), maxIconTime);
      try {
        let candidates = eventCandidates;
        if (!candidates) {
          let links;
          try {
            const code = `(${findIconLinks.toString()})(${maxCandidates}, ${maxURLLength})`;
            links = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
          } catch { /* An unavailable document can still have a conventional icon. */ }
          candidates = [...boundedCandidates(links), new URL('/favicon.ico', documentURL).href];
        }
        for (const candidate of new Set(candidates)) {
          if (signal.aborted || stale()) return;
          try {
            const source = await fetchIcon(contents.session, candidate, documentURL, signal);
            if (signal.aborted || stale()) return;
            if (!source) continue;
            const code = '(' + pixels.toString() + ')(' + JSON.stringify(source) + ')';
            const buffer = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
            if (signal.aborted || stale()) return;
            if (buffer?.byteLength !== 4096) continue;
            tab.favicon = new Uint8Array(buffer);
            tab.iconRevision = nextIcon++;
            publish();
            return;
          } catch { /* Try another site-provided size or format. */ }
        }
      } finally {
        clearTimeout(timeout);
        if (pending === controller) {
          pending = undefined;
          if (eventCandidates && !stale()) fallback(documentURL);
        }
      }
    }, 80);
  }

  contents.on('did-navigate', () => {
    cancel();
    clearPixels();
    finished = false;
  });
  contents.once('destroyed', cancel);
  contents.on('did-finish-load', () => {
    // Chromium can omit the favicon event when the new document uses the same icon URL.
    const page = currentPage();
    if (!page) return;
    finished = true;
    fallback(page);
  });
  contents.on('page-favicon-updated', (_event, urls) => {
    const page = currentPage();
    if (!page) return;
    const candidates = boundedCandidates(urls);
    if (!candidates.length) return;
    const hadIcon = !!tab.favicon;
    cancel();
    clearPixels();
    if (hadIcon) publish();
    schedule(page, candidates);
  });
}

module.exports = { trackIcon };
