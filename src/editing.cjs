const { permissionOrigin } = require('./core.cjs');

// Runs entirely in the renderer. Only inspect the word next to a collapsed caret.
function installCorrections(enabled) {
  if (typeof globalThis.omnidCorrections === 'boolean') {
    globalThis.omnidCorrections = enabled;
    return;
  }
  globalThis.omnidCorrections = enabled;
  const words = new Map(Object.entries({
    teh: 'the', hte: 'the', thier: 'their', adn: 'and', taht: 'that', tihs: 'this',
    becuase: 'because', becasue: 'because', recieve: 'receive', recieved: 'received',
    freind: 'friend', freinds: 'friends', wierd: 'weird', tommorow: 'tomorrow',
    tommorrow: 'tomorrow', tomorow: 'tomorrow', definately: 'definitely',
    seperate: 'separate', occured: 'occurred', succesful: 'successful',
    beleive: 'believe', alot: 'a lot', abotu: 'about', shoud: 'should',
    woud: 'would', coud: 'could', wiht: 'with', whcih: 'which', jsut: 'just',
    yuo: 'you', youre: "you're", dont: "don't", doesnt: "doesn't", didnt: "didn't",
    couldnt: "couldn't", shouldnt: "shouldn't", wouldnt: "wouldn't", isnt: "isn't",
    havent: "haven't", wasnt: "wasn't", im: "I'm", ive: "I've", thnaks: 'thanks',
    thankyou: 'thank you', plese: 'please', langauge: 'language', adress: 'address',
    acheive: 'achieve', enviroment: 'environment', writting: 'writing',
  }));
  document.addEventListener('beforeinput', event => {
    if (!globalThis.omnidCorrections || !event.isTrusted || event.defaultPrevented || !event.cancelable || event.isComposing ||
        event.inputType !== 'insertText' || event.data !== ' ') return;
    const field = event.target;
    if (!(field instanceof HTMLElement) || !field.spellcheck ||
        field.closest('code,pre,[autocorrect="off" i],[role="code"],[aria-autocomplete="list"]') ||
        (field.inputMode && !['text', 'search'].includes(field.inputMode)) ||
        /username|password|one-time-code|email|cc-|tel/.test(field.autocomplete || '')) return;
    const lang = field.closest('[lang]')?.lang;
    if (lang && !/^en(?:-|$)/i.test(lang)) return;
    if (location.protocol === 'file:' && field.id !== 'query') return;
    let text, end, select;
    if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement &&
        ['text', 'search'].includes(field.type))) {
      end = field.selectionEnd;
      if (field.selectionStart !== end) return;
      text = field.value;
      select = start => field.setSelectionRange(start, end);
    } else if (field.isContentEditable) {
      const selection = getSelection();
      const node = selection?.focusNode;
      if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !field.contains(node) ||
          node.parentElement.closest('code,pre,[spellcheck="false"],[autocorrect="off" i]')) return;
      text = node.data;
      end = selection.focusOffset;
      select = start => selection.setBaseAndExtent(node, start, node, end);
    } else return;
    if (end < text.length && !/\s/.test(text[end])) return;
    const word = text.slice(Math.max(0, end - 32), end).match(/(?:^|\s)([a-zA-Z]+)$/)?.[1];
    if (!word || !/^[A-Z]?[a-z]+$/.test(word)) return;
    let fixed = words.get(word.toLowerCase());
    if (!fixed) return;
    if (word[0] === word[0].toUpperCase()) fixed = fixed[0].toUpperCase() + fixed.slice(1);
    select(end - word.length);
    // Use Chromium's editor so the replacement participates in native undo.
    if (document.execCommand('insertText', false, fixed + ' ')) event.preventDefault();
    else select(end);
  });
}

// Delegate selection, password-field restrictions and rich text to Chromium.
// No clipboard data passes through the main process or the shell bridge.
function bindEditing(contents, owner, Menu, hidden) {
  let revision = 0;
  let autoCorrect = true;
  function configureCorrections() {
    const code = `(${installCorrections})(${autoCorrect})`;
    contents.executeJavaScriptInIsolatedWorld(1003, [{ code }]).catch(() => {});
  }
  contents.on('dom-ready', configureCorrections);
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
  contents.on('context-menu', (_event, { isEditable, editFlags, misspelledWord, dictionarySuggestions }) => {
    if (!focused() || !editFlags || (!isEditable && !editFlags.canCopy)) return;
    const document = revision;
    const menu = [];
    if (isEditable && misspelledWord && dictionarySuggestions?.length) {
      for (const suggestion of dictionarySuggestions.slice(0, 5)) {
        menu.push({ label: suggestion.replaceAll('&', '&&'), click() {
          if (document === revision && focused()) contents.replaceMisspelling(suggestion);
        } });
      }
      menu.push({ type: 'separator' });
    }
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
    if (isEditable && !contents.getURL().startsWith('file:')) {
      menu.push({ type: 'separator' }, { type: 'checkbox', label: 'Autocorrect English in this tab',
        checked: autoCorrect, click() {
          if (document !== revision || !focused()) return;
          autoCorrect = !autoCorrect;
          configureCorrections();
        } });
    }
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
