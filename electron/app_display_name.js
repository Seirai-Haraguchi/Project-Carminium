'use strict';

// 应用显示名（简体中文用户可在设置里二选一）。
//
// 🔴 不要拿这个值去 app.setName()：Electron 的 userData 路径由 app.getName() 决定，
//    改成「茜草音乐」会指向一个全新的空目录，曲库和设置全丢。
//    内部身份固定用 IDENTITY_NAME，这里只提供展示用的字符串。
//
// 启动很早就要拿到显示名（AUMID 注册、开始菜单快捷方式都在 settings 实例化之前），
// 所以这里直接读 settings.json，不依赖 AppSettings 实例。

const fs = require('fs');
const path = require('path');
const os = require('os');

const NAMES = Object.freeze({
  project: 'Project Carminium',
  zh: '茜草音乐',
});

const DEFAULT_KEY = 'project';
const IDENTITY_NAME = 'Project Carminium';

function normalizeKey(value) {
  return Object.prototype.hasOwnProperty.call(NAMES, value) ? value : DEFAULT_KEY;
}

function nameFor(value) {
  return NAMES[normalizeKey(value)];
}

function _candidateDirs() {
  const dirs = [];
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') dirs.push(app.getPath('userData'));
  } catch (e) { /* 非 Electron 上下文（单测） */ }

  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || os.homedir();
    dirs.push(path.join(appdata, 'Project Carminium'));
    dirs.push(path.join(appdata, 'Carminium'));
  } else if (process.platform === 'darwin') {
    dirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'Project Carminium'));
    dirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'Carminium'));
  } else {
    const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    dirs.push(path.join(base, 'Project Carminium'));
    dirs.push(path.join(base, 'Carminium'));
  }
  return dirs;
}

function readKey() {
  for (const dir of _candidateDirs()) {
    try {
      const file = path.join(dir, 'settings.json');
      if (!fs.existsSync(file)) continue;
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data && Object.prototype.hasOwnProperty.call(NAMES, data.app_display_name)) {
        return data.app_display_name;
      }
    } catch (e) { /* 坏档跳过，看下一个候选目录 */ }
  }
  return DEFAULT_KEY;
}

function readName() {
  return nameFor(readKey());
}

module.exports = { NAMES, DEFAULT_KEY, IDENTITY_NAME, normalizeKey, nameFor, readKey, readName };
