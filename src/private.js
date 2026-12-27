// This shell only has a bridge to its own temporary window.
const api = window.privateBrowsing;
const call = (name, value) => api.command(name, value);
const openMenu = id => call('pin', id);

function focusAddress() {
  address.focus();
  address.select();
}

function render(state) {
  if (!state) return;
  const tab = state.tabs.find(item => item.id === state.active);
  const switched = tab.id !== current?.id;
  workspace = state;
  current = tab;
  if (switched) $('query').value = '';
  const options = state.appearance;
  if (options && !document.documentElement.dataset.theme) {
    const root = document.documentElement;
    root.dataset.theme = options.theme;
    root.dataset.accent = options.accent;
    root.dataset.density = options.density;
    root.dataset.clock = options.clock;
    root.toggleAttribute('data-reduce-motion', options.reduceMotion);
    $('links').hidden = !options.quickLinks;
    $('date').hidden = $('clock').hidden = options.clock === 'hidden';
    $('landscape').dataset.scene = options.wallpaper;
    refreshLandscape();
    updateTime();
  }
  const pin = $('pin-tab');
  pin.title = tab.pinned ? 'Unpin tab' : 'Pin tab';
  pin.setAttribute('aria-label', pin.title);
  pin.setAttribute('aria-pressed', String(tab.pinned));
  renderNavigation({ ...tab, canGoBack: state.back, canGoForward: state.forward }, switched, state);
}

bindNavigation();
$('private-shield').onclick = () => call('shieldMenu');
$('pin-tab').onclick = () => openMenu(current.id);
$('private-add').onclick = $('new-tab').onclick;
api.onState(render);
api.onFocusAddress(focusAddress);
call('get').then(render);
focusAddress();
