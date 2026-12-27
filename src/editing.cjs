const { permissionOrigin } = require('./core.cjs');

// Delegate selection, password-field restrictions and rich text to Chromium.
// No clipboard data passes through the main process or the shell bridge.
function bindEditing(contents, owner, Menu, hidden) {
  let revision = 0;
  contents.on('did-navigate', () => revision++);
  const focused = () => !hidden() && !owner.isDestroyed() && !contents.isDestroyed() && contents.isFocused();
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing || input.meta || input.alt || !input.control) return;
    const key = input.key.toLowerCase();
    let action;
    if (key === 'v') action = input.shift ? 'pasteAndMatchStyle' : 'paste';
    else if (!input.shift && key === 'c') action = 'copy';
    else if (!input.shift && key === 'x') action = 'cut';
    if (!action || !focused()) return;
    event.preventDefault();
    contents[action]();
  });
  contents.on('context-menu', (_event, { isEditable, editFlags }) => {
    if (!focused() || !editFlags || (!isEditable && !editFlags.canCopy)) return;
    const document = revision;
    const menu = [];
    function item(label, action, enabled, accelerator) {
      menu.push({ label, enabled: !!enabled, accelerator, registerAccelerator: false, click() {
        if (enabled && document === revision && focused()) contents[action]();
      } });
    }
    if (isEditable) item('Cut', 'cut', editFlags.canCut, 'Ctrl+X');
    item('Copy', 'copy', editFlags.canCopy, 'Ctrl+C');
    if (isEditable) {
      item('Paste', 'paste', editFlags.canPaste, 'Ctrl+V');
      item('Paste as plain text', 'pasteAndMatchStyle', editFlags.canPaste, 'Ctrl+Shift+V');
    }
    item('Select all', 'selectAll', editFlags.canSelectAll, 'Ctrl+A');
    Menu.buildFromTemplate(menu).popup({ window: owner });
  });
}

// Website Copy buttons use the async Clipboard API. Check transient activation
// in an isolated world so page scripts cannot supply their own activation flag.
async function allowCopy(page, details, current) {
  try {
    const origin = permissionOrigin(details?.requestingUrl);
    if (!origin || details.isMainFrame !== true || !page || !current()) return false;
    const frame = page.mainFrame;
    const valid = () => current() && !page.isDestroyed() && page.isFocused() &&
      page.mainFrame === frame && frame.origin === origin && permissionOrigin(page.getURL()) === origin;
    if (!valid()) return false;
    const active = await page.executeJavaScriptInIsolatedWorld(1002, [{
      code: '!document.hidden && document.hasFocus() && navigator.userActivation.isActive',
    }]);
    return active === true && valid();
  } catch { return false; }
}

module.exports = { bindEditing, allowCopy };
