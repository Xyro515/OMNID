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

function loopback(url) {
  const host = url.hostname;
  return host === 'localhost' || host === 'localhost.' || host === '[::1]'
    || (isIPv4(host) && host.startsWith('127.'));
}

async function fetchIcon(session, candidate, page, signal) {
  const url = new URL(candidate, page);
  if (url.username || url.password) return;
  if (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && page.protocol === 'http:' && loopback(page) && loopback(url))) return;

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
  function clear() {
    clearTimeout(timer);
    pending?.abort();
    revision++;
    delete tab.favicon;
    delete tab.iconRevision;
  }
  contents.on('did-navigate', clear);
  contents.once('destroyed', clear);
  contents.on('page-favicon-updated', (_event, urls) => {
    const page = contents.getURL();
    if (!live() || !/^https?:/.test(page) || page !== tab.url) return;
    const hadIcon = !!tab.favicon;
    clear();
    if (hadIcon) publish();
    const token = revision;
    const candidates = urls.slice(0, 5).filter(url => typeof url === 'string' && url.length <= 32768);
    if (!candidates.length) return;
    const documentURL = new URL(page);
    timer = setTimeout(async () => {
      const stale = () => !live() || revision !== token || tab.error || contents.isDestroyed()
        || URL.parse(contents.getURL())?.origin !== documentURL.origin;
      if (stale()) return;
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      const timeout = setTimeout(() => controller.abort(), maxIconTime);
      try {
        for (const candidate of candidates) {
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
        if (pending === controller) pending = undefined;
      }
    }, 80);
  });
}

module.exports = { trackIcon };
