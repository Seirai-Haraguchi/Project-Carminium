'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULTS = {
  volume: 80,
  shuffle: false,
  repeat: 'off',
  theme: 'system',
  // Windows 11 22H2+：DWM acrylic 材质 + 取色 Tinted（web/style.css 的 html.acrylic-window）
  acrylic_background: false,
  music_folders: [],
  playback_state: {},
  audio_output_device: '',
  wasapi_exclusive: false,
  automix: false,
  radical_transitions: false,
  // AutoMix 行为自定义：分别控制专辑连续曲无缝、变速对齐、自动查找过渡点。
  automix_album_gapless: true,
  automix_tempo_match: true,
  automix_auto_transition: true,
  lyrics_progressive_blur: false,
  lyrics_center: false,
  lyrics_font_size: 16,
  lyrics_font: '',
  lyrics_jp_font: '',
  lyrics_jp_use_distinct: false,
  lyrics_credit_filters: '作词,作曲,编曲,和声,对唱,配唱制作人,钢琴,吉他,鼓,贝斯,制作人,制作,混音,混音师,混音室,母带,录音,录音师,录音室,监制,策划,发行,词曲,填词,谱曲,OP,ED,SP',
  resume_playback: false,
  circular_cover: false,
  // 歌曲信息与专辑图的上下顺序：'below_cover' = 专辑图在上（默认），'above_cover' = 歌曲信息在上
  np_info_position: 'below_cover',
  wave_progress: true,
  video_background: false,
  ui_font: '',
  ui_jp_font: false,
  mini_player_lyrics: true,
  np_background_mode: 'cover',
  color_scheme: 'tonal_spot',
  color_spec: '2021',
  monet_source: 'album_cover',
  language: 'zh-CN',
  // 显示名称：'project' = Project Carminium，'zh' = 茜草音乐。
  // 只影响显示用的字符串，不改内部 app 名（userData 路径依赖它）。
  app_display_name: 'project',
  smtc_lyrics: false,

  taskbar_thumb_controls: true,
  // 关闭主窗口＝收进系统托盘继续播放（后台常驻）。托盘菜单由 electron/tray.js 自绘。
  background_tray: true,
  tray_hint_shown: false,
  track_notify: true,
  taskbar_lyrics: false,
  taskbar_lyrics_position: 'auto',
  taskbar_lyrics_auto_max_width: true,
  taskbar_lyrics_auto_adjust_occupied_space: false,
  taskbar_lyrics_max_width: 400,
  taskbar_lyrics_left_margin: 0,
  taskbar_lyrics_right_margin: 0,
  taskbar_lyrics_color_mode: 'taskbar',
  taskbar_lyrics_show_background: false,
  taskbar_lyrics_font_size: 14,
  taskbar_lyrics_font_weight: 400,
  taskbar_lyrics_show_cover: true,
  taskbar_lyrics_word_by_word: true,
  taskbar_lyrics_double_line: true,
  taskbar_lyrics_show_translation: true,
  // 桌面歌词：独立置顶悬浮窗（electron/desktop_lyrics.js + web/desktop_lyrics.*）
  desktop_lyrics: false,
  desktop_lyrics_font_size: 40,
  desktop_lyrics_align: 'left',
  desktop_lyrics_double_line: true,
  desktop_lyrics_show_translation: true,
  desktop_lyrics_word_by_word: true,
  desktop_lyrics_opacity: 100,
  desktop_lyrics_locked: false,
  desktop_lyrics_width: 900,
  // { x, y, width, height }（DIP）；由拖动/字号变化后自动落盘。
  desktop_lyrics_bounds: null,
  artist_separators: ';',
  album_smart_grouping: true,
  tag_editor_path: '',
  cache_dir: '',
  stream_cache_enabled: false,
  stream_cache_limit_mb: 2048,

  discord_rpc: false,
  discord_rpc_show_paused: true,

  discord_rpc_brief_format: '{artist}',

  discord_rpc_client_id: '',
  eq_enabled: false,
  eq_bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  dynamic_bass: false,
  compressor_enabled: false,
  vocal_enhance: false,
  guitar_friendly: false,
  hearing_protection: false,
  // 人声控制：关闭时播放原音轨；开启后分离人声并单独调音量
  vocal_control: false,
  vocal_volume: 100,

  volume_normalization: false,
  volume_normalization_target: '-14',
  onboarding_complete: false,

  // 多声道空间化（只在 >2 声道素材上生效；立体声/单声道一律旁路）
  spatial_audio: true,
  spatial_intensity: 50,
  spatial_externalization: 45,
  spatial_width: 120,
  spatial_depth: 45,
  spatial_room: 40,
  spatial_reflections: 62,
  spatial_tail: 60,

  vbe_enabled: false,
  vbe_amount: 52,
  vbe_cutoff: 120,
  vbe_harm_low: 120,
  vbe_harm_high: 400,
  vbe_attack: 8,
  vbe_release: 120,
  vbe_min_gain: 0.08,
  vbe_oversample: 2,
  vbe_adaptive: true,
  vbe_drive: 2.2,
  // Background scans and remote refreshes can be expensive, so opt in.
  library_auto_refresh: false,
  library_auto_watch: true,
  library_watch_poll_minutes: 10,
  library_watch_debounce_ms: 3000,
  subsonic_auto_sync: true,
  subsonic_sync_interval_minutes: 30,

  np_secondary_actions: [],
  show_quality: true,
  shortcuts: {
    play_pause: 'Space',
    next_track: 'MediaTrackNext',
    prev_track: 'MediaTrackPrevious',
    volume_up: 'Ctrl+ArrowUp',
    volume_down: 'Ctrl+ArrowDown',
    toggle_like: 'Ctrl+l',
    toggle_mute: 'Ctrl+m',
  },
};

/**
 * 把 V1 时代的 Gapless / AutoMix v2 / WSOLA 配置收敛为单一 `automix`。
 * 返回是否发生迁移；调用方负责持久化。
 */
function normalizeLegacySettings(data) {
  let migrated = false;
  if (data.gapless === true && data.automix !== true) {
    data.automix = true;
    migrated = true;
  }
  for (const legacy of ['automix_v2', 'automix_wsola', 'gapless']) {
    if (legacy in data) {
      delete data[legacy];
      migrated = true;
    }
  }

  // 空间化调过一次音（2026-11-15：宽度改为缩放侧向分量、加入宽频带 ILD 与去相关尾音，
  // 默认档整体加浓）。旧存档里的 100/50/50 是按旧算法标的，留着会让"默认"永远偏弱，
  // 所以清一次让新默认生效；用户手动拧过的值也会被重置，只此一次。
  if (!data.spatial_tuning_v2) {
    for (const key of Object.keys(DEFAULTS)) {
      if (key.startsWith('spatial_') && key !== 'spatial_audio') {
        // 直接回填新默认值，不要 delete：_load 是 Object.assign(DEFAULTS, stored)，
        // 删掉键不会恢复默认，只会让 UI 拿到 undefined。
        data[key] = DEFAULTS[key];
        migrated = true;
      }
    }
    data.spatial_tuning_v2 = 1;
    migrated = true;
  }
  return migrated;
}

const NP_SECONDARY_ACTIONS = {
  ids: [
    'shuffle', 'repeat', 'like', 'audio_mode',
    'seek_back_5', 'seek_fwd_5', 'seek_back_30', 'seek_fwd_30',
    'audio_settings', 'mute', 'floating', 'fullscreen',
  ],
  max: 5,
  defaults: ['shuffle', 'repeat', 'like', 'audio_mode'],
};

class AppSettings {
  constructor() {

    let baseDir;
    try {
      const { app } = require('electron');
      if (app && app.getPath) {
        baseDir = app.getPath('userData');
      }
    } catch {  }
    if (!baseDir) {

      if (process.platform === 'win32') {
        baseDir = path.join(process.env.APPDATA || os.homedir(), 'Carminium');
      } else if (process.platform === 'darwin') {
        baseDir = path.join(os.homedir(), 'Library', 'Application Support', 'Carminium');
      } else {

        baseDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Carminium');
      }
    }
    this._dir = baseDir;
    this._path = path.join(this._dir, 'settings.json');
    try {
      fs.mkdirSync(this._dir, { recursive: true });
    } catch {

    }
    this._data = { ...DEFAULTS };
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this._path)) {
        const raw = fs.readFileSync(this._path, 'utf-8');
        const stored = JSON.parse(raw);
        Object.assign(this._data, stored);

        // 合并后 AutoMix 是唯一入口：曾开启 Gapless 的用户保留其无缝诉求，
        // 由 AutoMix 在条件满足时自动选无缝、否则选内容过渡。
        if (normalizeLegacySettings(this._data)) {
          try { this.save(); } catch {  }
        }
      }
    } catch (e) {

      try {
        const bak = this._path + '.bak';
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
        fs.renameSync(this._path, bak);
      } catch {

      }
    }
  }

  save() {
    const tmp = this._path + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this._data, null, 2), 'utf-8');
      fs.renameSync(tmp, this._path);
    } catch (e) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {

      }
      throw e;
    }
  }

  get(key, defaultVal) {
    return key in this._data ? this._data[key] : defaultVal;
  }

  set(key, value) {
    this._data[key] = value;
    this.save();
  }

  update(data) {
    Object.assign(this._data, data);
    this.save();
  }

  all() {
    return { ...this._data };
  }

  getAll() {
    return this.all();
  }

  get dataDir() {
    return this._dir;
  }
}

module.exports = { AppSettings, DEFAULTS, NP_SECONDARY_ACTIONS, normalizeLegacySettings };
