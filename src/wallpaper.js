// Shared by the trusted shell and storage. Never use a file name as the media type.
function wallpaperType(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > 25 * 1024 * 1024) return null;
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('\x1a\x45\xdf\xa3')) return 'video/webm';
  if (header.slice(4, 8) === 'ftyp') return 'video/mp4';
  return null;
}

if (typeof module !== 'undefined') module.exports = { wallpaperType };

function setupWallpaper(call, live, enable) {
  const file = $('wallpaper-file');
  const status = $('wallpaper-status');
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let checking = false;
  let saved, draft, revision = 0, selection = 0, playing, error = '';
  const current = () => draft === undefined ? saved : draft;

  function create(bytes) {
    const type = wallpaperType(bytes);
    if (!type) throw Error();
    const el = document.createElement(type === 'image/gif' ? 'img' : 'video');
    el.className = 'custom-wallpaper';
    el.setAttribute('aria-hidden', 'true');
    if (el instanceof HTMLVideoElement) {
      el.loop = el.muted = el.playsInline = true;
      el.disablePictureInPicture = true;
    }
    el.src = URL.createObjectURL(new Blob([bytes], { type }));
    return el;
  }

  function release(el) {
    el.onerror = el.onload = el.onloadeddata = null;
    el.remove();
    URL.revokeObjectURL(el.src);
    el.removeAttribute('src');
    if (el instanceof HTMLVideoElement) el.load();
  }

  async function validate(bytes) {
    const el = create(bytes);
    let timer;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(reject, 10000);
        el.onerror = reject;
        if (el instanceof HTMLVideoElement) el.onloadeddata = resolve;
        else el.onload = resolve;
      });
      if (!(el.videoWidth || el.naturalWidth)) throw Error();
    } finally {
      clearTimeout(timer);
      release(el);
    }
  }

  function refresh() {
    const bytes = current();
    const paused = root.hasAttribute('data-battery') || root.hasAttribute('data-reduce-motion') || motion.matches;
    const preview = $('newtab-preview');
    const target = !bytes || !live() || paused || document.hidden ? null :
      preview.offsetWidth ? preview :
      !$('home').hidden && !document.querySelector('dialog[open]') ? $('home') : null;
    root.toggleAttribute('data-custom-wallpaper', !!bytes);
    if ($('wallpaper-remove').hidden !== !bytes) $('wallpaper-remove').hidden = !bytes;
    const name = bytes ? wallpaperType(bytes).split('/')[1].toUpperCase() : 'Drifting stars';
    const message = error || name + (!live() ? ' · Off' : paused ? ' · Paused for power or reduced motion' : '');
    if (status.textContent !== message) status.textContent = message;
    if (playing && playing.target === target && playing.bytes === bytes) return;
    if (playing) release(playing.el);
    playing = null;
    if (!target) return;
    const el = create(bytes);
    playing = { el, bytes, target };
    const failed = () => {
      if (playing?.el !== el) return;
      release(el);
      playing = null;
      status.textContent = error = 'Cannot play this wallpaper. Choose another file.';
    };
    el.onerror = failed;
    target.append(el);
    if (el instanceof HTMLVideoElement) el.play().catch(failed);
  }

  const observer = new MutationObserver(refresh);
  observer.observe(root, { attributes:true, attributeFilter:['data-reduce-motion','data-battery'] });
  for (const el of [$('home'), $('panel-newtab'), ...document.querySelectorAll('dialog')]) {
    observer.observe(el, { attributes:true, attributeFilter:['open','hidden'] });
  }
  motion.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  $('wallpaper-choose').onclick = () => file.click();
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    const id = ++selection;
    checking = true;
    status.textContent = error = 'Checking wallpaper…';
    try {
      if (chosen.size > 25 * 1024 * 1024) throw Error();
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      if (id !== selection) return;
      await validate(bytes);
      if (id !== selection) return;
      checking = false;
      error = '';
      draft = bytes;
      enable();
      $('newtab-preview').scrollIntoView({ block:'nearest' });
    } catch {
      if (id !== selection) return;
      checking = false;
      error = 'Choose a playable MP4, WebM or GIF up to 25 MB.';
      refresh();
    }
  };
  function reset() {
    selection++;
    checking = false;
    error = '';
    draft = null;
    refresh();
  }
  $('wallpaper-remove').onclick = () => { reset(); enable(false); };
  return {
    refresh, reset, checking: () => checking,
    async load(owner) {
      const id = ++revision;
      selection++;
      checking = false;
      saved = draft = undefined;
      error = '';
      refresh();
      const bytes = await call('wallpaper', owner).catch(() => false);
      if (id !== revision) return;
      if (bytes && wallpaperType(bytes)) saved = bytes;
      if (bytes === false && draft === undefined) error = 'Could not load the saved wallpaper.';
      refresh();
    },
    dirty: () => draft !== undefined && (draft !== null || !!saved),
    change: () => draft === undefined ? {} : { wallpaper: draft },
    commit() {
      if (draft !== undefined) {
        revision++;
        saved = draft;
        draft = undefined;
      }
    },
    cancel() {
      selection++;
      checking = false;
      draft = undefined;
      error = '';
    },
  };
}
