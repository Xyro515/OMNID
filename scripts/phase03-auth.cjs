// Only for manual testing. Start on the local new-tab page, with no provider session seeded.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const profile = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'OMNID Phase 03');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);
require('../src/main.cjs');
