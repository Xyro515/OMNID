const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const colors = ['rose', 'violet', 'blue', 'teal', 'amber'];
const emojiPattern = /^\p{RGI_Emoji}(?![\s\S])/v;
const fields = new Map([
  ['vertical', ['value']], ['emoji', ['id', 'value']], ['create', ['id', 'name', 'color']],
  ['edit', ['id', 'name', 'color']], ['add', ['id', 'groupId']], ['remove', ['id']],
  ['collapse', ['id']], ['ungroup', ['id']], ['shift', ['id', 'delta']],
]);

function validName(value) {
  return typeof value === 'string' && value.length <= 40 && value.isWellFormed()
    && !/[\p{Cc}\p{Bidi_Control}]/u.test(value) && Boolean(value.trim());
}

function validEmoji(value) {
  return typeof value === 'string' && value.length <= 32 && emojiPattern.test(value);
}

function normalize(workspace) {
  const { tabs } = workspace;
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  const consumedIds = new Set();
  const membership = new Map();

  if (Array.isArray(workspace.groups)) {
    for (const group of workspace.groups) {
      if (typeof group?.id !== 'string' || !uuid.test(group.id) || !validName(group.name)
          || !colors.includes(group.color) || !Array.isArray(group.tabIds)) continue;
      const key = group.id.toLowerCase();
      if (consumedIds.has(key)) continue;
      const entry = { id: group.id, name: group.name.trim(), color: group.color,
        collapsed: group.collapsed === true, tabIds: [] };
      for (const id of group.tabIds) {
        const tab = byId.get(id);
        if (tab && !tab.pinned && !membership.has(id)) membership.set(id, entry);
      }
      consumedIds.add(key);
    }
  }

  // Use tab order for member order and the first member as the group's position.
  const groups = [];
  for (const tab of tabs) {
    const group = membership.get(tab.id);
    if (!group) continue;
    if (group.tabIds.length === 0) groups.push(group);
    group.tabIds.push(tab.id);
  }
  const ordered = tabs.filter(tab => tab.pinned);
  for (const tab of tabs) {
    if (tab.pinned) continue;
    const group = membership.get(tab.id);
    if (!group) ordered.push(tab);
    else if (tab.id === group.tabIds[0]) {
      for (const id of group.tabIds) ordered.push(byId.get(id));
    }
  }

  const next = { ...workspace, tabs: ordered.every((tab, index) => tab === tabs[index]) ? tabs : ordered };
  if (Object.hasOwn(workspace, 'groups')) next.groups = groups;
  if (Object.hasOwn(workspace, 'vertical')) next.vertical = workspace.vertical === true;
  if (Object.hasOwn(workspace, 'emoji')) {
    const source = workspace.emoji;
    const entries = source && typeof source === 'object' && !Array.isArray(source) ? Object.entries(source) : [];
    next.emoji = Object.fromEntries(entries.filter(([id, value]) => byId.has(id) && validEmoji(value)));
  }
  return next;
}

function groupId(tabId, groups) {
  // Derive the ID from the source tab so validation and application are deterministic.
  const ids = new Set(groups.map(group => group.id.toLowerCase()));
  let id = tabId;
  let suffix = Number.parseInt(tabId.slice(-12), 16);
  while (ids.has(id.toLowerCase())) {
    suffix = (suffix + 1) % 0x1000000000000;
    id = tabId.slice(0, -12) + suffix.toString(16).padStart(12, '0');
  }
  return id;
}

function shift(tabs, groups, group, delta) {
  const first = tabs.findIndex(tab => tab.id === group.tabIds[0]);
  const end = first + group.tabIds.length;
  const neighbor = tabs[delta === -1 ? first - 1 : end];
  if (!neighbor || neighbor.pinned) return null;
  const size = groups.find(entry => entry.tabIds.includes(neighbor.id))?.tabIds.length ?? 1;
  const next = [...tabs];
  const members = next.splice(first, group.tabIds.length);
  next.splice(first + delta * size, 0, ...members);
  return next;
}

function organize(workspace, arg) {
  if (!workspace || workspace.archived || workspace.deleting || !arg || typeof arg !== 'object'
      || Array.isArray(arg) || arg.workspaceId !== workspace.id) return null;
  const shape = fields.get(arg.action);
  if (!shape || Reflect.ownKeys(arg).length !== shape.length + 2
      || !['workspaceId', 'action', ...shape].every(field => Object.hasOwn(arg, field))) return null;

  const next = normalize(workspace);
  const { tabs } = next;
  const groups = next.groups ?? [];
  const { action, id, name, color, value } = arg;
  if (action === 'vertical') return typeof value === 'boolean' ? { ...next, vertical: value } : null;
  if (action === 'emoji') {
    if (!tabs.some(tab => tab.id === id) || (value !== '' && !validEmoji(value))) return null;
    next.emoji = { ...next.emoji, [id]: value };
    if (!value) delete next.emoji[id];
    return next;
  }

  const group = groups.find(group => group.id === id);
  const tab = tabs.find(tab => tab.id === id);
  const owner = groups.find(group => group.tabIds.includes(id));
  switch (action) {
    case 'create':
      if (!tab || tab.pinned || owner || !validName(name) || !colors.includes(color)) return null;
      groups.push({ id: groupId(id, groups), name: name.trim(), color, collapsed: false, tabIds: [id] });
      break;
    case 'edit':
      if (!group || !validName(name) || !colors.includes(color)) return null;
      Object.assign(group, { name: name.trim(), color });
      break;
    case 'add': {
      const target = groups.find(group => group.id === arg.groupId);
      if (!tab || tab.pinned || !target || owner === target) return null;
      if (owner) owner.tabIds = owner.tabIds.filter(member => member !== id);
      const remaining = tabs.filter(candidate => candidate !== tab);
      const last = remaining.findIndex(candidate => candidate.id === target.tabIds.at(-1));
      remaining.splice(last + 1, 0, tab);
      next.tabs = remaining;
      target.tabIds.push(id);
      break;
    }
    case 'remove':
      if (!owner) return null;
      owner.tabIds = owner.tabIds.filter(member => member !== id);
      break;
    case 'collapse':
      if (!group) return null;
      group.collapsed = !group.collapsed;
      break;
    case 'ungroup':
      if (!group) return null;
      groups.splice(groups.indexOf(group), 1);
      break;
    case 'shift':
      if (!group || (arg.delta !== 1 && arg.delta !== -1)) return null;
      next.tabs = shift(tabs, groups, group, arg.delta);
      if (!next.tabs) return null;
      break;
  }
  return normalize({ ...next, groups });
}

module.exports = { normalize, organize };
