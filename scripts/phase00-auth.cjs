// This profile is for manual provider checks only. Never drive sign-in from a test.
const { app } = require('electron');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { newWorkspace, newTab, snapshot } = require('../src/core.cjs');

function accountWorkspace(name) {
  const workspace = newWorkspace(name);
  workspace.tabs[0].url = 'https://accounts.google.com/';
  workspace.tabs.push({ ...newTab(), url: 'https://chatgpt.com/' });
  return workspace;
}

const profile = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Identity Browser Phase 00');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const file = path.join(profile, 'workspaces.json');
  const database = path.join(profile, 'workspaces.sqlite');
  if (![file, database, database + '.cutover', database + '.pending'].some(name => fs.existsSync(name))) {
    const workspaces = [accountWorkspace('Personal'), accountWorkspace('Work')];
    const initial = snapshot({ active: workspaces[0].id, workspaces });
    const temp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(initial), { flag: 'wx', flush: true });
    fs.renameSync(temp, file);
  }
  require('../src/main.cjs');
}
