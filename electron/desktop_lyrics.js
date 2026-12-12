'use strict';

/**
 * 桌面歌词：独立置顶悬浮窗（无边框 / 透明 / 不进任务栏 / 可拖动）。
 *
 * - 窗口只消费 player 事件，不依赖主窗渲染进程（与 taskbar_lyrics 同一套模型）。
 * - 歌词解析与「主行 + 副行」组装来自 ./lyrics_parse（与任务栏歌词同一份实现）。
 * - 位置与尺寸落盘在 settings 的 desktop_lyrics_bounds（DIP），拖动/缩放后防抖保存。
 * - 锁定后鼠标穿透，解锁入口在设置页与正在播放页的歌词设置弹层。
 *
 * ⚠️ 透明窗口无法回读桌面内容：背板只能用接近不透明的实色，不要依赖 backdrop-filter。
 */

const path = require('path');
const { BrowserWindow, ipcMain, screen, nativeTheme } = require('electron');
const { parseLyricLines, buildLineItems } = require('./lyrics_parse');

// 逐字高亮靠窗口内插值，位置事件 300ms 一次即可（任务栏歌词为 400ms）。
const POSITION_PUSH_MS = 300;
const SAVE_BOUNDS_DEBOUNCE_MS = 600;

const MIN_WIDTH = 320;
const MAX_WIDTH = 1600;
const MIN_HEIGHT = 84;

// 窗口用 -webkit-app-region: drag 拖动，鼠标事件会被系统拖动逻辑吃掉，
// 渲染层收不到 mousemove → 「悬停出工具条」只能由主进程轮询光标判断。
const HOVER_POLL_MS = 140;

// 窗口默认离工作区底边这么高，避开任务栏与常见 Dock。
const DEFAULT_BOTTOM_GAP = 96;

const FONT_MIN = 24;
const FONT_MAX = 72;

// 与主窗歌词同一套度量：行高 1.6、翻译 0.56em、翻译上边 0.06em。
// 上下内边距（行高之外）＝ 窗口 8px 阴影留边 + .mdx 壳 8px + 内容卡 10px。
const AXIS_INSET = 26;
const LINE_HEIGHT_RATIO = 1.6;
const SUB_LINE_RATIO = 0.56;
const SUB_LINE_HEIGHT_RATIO = 1.4;
const SUB_GAP_RATIO = 0.06;

const SETTING_KEYS = [
  'desktop_lyrics',
  'desktop_lyrics_font_size',
  'desktop_lyrics_align',
  'desktop_lyrics_double_line',
  'desktop_lyrics_show_translation',
  'desktop_lyrics_word_by_word',
  'theme',
  'desktop_lyrics_opacity',
  'desktop_lyrics_locked',
  'desktop_lyrics_width',
  'desktop_lyrics_bounds',
  'language',
  'ui_font',
  'lyrics_font',
  // 日语歌词字体走「字体策略 → 歌词字体」那一组，不是界面日语字体开关。
  'lyrics_jp_font',
  'lyrics_jp_use_distinct',
];

// 工具条的提示文案：这个窗口不加载整个 i18n 字典（342KB），只带这几条。
const LABELS = {
  'zh-CN': { fontSize: '字号', alignLeft: '左对齐', alignCenter: '居中', alignRight: '右对齐', prev: '上一首', play: '播放', pause: '暂停', next: '下一首', lock: '锁定歌词', unlock: '解锁歌词', settings: '桌面歌词设置', close: '关闭桌面歌词' },
  'zh-TW': { fontSize: '字級', alignLeft: '靠左對齊', alignCenter: '置中', alignRight: '靠右對齊', prev: '上一首', play: '播放', pause: '暫停', next: '下一首', lock: '鎖定歌詞', unlock: '解鎖歌詞', settings: '桌面歌詞設定', close: '關閉桌面歌詞' },
  ja: { fontSize: '文字サイズ', alignLeft: '左揃え', alignCenter: '中央揃え', alignRight: '右揃え', prev: '前の曲', play: '再生', pause: '一時停止', next: '次の曲', lock: '歌詞を固定', unlock: '固定を解除', settings: 'デスクトップ歌詞の設定', close: 'デスクトップ歌詞を閉じる' },
  en: { fontSize: 'Font size', alignLeft: 'Align left', alignCenter: 'Align center', alignRight: 'Align right', prev: 'Previous track', play: 'Play', pause: 'Pause', next: 'Next track', lock: 'Lock lyrics', unlock: 'Unlock lyrics', settings: 'Desktop lyrics settings', close: 'Close desktop lyrics' },
  ru: { fontSize: 'Размер шрифта', alignLeft: 'По левому краю', alignCenter: 'По центру', alignRight: 'По правому краю', prev: 'Предыдущий трек', play: 'Воспроизвести', pause: 'Пауза', next: 'Следующий трек', lock: 'Закрепить текст', unlock: 'Открепить текст', settings: 'Настройки текста на рабочем столе', close: 'Закрыть текст на рабочем столе' },
};

function _clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

class DesktopLyricsController {
  constructor(player, library = null, settings = null) {
    this._player = player;
    this._library = library;
    this._settings = settings;
    this._bridge = null;

    this._win = null;
    this._lines = [];
    this._lineIdx = -1;
    this._cfg = this._readConfig();
    this._lastPosPush = 0;
    this._lastLocked = null;
    this._lastBounds = null;
    this._showMain = null;
    // 主窗推来的 --md-* 令牌（{ vars, rgb }），桌面歌词与主界面同色。
    this._palette = null;

    this._saveTimer = null;
    this._broadcastTimer = null;
    this._suppressBoundsSave = false;
    this._started = false;

    this._hoverTimer = null;
    this._hoverInside = false;

    this._onTrackChanged = () => {
      this._rebuildLyrics();
      this._pushState();
    };
    this._onLyricsChanged = () => {
      this._rebuildLyrics();
      this._pushState();
    };
    this._onPositionChanged = (pos) => this._onPosition(pos);
    this._onStateChanged = () => this._pushState();
    this._onThemeUpdated = () => this._pushState();

    player.on('track_changed', this._onTrackChanged);
    player.on('lyrics_changed', this._onLyricsChanged);
    player.on('position_changed', this._onPositionChanged);
    player.on('state_changed', this._onStateChanged);
    nativeTheme.on('updated', this._onThemeUpdated);

    this._bindIpc();
  }

  setBridge(bridge) {
    if (!bridge) return;
    this._bridge = bridge;
    bridge.on('settings_changed', (settingsJson) => this._onSettingsChanged(settingsJson));
  }

  // 唤起主窗（工具条的「设置」按钮）：由 main.js 注入，避免 controller 直接持有窗口。
  setShowMain(fn) {
    this._showMain = typeof fn === 'function' ? fn : null;
  }

  /** 主窗推送的取色令牌（与托盘菜单同一条通道），窗口拿到后整份套用。 */
  setPalette(palette) {
    this._palette = palette && palette.vars ? palette : null;
    if (this._cfg.enabled) this._pushState();
  }

  _isDark() {
    const theme = this._settings ? String(this._settings.get('theme', 'system')) : 'system';
    if (theme === 'light') return false;
    if (theme === 'dark') return true;
    return nativeTheme.shouldUseDarkColors;
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._rebuildLyrics();
    if (this._cfg.enabled) this._enable();
  }

  _bindIpc() {
    this._ipcCommand = (event, cmd) => {
      if (!this._ownsSender(event)) return;
      this._handleCommand(String(cmd || ''));
    };
    ipcMain.on('desktop_lyrics:command', this._ipcCommand);
  }

  _ownsSender(event) {
    const win = this._win;
    if (!win || win.isDestroyed()) return false;
    return event.sender === win.webContents;
  }

  _readConfig() {
    const s = this._settings;
    if (!s) {
      return {
        enabled: false,
        fontSize: 40,
        align: 'left',
        doubleLine: true,
        showTranslation: true,
        wordByWord: true,
        opacity: 100,
        locked: false,
        width: 900,
        bounds: null,
        lyricsFontFamily: '',
        uiFontFamily: '',
        jpDistinct: true,
        jpFontFamily: '',
        language: 'zh-CN',
      };
    }
    const align = String(s.get('desktop_lyrics_align', 'left'));
    const bounds = s.get('desktop_lyrics_bounds', null);
    const lang = String(s.get('language', 'zh-CN'));

    return {
      enabled: s.get('desktop_lyrics', false) === true,
      fontSize: _clampInt(s.get('desktop_lyrics_font_size', 40), FONT_MIN, FONT_MAX, 40),
      // 主窗歌词默认左对齐（居中排版是可选设置），桌面歌词跟它保持一致。
      align: ['left', 'center', 'right'].includes(align) ? align : 'left',
      doubleLine: s.get('desktop_lyrics_double_line', true) !== false,
      showTranslation: s.get('desktop_lyrics_show_translation', true) !== false,
      wordByWord: s.get('desktop_lyrics_word_by_word', true) !== false,
      opacity: _clampInt(s.get('desktop_lyrics_opacity', 100), 30, 100, 100),
      locked: s.get('desktop_lyrics_locked', false) === true,
      width: _clampInt(s.get('desktop_lyrics_width', 900), MIN_WIDTH, MAX_WIDTH, 900),
      bounds: bounds && typeof bounds === 'object' ? bounds : null,
      // 正文字体＝主窗歌词正文的字体设置（lyrics_font），不是界面字体。
      // 空值＝主窗那边也是"继承 --ui-font"，这里同样不设，落到 body 的 --ui-font。
      lyricsFontFamily: String(s.get('lyrics_font', '') || '').trim(),
      // 界面字体：只用于「翻译行回落」与 lyrics_font 为空时的继承栈，与主窗 --ui-font 同源。
      uiFontFamily: String(s.get('ui_font', '') || '').trim(),
      // 日语歌词沿用「日语歌词字体」那组设置（含独立开关），与主窗歌词同一策略。
      // jpDistinct 要单独带出去：主窗的「整首含日语」容器类（.np-lyrics.jp）
      // 在 lyrics_jp_font 为空时会落到 Yu Gothic 那条兜底栈，渲染层要照抄。
      jpDistinct: s.get('lyrics_jp_use_distinct', true) !== false,
      jpFontFamily: s.get('lyrics_jp_use_distinct', true) !== false
        ? String(s.get('lyrics_jp_font', '') || '').trim()
        : '',
      language: LABELS[lang] ? lang : 'zh-CN',
    };
  }

  _onSettingsChanged(settingsJson) {
    let data;
    try {
      data = JSON.parse(settingsJson);
    } catch {
      return;
    }
    if (!Object.keys(data).some((k) => SETTING_KEYS.includes(k))) return;

    this._cfg = this._readConfig();

    if (!this._cfg.enabled) {
      this._disable();
      return;
    }
    if (!this._win) {
      this._enable();
      return;
    }

    this._applyLock();
    this._applySize();
    this._pushState();
  }

  _enable() {
    if (this._win && !this._win.isDestroyed()) {
      this._pushState();
      return;
    }

    const bounds = this._resolveBounds();
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      roundedCorners: true,
      // 尺寸由设置控制（字号 × 行数决定高度、宽度滑块决定宽度），
      // 不开放拖边：frameless + transparent 下原生 resize 边框不可靠。
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      title: 'Desktop Lyrics',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        zoomFactor: 1,
      },
    });

    this._win = win;
    this._lastLocked = null;

    try {
      // 'screen-saver' 层才能稳住在普通窗口与全屏播放器之上。
      win.setAlwaysOnTop(true, 'screen-saver');
    } catch { }

    win.on('move', () => this._scheduleSaveBounds());
    win.on('resize', () => this._scheduleSaveBounds());
    win.on('closed', () => {
      this._flushSaveBounds();
      this._win = null;
      this._lastLocked = null;
    });

    win.webContents.on('did-finish-load', () => {
      // profile 的 origin 缩放会把小窗一起带大，必须钉回 1。
      try { win.webContents.setZoomFactor(1); } catch { }
      this._pushState();
    });

    win.loadFile(path.join(__dirname, '..', 'web', 'desktop_lyrics.html')).catch((e) => {
      console.warn('[desktop-lyrics] 页面加载失败:', e.message);
    });

    this._applyLock();
    this._startHoverPolling();
    // 没有曲目时不显示空窗（_pushState 也会 hide，这里只是别把它又 show 回来）。
    const showIfTrack = () => {
      if (win.isDestroyed() || !this._cfg.enabled) return;
      if (!this._player.currentTrack) return;
      if (!win.isVisible()) {
        try { win.showInactive(); } catch { }
      }
    };

    win.once('ready-to-show', showIfTrack);

    // 兜底：个别环境下 ready-to-show 不触发（透明窗首帧），2s 后补一次。
    setTimeout(showIfTrack, 2000).unref?.();
  }

  _disable() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._stopHoverPolling();
    const win = this._win;
    this._win = null;
    this._lastLocked = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { }
    }
  }

  _resolveBounds() {
    const cfg = this._cfg;
    const height = this._heightFor(cfg.fontSize, cfg.doubleLine);
    const wa = screen.getPrimaryDisplay().workArea;
    // 用户设定的宽度不超过屏幕可用宽度（换到小屏幕后不要把窗口撑出边界）。
    const width = _clampInt(
      Math.min(cfg.width, Math.round(wa.width * 0.94)),
      MIN_WIDTH,
      MAX_WIDTH,
      Math.min(900, wa.width)
    );
    const saved = cfg.bounds;

    if (saved && this._boundsVisible(saved)) {
      // 宽度/高度可能因设置变化与保存时不同：保持中心点不动，别让歌词歪向一边。
      const savedW = Number(saved.width) || width;
      const savedH = Number(saved.height) || height;
      return {
        x: Math.round(saved.x + savedW / 2 - width / 2),
        y: Math.round(saved.y + savedH / 2 - height / 2),
        width,
        height,
      };
    }

    return {
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + wa.height - height - DEFAULT_BOTTOM_GAP),
      width,
      height,
    };
  }

  // 保存的位置可能来自已拔掉的显示器：至少要有 120×60 落在某块工作区里。
  _boundsVisible(b) {
    const x = Number(b.x);
    const y = Number(b.y);
    const w = Number(b.width);
    const h = Number(b.height);
    if (![x, y, w, h].every(Number.isFinite)) return false;

    for (const display of screen.getAllDisplays()) {
      const wa = display.workArea;
      const overlapX = Math.min(x + w, wa.x + wa.width) - Math.max(x, wa.x);
      const overlapY = Math.min(y + h, wa.y + wa.height) - Math.max(y, wa.y);
      if (overlapX >= 120 && overlapY >= 60) return true;
    }
    return false;
  }

  _heightFor(fontSize, doubleLine) {
    const main = fontSize * LINE_HEIGHT_RATIO;
    // 副行行高是 1.4（主窗 .np-lyrics-trans 的 line-height），不能套主行的 1.6。
    const sub = doubleLine
      ? fontSize * SUB_LINE_RATIO * SUB_LINE_HEIGHT_RATIO + fontSize * SUB_GAP_RATIO
      : 0;
    return Math.max(MIN_HEIGHT, Math.round(main + sub + AXIS_INSET * 2));
  }

  // 字号/行数变了就跟着调窗口高度，并保持垂直中心不动（否则歌词会往下沉）。
  // 宽度始终跟随 desktop_lyrics_width（窗口本身不可拖边改尺寸）。
  _applySize() {
    const win = this._win;
    if (!win || win.isDestroyed()) return;
    const cfg = this._cfg;
    const targetH = this._heightFor(cfg.fontSize, cfg.doubleLine);
    const b = win.getBounds();
    let targetW = b.width;
    try {
      const wa = screen.getDisplayMatching(b).workArea;
      targetW = _clampInt(Math.min(cfg.width, Math.round(wa.width * 0.94)), MIN_WIDTH, MAX_WIDTH, b.width);
    } catch { }

    if (Math.abs(b.height - targetH) < 2 && Math.abs(b.width - targetW) < 2) return;

    const centerY = b.y + b.height / 2;
    const centerX = b.x + b.width / 2;
    const next = {
      x: Math.round(centerX - targetW / 2),
      y: Math.round(centerY - targetH / 2),
      width: targetW,
      height: targetH,
    };
    this._suppressBoundsSave = true;
    try {
      win.setBounds(next);
    } catch { }
    this._suppressBoundsSave = false;
    this._scheduleSaveBounds();
  }

  _startHoverPolling() {
    this._stopHoverPolling();
    this._hoverInside = false;
    this._hoverTimer = setInterval(() => this._pollHover(), HOVER_POLL_MS);
    if (this._hoverTimer.unref) this._hoverTimer.unref();
  }

  _stopHoverPolling() {
    if (this._hoverTimer) {
      clearInterval(this._hoverTimer);
      this._hoverTimer = null;
    }
    if (this._hoverInside) {
      this._hoverInside = false;
      this._send({ type: 'hover', inside: false });
    }
  }

  _pollHover() {
    const win = this._win;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    // 锁定后鼠标已经穿透，工具条也不会显示，不必再测。
    if (this._cfg.locked) {
      if (this._hoverInside) {
        this._hoverInside = false;
        this._send({ type: 'hover', inside: false });
      }
      return;
    }

    let cursor;
    try {
      cursor = screen.getCursorScreenPoint();
    } catch {
      return;
    }
    const b = win.getBounds();
    const inside =
      cursor.x >= b.x && cursor.x < b.x + b.width &&
      cursor.y >= b.y && cursor.y < b.y + b.height;
    if (inside === this._hoverInside) return;
    this._hoverInside = inside;
    this._send({ type: 'hover', inside });
  }

  _applyLock() {
    const win = this._win;
    if (!win || win.isDestroyed()) return;
    const locked = this._cfg.locked;
    if (this._lastLocked === locked) return;
    this._lastLocked = locked;
    try {
      win.setIgnoreMouseEvents(locked, { forward: true });
    } catch { }
    if (locked) {
      try { win.setFocusable(false); } catch { }
      if (this._hoverInside) {
        this._hoverInside = false;
        this._send({ type: 'hover', inside: false });
      }
    } else {
      try { win.setFocusable(true); } catch { }
    }
    this._pushState();
  }

  _scheduleSaveBounds() {
    const win = this._win;
    if (win && !win.isDestroyed()) this._lastBounds = win.getBounds();
    if (this._suppressBoundsSave) return;
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._flushSaveBounds();
    }, SAVE_BOUNDS_DEBOUNCE_MS);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  _flushSaveBounds() {
    const win = this._win;
    const b = win && !win.isDestroyed() ? win.getBounds() : this._lastBounds;
    if (!b) return;
    this._lastBounds = b;
    if (!this._settings) return;
    const prev = this._settings.get('desktop_lyrics_bounds', null);
    if (
      prev && Number(prev.x) === b.x && Number(prev.y) === b.y &&
      Number(prev.width) === b.width && Number(prev.height) === b.height
    ) {
      return;
    }
    try {
      this._settings.set('desktop_lyrics_bounds', {
        x: b.x, y: b.y, width: b.width, height: b.height,
      });
    } catch { }
  }

  _handleCommand(cmd) {
    // 设置块里的 Slider / Button Group 走 key:value 形式（比一个个 case 好扩）。
    if (cmd.indexOf('font_size:') === 0) {
      const next = _clampInt(cmd.slice(10), FONT_MIN, FONT_MAX, this._cfg.fontSize);
      if (next === this._cfg.fontSize) return;
      this._cfg.fontSize = next;
      this._saveSetting('desktop_lyrics_font_size', next, true);
      this._applySize();
      this._pushState();
      return;
    }
    if (cmd.indexOf('align:') === 0) {
      const val = cmd.slice(6);
      if (!['left', 'center', 'right'].includes(val) || val === this._cfg.align) return;
      this._cfg.align = val;
      this._saveSetting('desktop_lyrics_align', val, true);
      this._pushState();
      return;
    }
    switch (cmd) {
      case 'toggle':
        try {
          if (this._player.isPlaying) this._player.pause();
          else this._player.play();
        } catch { }
        return;
      case 'prev':
        try { this._player.prevTrack(); } catch { }
        return;
      case 'next':
        try { this._player.nextTrack(); } catch { }
        return;
      case 'lock':
        this._setLocked(true);
        return;
      case 'unlock':
        this._setLocked(false);
        return;
      case 'close':
        this._saveSetting('desktop_lyrics', false);
        this._cfg.enabled = false;
        this._disable();
        return;
      case 'settings':
        if (this._showMain) this._showMain('settings');
        return;
      default:
        return;
    }
  }

  _setLocked(locked) {
    if (this._cfg.locked === locked) return;
    this._cfg.locked = locked;
    this._saveSetting('desktop_lyrics_locked', locked);
    this._applyLock();
    this._pushState();
  }

  // 主进程侧改设置：落盘 + 广播，设置页与正在播放页的开关要立刻对齐。
  // quiet=true 时只落盘、广播合并到 200ms 后（Slider 拖动会连发几十次，逐次广播会把
  // 主窗整棵设置树刷新几十遍）。
  _saveSetting(key, value, quiet) {
    if (!this._settings) return;
    try {
      this._settings.set(key, value);
    } catch {
      return;
    }
    if (!(this._bridge && typeof this._bridge.broadcastSettings === 'function')) return;
    if (!quiet) {
      this._bridge.broadcastSettings();
      return;
    }
    if (this._broadcastTimer) clearTimeout(this._broadcastTimer);
    this._broadcastTimer = setTimeout(() => {
      this._broadcastTimer = null;
      if (this._bridge && typeof this._bridge.broadcastSettings === 'function') {
        this._bridge.broadcastSettings();
      }
    }, 200);
    if (this._broadcastTimer.unref) this._broadcastTimer.unref();
  }

  _rebuildLyrics() {
    const track = this._player.currentTrack;
    const raw = track && track.lyrics ? String(track.lyrics) : '';
    this._lines = raw ? parseLyricLines(raw) : [];
    this._lineIdx = this._lines.length > 0 ? this._indexAt(Number(this._player.position) || 0) : -1;
  }

  _indexAt(positionMs) {
    let idx = -1;
    for (let i = 0; i < this._lines.length; i++) {
      if (positionMs >= this._lines[i].time) idx = i;
      else break;
    }
    return idx;
  }

  _onPosition(pos) {
    if (!this._cfg.enabled) return;
    const ms = Number(pos) || 0;

    if (this._lines.length > 0) {
      const idx = this._indexAt(ms);
      if (idx !== this._lineIdx) {
        this._lineIdx = idx;
        this._pushState();
        return;
      }
    }

    const now = Date.now();
    if (now - this._lastPosPush < POSITION_PUSH_MS) return;
    this._lastPosPush = now;
    this._send({ type: 'position', position: ms, playing: !!this._player.isPlaying });
  }

  _buildState() {
    const track = this._player.currentTrack;
    const cfg = this._cfg;
    const isDark = this._isDark();
    // 主窗的 `.np-lyrics.jp` 是整首歌级别的判定（track.lyrics 含かな + 独立字体开关），
    // 这里按已解析的行（含翻译行，主窗扫的也是原始文本）推同一件事，
    // 避免逐行判定让「日语歌里的英文行」走岔。
    const jpClass = cfg.jpDistinct && (this._lines || []).some(
      (l) => /[\u3040-\u309F\u30A0-\u30FF]/.test(String(l.text || '') + String(l.translation || '')),
    );

    return {
      type: 'state',
      config: {
        fontSize: cfg.fontSize,
        lyricsFontFamily: cfg.lyricsFontFamily,
        uiFontFamily: cfg.uiFontFamily,
        jpFontFamily: cfg.jpFontFamily,
        jpClass,
        align: cfg.align,
        doubleLine: cfg.doubleLine,
        showTranslation: cfg.showTranslation,
        wordByWord: cfg.wordByWord,
        opacity: cfg.opacity,
        locked: cfg.locked,
        isDark,
        labels: LABELS[cfg.language] || LABELS['zh-CN'],
      },
      // 主窗内联的 --md-* 变量：渲染层直接写到 :root，配色与主程序完全同源。
      palette: this._palette,
      track: track
        ? {
          id: String(track.id || ''),
          title: String(track.title || ''),
          artist: String(track.artist || track.album_artist || ''),
        }
        : null,
      items: buildLineItems(this._lines, this._lineIdx, track, {
        doubleLine: cfg.doubleLine,
        showTranslation: cfg.showTranslation,
      }),
      playing: !!this._player.isPlaying,
      position: Number(this._player.position) || 0,
    };
  }

  _pushState() {
    if (!this._cfg.enabled) return;
    const payload = this._buildState();
    this._updateVisibility(!!payload.track);
    this._send(payload);
  }

  // 没有曲目时留一个空悬浮窗没有意义：直接藏起来，下次切到曲目再显示。
  _updateVisibility(hasContent) {
    const win = this._win;
    if (!win || win.isDestroyed()) return;
    if (hasContent) {
      if (!win.isVisible()) {
        try { win.showInactive(); } catch { }
      }
    } else if (win.isVisible()) {
      win.hide();
    }
  }

  _send(payload) {
    const win = this._win;
    if (!win || win.isDestroyed()) return;
    if (win.webContents.isLoading()) return;
    try {
      win.webContents.send('desktop_lyrics:state', payload);
    } catch { }
  }

  dispose() {
    if (this._broadcastTimer) {
      clearTimeout(this._broadcastTimer);
      this._broadcastTimer = null;
    }
    try {
      this._player.removeListener('track_changed', this._onTrackChanged);
      this._player.removeListener('lyrics_changed', this._onLyricsChanged);
      this._player.removeListener('position_changed', this._onPositionChanged);
      this._player.removeListener('state_changed', this._onStateChanged);
    } catch { }
    try {
      nativeTheme.removeListener('updated', this._onThemeUpdated);
    } catch { }
    try {
      ipcMain.removeListener('desktop_lyrics:command', this._ipcCommand);
    } catch { }
    this._disable();
    this._started = false;
  }
}

module.exports = { DesktopLyricsController };
