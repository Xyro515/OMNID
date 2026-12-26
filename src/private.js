const api = window.privateBrowsing;
const address = document.getElementById('address');
const status = document.getElementById('status');
const back = document.getElementById('back');
const forward = document.getElementById('forward');
const reload = document.getElementById('reload');
let snapshot;
let editing = false;

function update(state) {
  if (!state) return;
  snapshot = state;
  if (!editing) address.value = state.url;
  back.disabled = !state.back;
  forward.disabled = !state.forward;
  reload.disabled = !state.url;
  status.textContent = state.failed ? 'This page could not load. Choose Reload to try again.' : '';
}

function focusAddress() {
  address.focus();
  address.select();
}

async function command(name, value) {
  try {
    return await api.command(name, value);
  } catch {
    status.textContent = 'Private browsing is unavailable.';
  }
}

document.getElementById('navigation').addEventListener('submit', async event => {
  event.preventDefault();
  editing = false;
  const accepted = await command('navigate', address.value);
  if (accepted === false) {
    editing = true;
    status.textContent = 'Enter a search or an HTTP or HTTPS address.';
  }
});
address.addEventListener('input', () => { editing = true; });
address.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !editing) return;
  event.preventDefault();
  editing = false;
  update(snapshot);
  address.select();
});
for (const button of [back, forward, reload]) {
  button.addEventListener('click', () => {
    editing = false;
    update(snapshot);
    void command(button.id);
  });
}
api.onState(update);
api.onFocusAddress(focusAddress);
command('get').then(update);
focusAddress();
