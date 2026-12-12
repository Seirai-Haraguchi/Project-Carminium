'use strict';

const fs = require('fs');
const path = require('path');
const {
  app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, screen, ipcMain,
} = require('electron');
const AppDisplayName = require('./app_display_name');

// ── 托盘常驻 + M3E 弹出菜单 ────────────────────────────────────────────────
// 原生 Tray 菜单（Menu.popup）完全没有样式控制权，只能拿到系统外观。
// 要让它和程序的 M3E 列表一致，唯一办法是自己画：一个 transparent + frameless
// 的小 BrowserWindow，加载 web/tray_menu.html（直接复用 style.css 的 .mdx /
// .md-seglist），点托盘时按图标位置把它摆到工作区内侧。
//
// 🔴 透明窗口没有桌面可回读 → backdrop-filter 在它下面什么都取不到。
//    所以 tray_menu.css 把 .mdx 底板改成近乎不透明的色块（原生菜单也是实心的），
//    取色光晕照旧保留，视觉上仍是同一套壳。

const POPUP_WIDTH = 300;
// 卡片外留出的空间：elevation3 阴影要落在窗口内，否则会被窗口边界裁成硬边
const POPUP_PADDING = 18;
const POPUP_GAP = 10;        // 菜单与任务栏/屏幕边缘的距离
const REOPEN_GUARD_MS = 250; // blur 收起后立刻再点托盘，当成「关掉」而不是「重开」

// 与 web/pages/context_menu.js 的 _tintHsl 同口径：封面主色 → 菜单光晕种子
function tintHsl(rgb) {
  if (!rgb || rgb.length < 3) return '';
  const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  s = Math.max(42, Math.min(Math.round(s * 100), 80));
  const light = Math.max(46, Math.min(Math.round(l * 100), 66));
  return 'hsl(' + Math.round(h) + ', ' + s + '%, ' + light + '%)';
}

class TrayController {
  constructor(player, settings, deps) {
    this._player = player;
    this._settings = settings;
    this._deps = deps || {};
    this._displayName = AppDisplayName.nameFor(settings.get('app_display_name', 'project'));

    this._tray = null;
    this._popup = null;
    this._popupReady = false;
    this._enabled = true;
    this._palette = null;
    this._tint = '';
    this._lastHideAt = 0;
    this._balloonShown = false;
    this._progressTimer = null;
    this._lastStateKey = '';
    this._ipcBound = false;
    this._pendingShow = false;
    this._disposed = false;

    this._onPlayerChange = () => this._refresh();
    this._onPlayerTick = () => this._pushProgress();

    player.on('track_changed', this._onPlayerChange);
    player.on('state_changed', this._onPlayerChange);
    player.on('liked_changed', this._onPlayerChange);
    player.on('position_changed', this._onPlayerTick);
  }

  // win/mac 走自绘菜单；linux 的 AppIndicator 基本只吃原生 Menu，退回原生
  static isSupported() {
    return process.platform === 'win32' || process.platform === 'darwin';
  }

  isEnabled() {
    return !!(this._tray && this._enabled);
  }

  setBridge(bridge) {
    if (!bridge) return;
    bridge.on('settings_changed', (json) => this._onSettingsChanged(json));
  }

  start() {
    if (this._disposed) return;
    this._enabled = this._settings.get('background_tray', true) !== false;
    this._balloonShown = this._settings.get('tray_hint_shown', false) === true;
    this._bindIpc();

    if (!TrayController.isSupported()) {
      // 其它平台：只要开着常驻就给一个原生菜单，不然关闭窗口后没法再唤起
      this._createNativeTray();
      return;
    }
    this._createTray();
  }

  _onSettingsChanged(json) {
    let data;
    try { data = JSON.parse(json); } catch { return; }
    if ('background_tray' in data) {
      const next = data.background_tray !== false;
      if (next !== this._enabled) {
        this._enabled = next;
        // 关掉常驻时托盘图标仍然保留（菜单里的播放控制照样可用），
        // 只有「关闭窗口是否驻留」跟着这个开关走。
        if (!next) this._hidePopup();
      }
    }
    if ('language' in data) this._refresh(true);
    if ('ui_font' in data || 'ui_jp_font' in data || 'lyrics_jp_font' in data) this._refresh(true);
    if ('wave_progress' in data) this._refresh(true);
  }

  // ── Tray ────────────────────────────────────────────────────────────

  _trayIcon() {
    const dark = nativeTheme.shouldUseDarkColors;
    const candidates = [
      path.join(__dirname, '..', 'build', dark ? 'app-icon-dark.ico' : 'app-icon.ico'),
      path.join(__dirname, '..', 'build', 'app-icon.ico'),
    ];
    for (const p of candidates) {
      try {
        if (!fs.existsSync(p)) continue;
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) return img;
      } catch {  }
    }
    // 兜底：PNG 缩到托盘尺寸（macOS 需要 template 才会跟着菜单栏明暗走）
    for (const name of [dark ? 'icon-dark.png' : 'icon.png', 'icon.png']) {
      try {
        const p = path.join(__dirname, '..', 'build', name);
        if (!fs.existsSync(p)) continue;
        const img = nativeImage.createFromPath(p);
        if (img.isEmpty()) continue;
        if (process.platform === 'darwin') {
          const small = img.resize({ width: 18, height: 18 });
          small.setTemplateImage(true);
          return small;
        }
        return img.resize({ width: 20, height: 20 });
      } catch {  }
    }
    return null;
  }

  _createTray() {
    if (this._tray) return;
    const icon = this._trayIcon();
    if (!icon) {
      console.warn('[tray] 找不到可用的托盘图标，后台常驻不可用');
      return;
    }
    this._tray = new Tray(icon);
    this._tray.setToolTip(this._displayName);
    this._updateTooltip();

    this._tray.on('click', () => this._onTrayClick());
    this._tray.on('right-click', () => this._onTrayMenuRequest());
    this._tray.on('double-click', () => {
      if (this._deps.showMain) this._deps.showMain();
    });

    this._onThemeUpdated = () => {
      if (!this._tray || this._tray.isDestroyed()) return;
      const icon2 = this._trayIcon();
      if (icon2) this._tray.setImage(icon2);
    };
    nativeTheme.on('updated', this._onThemeUpdated);
  }

  _destroyTray() {
    if (this._onThemeUpdated) {
      try { nativeTheme.removeListener('updated', this._onThemeUpdated); } catch {  }
      this._onThemeUpdated = null;
    }
    if (this._tray) {
      try { this._tray.destroy(); } catch {  }
      this._tray = null;
    }
  }

  _onTrayClick() {
    if (!TrayController.isSupported()) return;
    // macOS 的托盘左键＝菜单（系统习惯），Windows 左键＝开关主界面
    if (process.platform === 'darwin') {
      this._onTrayMenuRequest();
      return;
    }
    if (this._isPopupVisible()) {
      this._hidePopup();
      return;
    }
    if (this._deps.toggleMain) this._deps.toggleMain();
    else if (this._deps.showMain) this._deps.showMain();
  }

  _onTrayMenuRequest() {
    if (!TrayController.isSupported()) return;
    if (this._isPopupVisible()) {
      this._hidePopup();
      return;
    }
    if (Date.now() - this._lastHideAt < REOPEN_GUARD_MS) return;
    this._showPopup();
  }

  // ── 常驻相关 ─────────────────────────────────────────────────────────

  // 主窗被「关闭」时调用：隐藏 + 首次提示
  hideToTray(win) {
    const w = win || this._deps.getWindow && this._deps.getWindow();
    if (w && !w.isDestroyed()) w.hide();
    if (!this._balloonShown && this._tray && this._tray.displayBalloon) {
      this._balloonShown = true;
      try { this._settings.set('tray_hint_shown', true); } catch {  }
      try {
        this._tray.displayBalloon({
          iconType: 'custom',
          icon: this._trayIcon() || undefined,
          title: this._displayName,
          content: this._hintText(),
          noSound: true,
        });
      } catch {  }
    }
  }

  _hintText() {
    const lang = this._settings.get('language', 'zh-CN');
    const map = {
      'zh-CN': '程序仍在后台运行。单击托盘图标可重新打开窗口，右键单击可打开菜单。',
      'zh-TW': '程式仍在背景執行。單擊托盤圖示可以重新開啟視窗，右鍵可以開啟選單。',
      ja: 'アプリはバックグラウンドで動作しています。トレイアイコンをクリックすると再表示できます。',
      en: 'Still running in the background. Click the tray icon to reopen the window, right-click for the menu.',
      ru: 'Приложение продолжает работать в фоне. Щёлкните значок в трее, чтобы открыть окно.',
    };
    return map[lang] || map['zh-CN'];
  }

  _updateTooltip() {
    if (!this._tray || this._tray.isDestroyed()) return;
    const p = this._player;
    const track = p && p.currentTrack;
    if (!track) {
      this._tray.setToolTip(this._displayName);
      return;
    }
    const artist = track.artist || track.album_artist || '';
    const line = artist ? `${track.title} - ${artist}` : String(track.title || '');
    this._tray.setToolTip(`${line}\n${this._displayName}`);
  }

  // ── 弹出菜单窗口 ─────────────────────────────────────────────────────

  _popupOptions() {
    return {
      width: POPUP_WIDTH + POPUP_PADDING * 2,
      height: 420,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      roundedCorners: false,
      acceptFirstMouse: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload_tray.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    };
  }

  _createPopup() {
    if (this._popup && !this._popup.isDestroyed()) return this._popup;
    this._popupReady = false;
    const win = new BrowserWindow(this._popupOptions());
    this._popup = win;

    win.loadFile(path.join(__dirname, '..', 'web', 'tray_menu.html'));

    win.on('blur', () => {
      if (process.platform === 'win32' || process.platform === 'darwin') this._hidePopup();
    });
    win.on('closed', () => {
      this._popup = null;
      this._popupReady = false;
    });
    win.webContents.on('did-finish-load', () => {
      // 菜单必须按 100% 渲染：Electron 会把每个 origin 的缩放级别存进 profile，
      // 主界面被缩放过的话，弹窗会被同样放大/缩小 → 量出来的高度和窗口对不上。
      try {
        win.webContents.setZoomFactor(1);
        win.webContents.setZoomLevel(0);
      } catch {  }
      this._popupReady = true;
    });
    return win;
  }

  _destroyPopup() {
    const win = this._popup;
    this._popup = null;
    this._popupReady = false;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch {  }
    }
  }

  _isPopupVisible() {
    return !!(this._popup && !this._popup.isDestroyed() && this._popup.isVisible());
  }

  _hidePopup() {
    if (!this._isPopupVisible()) {
      this._anchor = null;
      return;
    }
    this._lastHideAt = Date.now();
    this._anchor = null;
    try { this._popup.hide(); } catch {  }
    this._pushTimerStop();
  }

  _showPopup() {
    const win = this._createPopup();
    if (!win) return;
    this._pendingShow = true;
    // 锚点只在「打开」这一刻算一次：菜单开着的时候内容变高变矮（换曲、时间变长）
    // 只调整尺寸，位置必须钉死在同一个锚点上，否则窗口会跟着跳。
    this._anchor = this._resolveAnchor();
    // 先把状态推过去：渲染侧拿到 state 后自己量高度并回调 tray_ready
    this._sendState(true);
    // 兜底：渲染侧 400ms 内没回话就按估算高度硬显示，避免「点了没反应」
    setTimeout(() => {
      if (!this._pendingShow) return;
      this._pendingShow = false;
      this._showAt(360);
    }, 400);
  }

  _showAt(contentHeight) {
    const win = this._popup;
    if (!win || win.isDestroyed()) return;
    this._pendingShow = false;
    const h = Math.max(120, Math.round(contentHeight));
    const w = POPUP_WIDTH + POPUP_PADDING * 2;
    const total = h + POPUP_PADDING * 2;
    const rect = this._placeRect(w, total);
    // setBounds 一次到位：先 setContentSize 再 setPosition 会有两步的位移可见
    try { win.setBounds(rect); } catch {  }
    win.show();
    win.focus();
    // 菜单弹出瞬间的鼠标抬起（右键托盘时的 button-up）可能落到刚出现的窗口上，
    // 加上系统焦点切换的抖动，这里留一个极短的输入静默期，避免误触到「退出」这种行
    this._shownAt = Date.now();
    win.webContents.send('tray:shown');
    this._pushTimerStart();
    if (process.env.CARMINIUM_TRAY_PROBE === '1') {
      console.log('[tray] showAt', { rect, got: win.getContentSize(), win: win.getSize() });
    }
  }

  // 把「托盘图标在哪、任务栏在哪边」定下来，之后所有尺寸变化都对着它算
  _resolveAnchor() {
    let tb = null;
    try { tb = this._tray ? this._tray.getBounds() : null; } catch { tb = null; }
    const hasIcon = !!(tb && tb.width > 0 && tb.height > 0);

    if (!hasIcon) {
      // 图标位置拿不到（托盘溢出区）：贴工作区右下角。
      // 🔴 不要退回鼠标坐标 —— 那样每次弹出的位置都跟着指针跑，看起来就是「窗口乱跑」。
      const wa = screen.getPrimaryDisplay().workArea;
      return { dir: 'bottom', wa, cx: wa.x + wa.width - 80, iconTop: wa.y + wa.height };
    }

    const cx = tb.x + tb.width / 2;
    const cy = tb.y + tb.height / 2;
    const display = screen.getDisplayNearestPoint({ x: cx, y: cy });
    const wa = display.workArea;

    let dir = 'bottom';
    if (cy < wa.y) dir = 'top';
    else if (cx < wa.x) dir = 'left';
    else if (cx > wa.x + wa.width) dir = 'right';

    return {
      dir, wa, cx, cy,
      iconTop: tb.y,
      iconBottom: tb.y + tb.height,
      iconLeft: tb.x,
      iconRight: tb.x + tb.width,
    };
  }

  _placeRect(width, height) {
    const a = this._anchor || this._resolveAnchor();
    const wa = a.wa;
    const gap = POPUP_GAP;
    const clampX = (v) => Math.min(Math.max(v, wa.x + gap), Math.max(wa.x + gap, wa.x + wa.width - width - gap));
    const clampY = (v) => Math.min(Math.max(v, wa.y + gap), Math.max(wa.y + gap, wa.y + wa.height - height - gap));

    let x;
    let y;
    if (a.dir === 'top') {
      // 任务栏在上：菜单挂在图标下面，横向对齐图标中心
      x = clampX(a.cx - width / 2);
      y = clampY((a.iconBottom || wa.y) + gap);
    } else if (a.dir === 'left') {
      x = wa.x + gap;
      y = clampY(a.cy - height + 40);
    } else if (a.dir === 'right') {
      x = wa.x + wa.width - width - gap;
      y = clampY(a.cy - height + 40);
    } else {
      // 任务栏在下（绝大多数情况）：底边贴图标上沿，内容变高时向上长
      x = clampX(a.cx - width / 2);
      const bottom = Math.min((a.iconTop || wa.y + wa.height) - gap, wa.y + wa.height - gap);
      y = bottom - height;
    }
    return { x: Math.round(x), y: Math.round(y), width, height };
  }

  // ── 状态 ─────────────────────────────────────────────────────────────

  setPalette(palette) {
    this._palette = (palette && palette.vars) || null;
    this._tint = tintHsl(palette && palette.rgb);
    if (this._isPopupVisible()) this._sendState(true);
  }

  _state() {
    const p = this._player;
    const track = p && p.currentTrack;
    const duration = p && p.duration ? p.duration : 0;
    const position = p && p.position ? p.position : 0;
    const coverBase = (this._deps.coverBase && this._deps.coverBase()) || '';
    return {
      theme: this._currentTheme(),
      palette: this._palette,
      tint: this._tint || '',
      language: this._settings.get('language', 'zh-CN'),
      // 界面字体：托盘窗口是独立 origin，拿不到主界面写在 <html> 上的 --ui-font
      uiFont: this._settings.get('ui_font', '') || '',
      jpFont: this._settings.get('ui_jp_font', false) === true,
      jpFontList: this._settings.get('lyrics_jp_font', '') || '',
      playing: !!(p && p.isPlaying),
      liked: !!(p && p.isCurrentLiked),
      progress: duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0,
      // 跟随「设置 → 波形进度条」：托盘里的进度条照正在播放页那条走，同一个开关
      wave: this._settings.get('wave_progress', true) !== false,
      time: this._timeText(position, duration),
      track: track ? {
        title: track.title || '',
        artist: track.artist || track.album_artist || '',
        album: track.album || '',
        cover: track.has_cover && coverBase
          ? `${coverBase}/cover/${encodeURIComponent(track.id)}?size=128`
          : '',
      } : null,
    };
  }

  _currentTheme() {
    const mode = this._settings.get('theme', 'system');
    if (mode === 'dark' || mode === 'light') return mode;
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  }

  _timeText(position, duration) {
    const fmt = (ms) => {
      const total = Math.max(0, Math.floor((ms || 0) / 1000));
      const m = Math.floor(total / 60);
      const s = total % 60;
      return m + ':' + String(s).padStart(2, '0');
    };
    if (!duration) return null;
    // 与「正在播放」页的 .np-time-row 同口径：左边已播，右边剩余（带负号）
    return {
      cur: fmt(position),
      rem: '-' + fmt(Math.max(0, duration - position)),
    };
  }

  _sendState(force) {
    if (!this._popup || this._popup.isDestroyed()) return;
    const state = this._state();
    const key = JSON.stringify(state);
    if (!force && key === this._lastStateKey) return;
    this._lastStateKey = key;
    try { this._popup.webContents.send('tray:state', state); } catch {  }
  }

  _pushProgress() {
    if (!this._isPopupVisible()) return;
    this._sendState(false);
  }

  _pushTimerStart() {
    this._pushTimerStop();
    this._progressTimer = setInterval(() => this._sendState(false), 1000);
  }

  _pushTimerStop() {
    if (this._progressTimer) {
      clearInterval(this._progressTimer);
      this._progressTimer = null;
    }
  }

  _refresh(force) {
    this._updateTooltip();
    this._refreshNativeMenu();
    if (this._isPopupVisible()) this._sendState(!!force);
  }

  // ── 动作 ─────────────────────────────────────────────────────────────

  _handleAction(action) {
    const p = this._player;
    if (process.env.CARMINIUM_TRAY_PROBE === '1') {
      console.log('[tray] action', action, 'after', Date.now() - (this._shownAt || 0), 'ms');
    }
    if (action && Date.now() - (this._shownAt || 0) < 180) return;
    try {
      switch (action) {
        case 'prev':
          if (p) p.prevTrack();
          break;
        case 'next':
          if (p) p.nextTrack();
          break;
        case 'toggle':
          if (p) { if (p.isPlaying) p.pause(); else p.play(); }
          break;
        case 'like':
          if (p) p.toggleLiked();
          break;
        case 'show':
          this._hidePopup();
          if (this._deps.showMain) this._deps.showMain();
          break;
        case 'settings':
          this._hidePopup();
          if (this._deps.showMain) this._deps.showMain('settings');
          break;
        case 'quit':
          this._hidePopup();
          this._destroyPopup();
          if (this._deps.quit) this._deps.quit();
          break;
        default:
          break;
      }
    } catch (e) {
      console.warn('[tray] 动作执行失败:', action, e.message);
    }
    if (action === 'prev' || action === 'next' || action === 'toggle' || action === 'like') {
      // player 事件是异步回来的，先同步重推一次让菜单立刻响应
      setTimeout(() => this._sendState(true), 30);
    }
  }

  _bindIpc() {
    if (this._ipcBound) return;
    this._ipcBound = true;

    ipcMain.handle('tray_state', () => this._state());
    ipcMain.on('tray_action', (e, action) => this._handleAction(String(action || '')));
    ipcMain.on('tray_ready', (_e, height) => {
      const px = parseFloat(height);
      const target = Number.isFinite(px) ? px : 360;
      if (this._pendingShow || this._isPopupVisible()) {
        this._pendingShow = false;
        if (!this._isPopupVisible()) this._showAt(target);
        else {
          // 高度变化（切曲后标题换行、时间变长）：只改尺寸并保持锚点不动，
          // 从底边向上长——重算位置会让菜单「跳」一下
          const total = Math.round(target) + POPUP_PADDING * 2;
          const [cw, ch] = this._popup.getContentSize();
          if (Math.abs(ch - total) > 1) {
            const rect = this._placeRect(cw, total);
            try { this._popup.setBounds(rect); } catch {  }
          }
        }
      }
    });
    ipcMain.on('tray_hide', () => this._hidePopup());

    // 非 win/mac：原生菜单需要知道当前状态
    ipcMain.handle('tray_native_supported', () => TrayController.isSupported());

    // 无鼠标环境下的验证入口（CDP 探针用）：只在显式开了环境变量时注册
    if (process.env.CARMINIUM_TRAY_PROBE === '1') {
      ipcMain.handle('tray_probe', (_e, action) => {
        const task = String(action || '');
        if (task === 'show') {
          this._showPopup();
          return { visible: this._isPopupVisible() };
        }
        if (task === 'show-noclick') {
          // 诊断用：忽略鼠标事件，区分「系统/物理点击落进来」和「代码自己发了动作」
          this._showPopup();
          setTimeout(() => {
            if (this._popup && !this._popup.isDestroyed()) this._popup.setIgnoreMouseEvents(true);
          }, 120);
          return { visible: this._isPopupVisible() };
        }
        if (task === 'hide') {
          this._hidePopup();
          return { visible: this._isPopupVisible() };
        }
        return {
          enabled: this._enabled,
          tray: !!this._tray,
          popup: !!this._popup,
          visible: this._isPopupVisible(),
          size: this._popup && !this._popup.isDestroyed() ? this._popup.getContentSize() : null,
          position: this._popup && !this._popup.isDestroyed() ? this._popup.getPosition() : null,
          trayBounds: this._tray && !this._tray.isDestroyed() ? this._tray.getBounds() : null,
          cursor: screen.getCursorScreenPoint(),
          workArea: screen.getPrimaryDisplay().workArea,
          state: this._state(),
        };
      });
    }
  }

  _createNativeTray() {
    if (this._tray) return;
    const icon = this._trayIcon();
    if (!icon) return;
    this._tray = new Tray(icon);
    this._tray.setToolTip(this._displayName);
    this._tray.setContextMenu(this._nativeMenu());
  }

  _nativeMenu() {
    const p = this._player;
    const track = p && p.currentTrack;
    const L = this._labels();
    const items = [];
    if (track) {
      items.push({ label: `${track.title || ''}${track.artist ? ' - ' + track.artist : ''}`, enabled: false });
      items.push({ type: 'separator' });
    }
    items.push(
      { label: L.prev, click: () => p && p.prevTrack() },
      { label: p && p.isPlaying ? L.pause : L.play, click: () => this._handleAction('toggle') },
      { label: L.next, click: () => p && p.nextTrack() },
      { type: 'separator' },
      { label: L.show, click: () => this._deps.showMain && this._deps.showMain() },
      { label: L.settings, click: () => this._deps.showMain && this._deps.showMain('settings') },
      { type: 'separator' },
      { label: L.quit, click: () => this._deps.quit && this._deps.quit() },
    );
    return Menu.buildFromTemplate(items);
  }

  _labels() {
    const lang = this._settings.get('language', 'zh-CN');
    const dict = {
      'zh-CN': { prev: '上一首', next: '下一首', play: '播放', pause: '暂停', show: '显示主窗口', settings: '设置', quit: '退出 Carminium' },
      'zh-TW': { prev: '上一首', next: '下一首', play: '播放', pause: '暫停', show: '顯示主介面', settings: '設定', quit: '結束 Carminium' },
      ja: { prev: '前の曲', next: '次の曲', play: '再生', pause: '一時停止', show: 'メイン画面を表示', settings: '設定', quit: 'Carminium を終了' },
      en: { prev: 'Previous', next: 'Next', play: 'Play', pause: 'Pause', show: 'Show main window', settings: 'Settings', quit: 'Quit Carminium' },
      ru: { prev: 'Предыдущий', next: 'Следующий', play: 'Воспроизвести', pause: 'Пауза', show: 'Открыть окно', settings: 'Настройки', quit: 'Выйти из Carminium' },
    };
    return dict[lang] || dict['zh-CN'];
  }

  _refreshNativeMenu() {
    if (TrayController.isSupported()) return;
    if (this._tray && !this._tray.isDestroyed()) this._tray.setContextMenu(this._nativeMenu());
  }

  dispose() {
    this._disposed = true;
    this._pushTimerStop();
    try {
      this._player.removeListener('track_changed', this._onPlayerChange);
      this._player.removeListener('state_changed', this._onPlayerChange);
      this._player.removeListener('liked_changed', this._onPlayerChange);
      this._player.removeListener('position_changed', this._onPlayerTick);
    } catch {  }
    this._destroyPopup();
    this._destroyTray();
    if (this._ipcBound) {
      this._ipcBound = false;
      try { ipcMain.removeHandler('tray_state'); } catch {  }
      try { ipcMain.removeHandler('tray_native_supported'); } catch {  }
      try { ipcMain.removeHandler('tray_probe'); } catch {  }
      try { ipcMain.removeAllListeners('tray_action'); } catch {  }
      try { ipcMain.removeAllListeners('tray_ready'); } catch {  }
      try { ipcMain.removeAllListeners('tray_hide'); } catch {  }
    }
  }
}

module.exports = { TrayController };
