'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');


// 慢 IPC 打点：invoke 是渲染侧唯一的主进程入口（App.backend 与直接调用都走它）。
// 超过 400ms 还没返回就广播一次「忙」，返回/reject 后广播解除；迟滞与去重在 web/busy.js。
// 文件选择对话框要等用户操作，不是程序忙，排除。
const BUSY_IPC_MS = 400;
const BUSY_IPC_IGNORE = new Set([
  'open_folder_dialog', 'pick_cache_folder', 'pick_artist_image', 'pick_tag_editor_path',
  'renderer_ready',
]);

function _busyIpc(method, on, pending) {
  try {
    window.dispatchEvent(new CustomEvent('app:busy-ipc', {
      detail: { method: method, on: on, pending: !!pending },
    }));
  } catch { /* isolated world 事件不可达时静默降级 */ }
}

function _isPending(value) {
  if (!value) return false;
  if (typeof value === 'object') return !!value.pending;
  if (typeof value === 'string') {
    try { return !!JSON.parse(value).pending; } catch { return false; }
  }
  return false;
}

contextBridge.exposeInMainWorld('__electronAPI', {
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  invoke: (method, ...args) => {
    const track = !BUSY_IPC_IGNORE.has(method);
    let timer = 0;
    if (track) {
      timer = setTimeout(() => { timer = 0; _busyIpc(method, true); }, BUSY_IPC_MS);
    }
    const settle = (value) => {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (track) _busyIpc(method, false, _isPending(value));
    };
    let promise;
    try {
      promise = ipcRenderer.invoke(method, ...args);
    } catch (e) {
      settle();
      throw e;
    }
    if (!promise || typeof promise.then !== 'function') { settle(); return promise; }
    return promise.then(
      (value) => { settle(value); return value; },
      (error) => { settle(); throw error; }
    );
  },

  // 取色主题回传：托盘弹出菜单要跟主界面用同一套 --md-* 令牌
  sendThemePalette: (json) => ipcRenderer.send('theme_palette', json),

  onBridgeEvent: (callback) => {
    const handler = (_e, data) => callback(data.event, data.payload);
    ipcRenderer.on('bridge:event', handler);
    return () => ipcRenderer.removeListener('bridge:event', handler);
  },

  onTaskbarLyrics: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('taskbar_lyrics:state', handler);
    return () => ipcRenderer.removeListener('taskbar_lyrics:state', handler);
  },

  taskbarLyricsSend: (channel, ...args) => ipcRenderer.send('taskbar_lyrics:' + channel, ...args),

  // 桌面歌词窗（独立悬浮窗）：只收主进程状态 + 回报工具条动作。
  onDesktopLyrics: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('desktop_lyrics:state', handler);
    return () => ipcRenderer.removeListener('desktop_lyrics:state', handler);
  },

  desktopLyricsCommand: (cmd) => ipcRenderer.send('desktop_lyrics:command', String(cmd || '')),

  onSmtc: (channel, callback) => {
    const fullChannel = 'smtc:' + channel;
    const handler = (_e, data) => callback(data);
    ipcRenderer.on(fullChannel, handler);
    return () => ipcRenderer.removeListener(fullChannel, handler);
  },


  onAudioPcmMain: (callback) => {
    const handler = (_e, data) => callback(
      data instanceof Float32Array ? data : new Float32Array(data)
    );
    ipcRenderer.on('audio_pcm_main', handler);
    return () => ipcRenderer.removeListener('audio_pcm_main', handler);
  },

  onAudioPcmNext: (callback) => {
    const handler = (_e, data) => callback(
      data instanceof Float32Array ? data : new Float32Array(data)
    );
    ipcRenderer.on('audio_pcm_next', handler);
    return () => ipcRenderer.removeListener('audio_pcm_next', handler);
  },

  onAudioFfmpegState: (callback) => {
    const handler = (_e, channel, finished) => callback(channel, finished);
    ipcRenderer.on('audio_ffmpeg_state', handler);
    return () => ipcRenderer.removeListener('audio_ffmpeg_state', handler);
  },

  onAudioControl: (callback) => {
    const handler = (_e, json) => callback(json);
    ipcRenderer.on('audio_control', handler);
    return () => ipcRenderer.removeListener('audio_control', handler);
  },

  onAudioLatency: (callback) => {
    const handler = (_e, latencyMs) => callback(latencyMs);
    ipcRenderer.on('audio_latency', handler);
    return () => ipcRenderer.removeListener('audio_latency', handler);
  },

  sendAudioOutput: (arrayBuffer) => ipcRenderer.send('audio_output', arrayBuffer),

  sendAudioEnded: () => ipcRenderer.send('audio_ended'),

  sendAudioPositionTick: (ms) => ipcRenderer.send('audio_position_tick', ms),

  sendAudioCrossfadeComplete: (positionMs) => ipcRenderer.send('audio_crossfade_complete', positionMs),

  sendAudioCrossfadeStart: () => ipcRenderer.send('audio_crossfade_start'),

  sendAudioGaplessSwitch: () => ipcRenderer.send('audio_gapless_switch'),


  requestDecodeAudioFile: (filePath) => ipcRenderer.send('decode_audio_file', filePath),

  onAudioFileDecoded: (callback) => {
    const handler = (_e, filePath, arrayBuffer) => callback(filePath, arrayBuffer);
    ipcRenderer.on('audio_file_decoded', handler);
    return () => ipcRenderer.removeListener('audio_file_decoded', handler);
  },

  onAudioFileDecodeError: (callback) => {
    const handler = (_e, filePath, error) => callback(filePath, error);
    ipcRenderer.on('audio_file_decode_error', handler);
    return () => ipcRenderer.removeListener('audio_file_decode_error', handler);
  },

  isElectron: true,

  platform: process.platform,
});

