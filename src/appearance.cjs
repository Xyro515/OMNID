const defaultAppearance = Object.freeze({
  theme: 'graphite',
  accent: 'rose',
  wallpaper: 'twilight',
  clock: '24h',
  quickLinks: true,
  reduceMotion: false,
  density: 'comfortable',
});

const choices = {
  theme: ['graphite', 'midnight', 'plum'],
  accent: ['rose', 'violet', 'blue', 'teal', 'amber', 'lime'],
  wallpaper: ['twilight', 'aurora', 'orbit', 'solid'],
  clock: ['24h', '12h', 'hidden'],
  density: ['comfortable', 'compact'],
};

function parseAppearance(value) {
  if (!value || typeof value !== 'object') return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const fields = Object.keys(defaultAppearance);
  if (Reflect.ownKeys(value).length !== fields.length) return null;

  const appearance = {};
  for (const field of fields) {
    const property = Object.getOwnPropertyDescriptor(value, field);
    if (!property?.enumerable) return null;
    const setting = property.value;
    const allowed = choices[field];
    if (allowed ? !allowed.includes(setting) : typeof setting !== 'boolean') return null;
    appearance[field] = setting;
  }
  return appearance;
}

module.exports = { defaultAppearance, parseAppearance };
