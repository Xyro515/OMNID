const { reopenURL } = require('./core.cjs');

function defaults() {
  return {
    tiles: null, live: false, keys: false, effects: false, muted: false, cursor: 'system',
    dark: false, shader: 'none', exceptions: [], gaming: false,
  };
}

const fields = Object.keys(defaults());
const flags = ['live', 'keys', 'effects', 'muted', 'dark', 'gaming'];

function readFields(value, names) {
  if (!value || typeof value !== 'object') return null;
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(value).length !== names.length) {
    return null;
  }
  const result = {};
  for (const name of names) {
    const property = Object.getOwnPropertyDescriptor(value, name);
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) return null;
    result[name] = property.value;
  }
  return result;
}

function parseList(value, max, parseEntry) {
  if (!Array.isArray(value) || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return null;
  const result = [];
  for (let index = 0; index < value.length; index++) {
    const property = Object.getOwnPropertyDescriptor(value, index);
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) return null;
    const entry = parseEntry(property.value);
    if (entry === null) return null;
    result.push(entry);
  }
  return result;
}

function parseTile(value) {
  const tile = readFields(value, ['name', 'url', 'folder']);
  if (!tile) return null;
  const { name, url, folder } = tile;
  if (typeof name !== 'string' || !name.trim() || name.length > 40
      || typeof folder !== 'string' || folder.length > 32
      || typeof url !== 'string' || url.length > 2048 || !/^https?:\/\/[^/@\\?#\s]+(?:\/[^\\?#]*)?$/i.test(url)
      || /\p{Cc}/u.test(url)) return null;
  const parsed = URL.parse(url);
  const safe = reopenURL(url);
  return parsed && safe === parsed.href ? { name, url: safe, folder } : null;
}

function parseOrigin(value) {
  if (typeof value !== 'string' || !/^https?:\/\//.test(value)) return null;
  return URL.parse(value)?.origin === value ? value : null;
}

function parsePersonalization(value) {
  const settings = readFields(value, fields);
  if (!settings || flags.some(field => typeof settings[field] !== 'boolean')
      || !['system', 'cross', 'pointer'].includes(settings.cursor)
      || !['none', 'warm', 'mono'].includes(settings.shader)) return null;
  if (settings.tiles !== null) {
    settings.tiles = parseList(settings.tiles, 40, parseTile);
    if (settings.tiles === null) return null;
  }
  settings.exceptions = parseList(settings.exceptions, 64, parseOrigin);
  return settings.exceptions === null ? null : settings;
}

module.exports = { defaults, parsePersonalization };
