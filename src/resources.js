// Poll only during an open monitor session. Never persist samples or page labels.
function createResourceMonitor(call) {
  const dialog = $('resource-monitor');
  const trigger = $('resources-btn');
  const closeButton = $('resource-close');
  const refresh = $('resource-refresh');
  const rows = $('resource-tabs');
  const status = $('resource-status');
  const empty = $('resource-empty');
  const names = {
    active: 'Active', inactive: 'Inactive', suspended: 'Suspended', unloaded: 'Not loaded',
    blank: 'New tab', loading: 'Loading', error: 'Unavailable',
  };
  let session;
  const percent = n => Number.isFinite(n) ? n.toFixed(1) + '%' : '—';
  const size = n => Number.isFinite(n) ? Math.round(n).toLocaleString() + ' MiB' : '—';

  function trend(canvas, values, value) {
    values.push(value);
    if (values.length > 24) values.shift();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = w * scale;
    canvas.height = h * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(canvas).color;
    ctx.lineWidth = 1.8;
    const peak = Math.max(1, ...values.filter(Number.isFinite));
    const span = Math.max(1, values.length - 1);
    ctx.beginPath();
    let drawing = false;
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) {
        drawing = false;
        continue;
      }
      const x = w - 3 - (values.length - i - 1) * (w - 6) / span;
      const y = h - 3 - values[i] / peak * (h - 6);
      if (drawing) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      drawing = true;
    }
    ctx.stroke();
    if (!drawing) return;
    ctx.beginPath();
    ctx.arc(w - 3, h - 3 - value / peak * (h - 6), 2.5, 0, 2 * Math.PI);
    ctx.fill();
  }

  function paint(current, data) {
    $('resource-cpu').textContent = percent(data.cpu);
    $('resource-memory').textContent = size(data.memory);
    $('resource-processes').textContent = Number.isInteger(data.processes) ? data.processes : '—';
    for (const key of ['cpu', 'memory']) {
      trend($('resource-' + key).nextElementSibling, current[key], data[key]);
    }
    const tabs = new Map(workspace.tabs.map(tab => [tab.id, tab]));
    const keep = new Set();
    for (const item of data.tabs) {
      const tab = tabs.get(item.id);
      if (!tab) continue;
      const index = keep.size;
      keep.add(item.id);
      let row = current.rows.get(item.id);
      if (!row) {
        row = rows.insertRow();
        for (let i = 0; i < 5; i++) row.insertCell();
        const action = document.createElement('button');
        action.type = 'button';
        action.onclick = () => act(current, item.id, action.dataset.action);
        row.cells[4].append(action);
        current.rows.set(item.id, row);
      }
      if (rows.children[index] !== row) rows.insertBefore(row, rows.children[index] || null);
      const [title, state, cpu, memory, controls] = row.cells;
      const label = tab.url === 'about:blank' ? 'New tab' : tab.title || 'Untitled tab';
      title.textContent = label;
      title.title = label;
      title.dir = 'auto';
      row.dataset.state = item.status;
      const reason = item.status === 'inactive' && item.reason;
      state.textContent = reason || names[item.status] || 'Unavailable';
      state.title = state.textContent;
      cpu.textContent = item.shared ? 'Shared' : percent(item.cpu);
      memory.textContent = item.shared ? 'Shared' : size(item.memory);
      const button = controls.firstChild;
      const canSuspend = item.status === 'inactive' && !item.reason;
      const resume = ['suspended', 'unloaded'].includes(item.status);
      const action = canSuspend ? 'Suspend' : resume ? 'Open' : '';
      if (!action && button === document.activeElement) closeButton.focus();
      button.hidden = !action;
      button.dataset.action = canSuspend ? 'suspendTab' : 'select';
      button.textContent = action;
      button.setAttribute('aria-label', action + ' tab ' + (index + 1) + ', ' + label);
    }
    for (const [id, row] of current.rows) {
      if (keep.has(id)) continue;
      row.remove();
      current.rows.delete(id);
    }
    const sleeping = data.tabs.filter(t => t.status === 'suspended').length;
    $('resource-count').textContent = keep.size + (keep.size === 1 ? ' tab' : ' tabs') + ' · ' + sleeping + ' suspended';
    empty.hidden = !!keep.size;
    empty.textContent = 'No tabs to display.';
  }

  function clearPanel() {
    rows.replaceChildren();
    $('resource-owner').textContent = $('resource-count').textContent = '';
    for (const key of ['cpu', 'memory', 'processes']) $('resource-' + key).textContent = '—';
    for (const canvas of dialog.querySelectorAll('canvas')) canvas.width = 0;
    empty.textContent = 'Reading resource usage…';
    empty.hidden = false;
    status.textContent = '';
  }

  function schedule(current) {
    if (session !== current || !dialog.open || current.action || current.closing) return;
    clearTimeout(current.timer);
    current.timer = setTimeout(() => sample(current), 2000);
  }

  async function sample(current) {
    if (!current || session !== current || !dialog.open || current.reading || current.action || current.closing) return;
    const revision = current.revision;
    current.reading = true;
    try {
      const data = await call('resources', { workspaceId: current.id });
      if (session !== current || current.action || current.closing || revision !== current.revision) return;
      if (!data || workspace.id !== current.id || !data.processes) throw Error();
      $('resource-owner').textContent = workspace.name;
      paint(current, data);
      $('resource-live').textContent = 'Updating every 2s';
    } catch {
      if (session === current && !current.action && !current.closing && revision === current.revision) {
        current.rows.clear();
        clearPanel();
        empty.textContent = 'Usage unavailable. Retrying…';
        $('resource-live').textContent = 'Paused';
      }
    } finally {
      current.reading = false;
      if (revision !== current.revision) sample(current);
      else schedule(current);
    }
  }

  async function close(current) {
    if (!current || session !== current || !dialog.open || current.closing || current.action === 'select') return;
    current.closing = true;
    clearTimeout(current.timer);
    try {
      if (!await call('manage', false)) throw Error();
      session = undefined;
      dialog.removeAttribute('aria-busy');
      dialog.close();
      clearPanel();
      trigger.focus();
    } catch {
      current.closing = false;
      status.textContent = 'Couldn’t close the monitor. Try again.';
      schedule(current);
    }
  }

  async function act(current, tabId, name) {
    if (session !== current || !dialog.open || current.action || current.closing || workspace.id !== current.id) return;
    current.action = name;
    clearTimeout(current.timer);
    current.revision++;
    dialog.setAttribute('aria-busy', 'true');
    let selected = false;
    try {
      if (name === 'select') {
        selected = await call('select', tabId);
        if (!selected) throw Error();
      } else {
        const done = await call('suspendTab', { workspaceId: current.id, tabId });
        if (session === current) status.textContent = done ? 'Tab suspended.' : 'Tab kept open.';
      }
    } catch {
      if (session === current) status.textContent = 'Tab action failed. Try again.';
    } finally {
      current.action = undefined;
      if (session === current) dialog.removeAttribute('aria-busy');
    }
    if (selected) await close(current);
    else await sample(current);
  }

  async function open() {
    if (session || !workspace || document.querySelector('dialog[open]')) return;
    const current = { id: workspace.id, rows: new Map(), revision: 0, cpu: [], memory: [] };
    session = current;
    try {
      if (!await call('manage', true) || workspace.id !== current.id) throw Error();
      clearPanel();
      $('resource-owner').textContent = workspace.name;
      $('resource-owner').dataset.color = workspace.color;
      $('resource-live').textContent = 'Sampling…';
      dialog.showModal();
      dialog.querySelector('.monitor-scroll').scrollTop = 0;
      closeButton.focus();
      await sample(current);
    } catch {
      session = undefined;
      dialog.close();
      await call('manage', false).catch(() => {});
      trigger.title = 'Resource monitor unavailable. Try again.';
      trigger.focus();
    }
  }

  dialog.oncancel = event => { event.preventDefault(); close(session); };
  closeButton.onclick = () => close(session);
  refresh.onclick = () => sample(session);
  trigger.onclick = open;
  window.browser.onResources(open);
}
