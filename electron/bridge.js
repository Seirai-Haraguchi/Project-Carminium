'use strict';

const { EventEmitter } = require('events');
const { ipcMain, dialog, app, shell, BrowserWindow, net, nativeImage, nativeTheme } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AppDisplayName = require('./app_display_name');

let LoudnessAnalyzer = null;
try {
  ({ LoudnessAnalyzer } = require('./loudness'));
} catch (e) {
  console.warn('[bridge] LoudnessAnalyzer module not available:', e.message);
}

let ProfileStore = null;
let AnalysisService = null;
try {
  ({ ProfileStore } = require('./profile_store'));
  ({ AnalysisService } = require('./analysis_service'));
} catch (e) {
  console.warn('[bridge] ProfileStore/AnalysisService not available:', e.message);
}

// 必须与 web/analysis/analyzer.js 的 PROFILE_VERSION 保持一致：
// v5 起 profile 带 analysisTruncated / edges.*Known（截断分析的尾部证据作废）。
const PROFILE_VERSION = 5;

let AudioQualityProbe = null;
let _qualityClassifyFromSuffix = null;
let _qualityClassifyFromPath = null;
try {
  ({
    AudioQualityProbe,
    classifyFromSuffix: _qualityClassifyFromSuffix,
    classifyFromPath: _qualityClassifyFromPath,
  } = require('./audio_quality'));
} catch (e) {
  console.warn('[bridge] AudioQualityProbe module not available:', e.message);
}

const { LibraryWorkerHost } = require('./library_worker_host');
const { LibraryUpdateWorkerHost } = require('./library_update_worker_host');
const WindowMaterial = require('./window_material');

const _syncingServers = new Set();
const _syncingWebDAVServers = new Set();
const _syncingSMBServers = new Set();

function _dump(obj) {
  return JSON.stringify(obj, null, undefined);
}

// ── 版本信息 / 检查更新 ──────────────────────────────────────────
// 两个远端都问一遍：GitHub 是 origin，GitLab 是 homepage，国内网络下常常只有一个通。
// GitHub 无 release 时退到 tags，GitLab 同理；最后取版本号最大的那个候选。
const UPDATE_GH_SLUG = 'Seirai-Haraguchi/Project-Carminium';
const UPDATE_GH_API = 'https://api.github.com/repos/' + UPDATE_GH_SLUG;
const UPDATE_GH_WEB = 'https://github.com/' + UPDATE_GH_SLUG;
const UPDATE_GL_PROJECT = 'Seirai-Haraguchi%2Fcarminium';
const UPDATE_GL_API = 'https://gitlab.com/api/v4/projects/' + UPDATE_GL_PROJECT;
const UPDATE_GL_WEB = 'https://gitlab.com/Seirai-Haraguchi/carminium';

function _readVersionInfo() {
  try {
    const versionPath = path.join(app.getAppPath(), 'version.json');
    if (fs.existsSync(versionPath)) {
      const data = JSON.parse(fs.readFileSync(versionPath, 'utf-8'));
      return {
        version: data.version || '0.0.0',
        build: data.build || 0,
        codename: data.codename || '',
      };
    }
  } catch {  }
  return { version: '0.0.0', build: 0, codename: '' };
}

// 只取数字段：'v1.2.30.0' → [1,2,30,0]；预发布后缀（-beta.1）会被切成额外段，
// 但更新判定只关心主版本，够用。
function _versionParts(v) {
  return String(v == null ? '' : v)
    .replace(/^[vV]/, '')
    .split(/[^0-9]+/)
    .filter((s) => s !== '')
    .map((s) => parseInt(s, 10));
}

function _isNewerVersion(latest, current) {
  const a = _versionParts(latest);
  const b = _versionParts(current);
  if (a.length === 0) return false;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

// 从 assets 里挑当前平台最合适的一个（portable exe / AppImage / deb）
function _pickUpdateAsset(assets) {
  if (!Array.isArray(assets) || assets.length === 0) return '';
  const list = assets.filter((a) => a && a.browser_download_url);
  if (list.length === 0) return '';
  const pick = (re) => {
    const hit = list.find((a) => re.test(a.name || ''));
    return hit ? hit.browser_download_url : '';
  };
  if (process.platform === 'win32') {
    return pick(/portable.*\.exe$/i) || pick(/\.exe$/i);
  }
  if (process.platform === 'darwin') {
    return pick(/\.dmg$/i);
  }
  return pick(/\.AppImage$/i) || pick(/\.deb$/i);
}

// 带超时/取消的 JSON GET；非 2xx 统一抛错，由调用方吞掉。
async function _getJson(url, signal, extraHeaders) {
  const headers = Object.assign(
    { 'User-Agent': 'Carminium/' + (_readVersionInfo().version || '0.0.0') },
    extraHeaders || {}
  );
  const resp = await net.fetch(url, { headers, signal });
  if (resp.status === 404) {
    const e = new Error('not_found');
    e.notFound = true;
    throw e;
  }
  if (!resp.ok) throw new Error('http_' + resp.status);
  return resp.json();
}

async function _githubCandidate(signal) {
  const jsonHeaders = { Accept: 'application/vnd.github+json' };

  try {
    const rel = await _getJson(UPDATE_GH_API + '/releases/latest', signal, jsonHeaders);
    if (rel && rel.tag_name) {
      return {
        version: String(rel.tag_name).replace(/^[vV]/, ''),
        name: String(rel.name || rel.tag_name),
        notes: String(rel.body || ''),
        publishedAt: String(rel.published_at || ''),
        url: String(rel.html_url || (UPDATE_GH_WEB + '/releases')),
        downloadUrl: _pickUpdateAsset(rel.assets),
        source: 'github',
      };
    }
  } catch (e) {
    if (!e.notFound) throw e;
  }

  // 没有 release（或 404）→ 退到 tags
  const tags = await _getJson(UPDATE_GH_API + '/tags?per_page=10', signal, jsonHeaders);
  if (!Array.isArray(tags) || tags.length === 0) return null;
  const tag = String(tags[0].name || '');
  if (!tag) return null;
  return {
    version: tag.replace(/^[vV]/, ''),
    name: tag,
    notes: '',
    publishedAt: '',
    url: UPDATE_GH_WEB + '/releases/tag/' + encodeURIComponent(tag),
    downloadUrl: '',
    source: 'github',
  };
}

async function _gitlabCandidate(signal) {
  try {
    const rels = await _getJson(UPDATE_GL_API + '/releases?per_page=10', signal);
    if (Array.isArray(rels) && rels.length > 0) {
      const rel = rels[0];
      const tag = String(rel.tag_name || '');
      const links = (rel.assets && Array.isArray(rel.assets.links)) ? rel.assets.links : [];
      const dl = links.map((l) => l && (l.direct_asset_url || l.url)).filter(Boolean);
      const exe = dl.find((u) => /portable.*\.exe$/i.test(u)) || dl.find((u) => /\.(exe|AppImage|deb|dmg)$/i.test(u));
      return {
        version: tag.replace(/^[vV]/, ''),
        name: String(rel.name || tag),
        notes: String(rel.description || ''),
        publishedAt: String(rel.released_at || rel.created_at || ''),
        url: UPDATE_GL_WEB + '/-/releases/' + encodeURIComponent(tag),
        downloadUrl: exe || '',
        source: 'gitlab',
      };
    }
  } catch (e) {
    if (!e.notFound) throw e;
  }

  const tags = await _getJson(UPDATE_GL_API + '/repository/tags?per_page=10', signal);
  if (!Array.isArray(tags) || tags.length === 0) return null;
  const tag = String(tags[0].name || '');
  if (!tag) return null;
  const commit = tags[0].commit || {};
  return {
    version: tag.replace(/^[vV]/, ''),
    name: tag,
    notes: String(tags[0].message || commit.title || ''),
    publishedAt: String(commit.created_at || ''),
    url: UPDATE_GL_WEB + '/-/tags/' + encodeURIComponent(tag),
    downloadUrl: '',
    source: 'gitlab',
  };
}

// 并行问两边，谁先给出更高版本就用谁；全部失败才算失败。
// 单源超时 8s：GitHub 在部分网络下是黑洞，不能把整个检查拖到 12s。
// 失败一次就冷却 10 分钟，避免连点几次都被同一个不可达的源拖着。
const UPDATE_SOURCE_TIMEOUT_MS = 8000;
const UPDATE_SOURCE_COOLDOWN_MS = 10 * 60 * 1000;
const _updateCooldown = { github: 0, gitlab: 0 };

function _childSignal(parent, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    done() {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onAbort);
    },
  };
}

async function _collectUpdateCandidates(signal) {
  const now = Date.now();
  if (_updateCooldown.github > now && _updateCooldown.gitlab > now) {
    // 两边都在冷却，说明上次全挂了；这次照常重试
    _updateCooldown.github = 0;
    _updateCooldown.gitlab = 0;
  }

  const wrap = (name, fn) => {
    const link = _childSignal(signal, UPDATE_SOURCE_TIMEOUT_MS);
    return fn(link.signal).then(
      (v) => {
        link.done();
        _updateCooldown[name] = 0;
        return v;
      },
      (e) => {
        link.done();
        _updateCooldown[name] = Date.now() + UPDATE_SOURCE_COOLDOWN_MS;
        throw e;
      }
    );
  };

  const jobs = [];
  if (_updateCooldown.github <= now) jobs.push(wrap('github', _githubCandidate));
  if (_updateCooldown.gitlab <= now) jobs.push(wrap('gitlab', _gitlabCandidate));
  if (jobs.length === 0) return null;

  const settled = await Promise.allSettled(jobs);

  const found = [];
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value && r.value.version) found.push(r.value);
  }
  if (found.length === 0) return null;

  found.sort((a, b) => (_isNewerVersion(a.version, b.version) ? -1 : (_isNewerVersion(b.version, a.version) ? 1 : 0)));
  return found[0];
}

const FLOATING_EVENTS = new Set([
  'track_changed',
  'playback_state_changed',
  'position_changed',
  'duration_changed',
  'volume_changed',
  'shuffle_changed',
  'repeat_changed',
  'queue_changed',
  'liked_changed',
  'lyrics_changed',
  'settings_changed',
]);

class Bridge extends EventEmitter {
  constructor(library, player, settings, coverServer, bass = null) {
    super();
    this._lib = library;
    this._player = player;
    this._settings = settings;
    this._coverServer = coverServer;
    this._bass = bass;
    this._mainWindow = null;
    this._floatingWindow = null;
    this._floatingOpening = false;
    this._floatingClosedCallback = null;

    // 库工作线程：扫描 + 长列表计算都在这里跑，主进程只中转状态
    this._scanWorker = new LibraryWorkerHost(settings, (status) => {
      try { this._emit('library_scan_status', _dump(status)); } catch {  }
    });
    // Metadata extraction can read an entire file. Use a separate idle worker so
    // a local scan cannot delay covers/lyrics, and large reads stay off the UI thread.
    this._metadataWorker = new LibraryWorkerHost(settings);
    if (typeof library.setExtractExecutors === 'function') {
      library.setExtractExecutors({
        cover: (filePath) => this._metadataWorker.extractCover(filePath),
        lyrics: (trackId) => this._metadataWorker.extractEmbeddedLyrics(trackId),
      });
    }
    // Remote updates use a different worker and connection from local scans.
    this._updateWorker = new LibraryUpdateWorkerHost(settings, (status) => {
      try {
        if (status && status.stage === 'playlists_done') this._emitPlaylistsChanged();
        else this._emit('subsonic_sync_progress', _dump(status));
      } catch {  }
    });

    this._currentTransitionPlan = null;
    this._cacheMigrating = false;

    // 新版档案库（SQLite）+ 分析服务（worker_thread）
    this._profiles = null;
    this._analysis = null;
    try {
      if (ProfileStore && library && library._db) {
        this._profiles = new ProfileStore(library._db);
        console.log('[bridge] ProfileStore ready:', JSON.stringify(this._profiles.stats()));
      }
      if (AnalysisService && this._profiles) {
        const wasapiMod = require('./wasapi');
        const ffmpeg = (wasapiMod && typeof wasapiMod.findFFmpeg === 'function') ? wasapiMod.findFFmpeg() : null;
        this._analysis = new AnalysisService({
          store: this._profiles,
          ffmpegPath: ffmpeg,
          version: PROFILE_VERSION,
          log: (m) => console.log('[analysis] ' + m),
        });
        console.log('[analysis] service ready, ffmpeg=' + (ffmpeg ? 'yes' : 'NO'));
      }
    } catch (e) {
      console.warn('[bridge] AutoMix infra init failed:', e.message);
    }

    this._loudness = LoudnessAnalyzer ? new LoudnessAnalyzer() : null;
    if (this._loudness) {
      this._loudness.setResultHandler((key, entry, filePath) => {

        this._emit('loudness_ready', {
          key: key,
          filePath: filePath || '',
          integratedLufs: entry.i,
          peakDb: entry.peak,
        });
      });
      console.log('[bridge] LoudnessAnalyzer initialized');
    }

    this._quality = AudioQualityProbe ? new AudioQualityProbe() : null;
    if (this._quality) {
      this._quality.setResultHandler((key, entry, ctx) => {
        this._emit('quality_ready', {
          key: key,
          trackId: (ctx && ctx.trackId) || '',
          filePath: (ctx && ctx.filePath) || '',
          quality: entry.q,
          codec: entry.codec || '',
          sampleRate: entry.sr || 0,
          bitsPerSample: entry.bits || 0,
          bitrate: entry.br || 0,
        });
      });
      console.log('[bridge] AudioQualityProbe initialized');
    }

    try {
      const { getInstance: getMemoryManager } = require('./memory_manager');
      const memMgr = getMemoryManager();
      memMgr.onCleanup(() => {

      });

      memMgr.onEmergencyCleanup(() => {

        if (this._coverServer && typeof this._coverServer.clearResizeCache === 'function') {
          try { this._coverServer.clearResizeCache(); } catch (e) {  }
        }

        if (this._lib && this._lib._coverDataCache) {
          try {
            this._lib._coverDataCache.clear();
            this._lib._coverDataCacheBytes = 0;
          } catch (e) {  }
        }

        this._allTracksJson = null;
        this._allTracksJsonDirty = true;
        this._foldersJson = null;
        this._foldersJsonDirty = true;
        this._albumsJson = null;
        this._albumsJsonDirty = true;
        this._artistsJson = null;
        this._artistsJsonDirty = true;
      });
    } catch (e) {
      console.warn('[bridge] Memory manager integration failed:', e.message);
    }

    player.on('track_changed', (trackJson) => {
      this._onTrackChanged(trackJson);
    });
    player.on('state_changed', (state) => this._emit('playback_state_changed', state));
    player.on('position_changed', (pos) => this._emit('position_changed', pos));
    player.on('duration_changed', (dur) => this._emit('duration_changed', dur));
    player.on('volume_changed', (vol) => this._emit('volume_changed', vol));
    player.on('shuffle_changed', (enabled) => this._emit('shuffle_changed', enabled));
    player.on('repeat_changed', (mode) => this._emit('repeat_changed', mode));
    player.on('queue_changed', (queueJson) => this._emit('queue_changed', queueJson));
    player.on('liked_changed', (liked) => this._emit('liked_changed', liked));
    player.on('lyrics_changed', (trackId) => this._emit('lyrics_changed', trackId));
player.on('playback_error', (errJson) => this._emit('playback_error', errJson));

    player.on('settings_changed', (settingsJson) => {
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
    });

    const renderer = player._renderer;
    if (renderer) {
      renderer.sendPcmToRenderer = (channel, float32Array) => {
        this._sendAudioPcm(channel, float32Array);
      };
      renderer.sendFfmpegState = (channel, finished) => {
        this._sendFfmpegState(channel, finished);
      };
    }

    player.on('audio_control', (json) => {

      const js = 'if (window.__handleAudioControl) { window.__handleAudioControl(' + json + '); }';
      if (this._mainWindow && !this._mainWindow.isDestroyed()) {
        this._mainWindow.webContents.executeJavaScript(js).catch(() => {});
      }
    });

    player.on('audio_control_await', (json, done) => {
      const js = '(window.__handleAudioControl ? window.__handleAudioControl(' + json + ') : null)';
      const win = this._mainWindow;
      if (!win || win.isDestroyed()) { done(undefined); return; }
      win.webContents.executeJavaScript(js, true)
        .then((v) => done(v))
        .catch((e) => {
          console.warn('[bridge] audio_control_await failed:', (e && e.message) || e);
          done(undefined);
        });
    });
  }

  // 主进程 event loop 卡顿兜底：有些重活（同步数据库聚合、文件遍历、缩略图批处理）
  // 不是渲染侧发起的 invoke，也不会发进度事件；只有主进程自己能观察到心跳被拖长。
  // 模态对话框会故意把 event loop 停住等用户操作，由 suspend/resume 主动排除。
  _startBusyMonitor() {
    if (this._busyMonitorTimer) return;
    this._busyLagLast = Date.now();
    this._busyLagOn = false;
    this._busyLagSince = 0;
    this._busySuspended = false;
    this._busyMonitorTimer = setInterval(() => {
      const now = Date.now();
      if (this._busySuspended) { this._busyLagLast = now; return; }
      const lag = now - this._busyLagLast;
      this._busyLagLast = now;
      if (lag >= 350) {
        if (!this._busyLagOn) {
          this._busyLagOn = true;
          this._busyLagSince = now;
          this._emit('app_busy', _dump({ source: 'main-loop', busy: true, lag }));
        }
        return;
      }
      if (!this._busyLagOn || now - this._busyLagSince < 600) return;
      this._busyLagOn = false;
      this._emit('app_busy', _dump({ source: 'main-loop', busy: false, lag }));
    }, 150);
    if (this._busyMonitorTimer.unref) this._busyMonitorTimer.unref();
  }

  suspendBusyMonitor() {
    this._busySuspended = true;
  }

  resumeBusyMonitor() {
    this._busySuspended = false;
    this._busyLagLast = Date.now();
  }

  setMainWindow(win) {
    this._mainWindow = win;
    this._startBusyMonitor();
  }

  // 亚克力窗口背景：材质由 DWM 画，主进程只负责「材质 + 窗口底色」这一对状态。
  // 返回实际是否生效（不支持的系统恒为 false），渲染侧据此决定是否挂 acrylic-window。
  _applyWindowAcrylic(on) {
    const win = this._mainWindow;
    if (!win || win.isDestroyed()) return false;
    const fallback = nativeTheme.shouldUseDarkColors ? '#111318' : '#FDFBFF';
    return WindowMaterial.apply(win, !!on, fallback);
  }

  /**
   * 把用户选的图片收敛成一张稳定的覆盖头像：优先 sharp 统一转 jpeg（顺带纠正 EXIF 方向、
   * 限到 1200px），sharp 不可用时按魔数猜扩展名原样写盘。文件落在 userData/artist-overrides，
   * 不在缓存目录里，避免「清缓存」把用户自己的图删掉。
   */
  async _storeArtistImage(name, srcPath) {
    let buffer = null;
    try {
      buffer = fs.readFileSync(srcPath);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
    return this._storeArtistImageBuffer(name, buffer, path.extname(srcPath));
  }

  async _storeArtistImageBuffer(name, buffer, extHint) {
    if (!buffer || !buffer.length) return { ok: false, error: 'empty image' };
    const dir = path.join(this._settings.dataDir, 'artist-overrides');
    fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash('sha1').update(String(name || '').toLowerCase()).digest('hex').slice(0, 16);
    const prev = this._lib.getArtistOverride(name);
    const prevPath = prev && prev.image_path;

    let dest = null;
    try {
      const sharp = require('sharp');
      const target = path.join(dir, key + '.jpg');
      const tmp = target + '.tmp';
      await sharp(buffer, { failOn: 'none' })
        .rotate()
        .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 90, mozjpeg: true })
        .toFile(tmp);
      fs.renameSync(tmp, target);
      dest = target;
    } catch (e) {
      try {
        // 猜错扩展名会让 Content-Type 对不上，按魔数来
        let ext = (extHint || '').toLowerCase();
        if (!/^\.(jpg|jpeg|png|webp|gif|avif|bmp)$/.test(ext)) ext = '';
        if (!ext) {
          if (buffer[0] === 0x89 && buffer[1] === 0x50) ext = '.png';
          else if (buffer[0] === 0xff && buffer[1] === 0xd8) ext = '.jpg';
          else if (buffer.slice(0, 4).toString('ascii') === 'RIFF') ext = '.webp';
          else if (buffer.slice(0, 3).toString('ascii') === 'GIF') ext = '.gif';
          else ext = '.jpg';
        }
        dest = path.join(dir, key + '.src' + ext);
        fs.writeFileSync(dest, buffer);
      } catch (e2) {
        return { ok: false, error: String((e2 && e2.message) || e2) };
      }
    }

    this._lib.setArtistOverride(name, { image_path: dest });
    if (prevPath && prevPath !== dest) { try { fs.unlinkSync(prevPath); } catch {  } }
    if (this._coverServer) this._coverServer.invalidateArtist(name);
    return { ok: true, image_path: dest, version: Date.now() };
  }

  _LIBRARY_UPDATED_DEBOUNCE_MS = 500;
  _allTracksJson = null;
  _allTracksJsonDirty = true;
  _foldersJson = null;
  _foldersJsonDirty = true;
  _albumsJson = null;
  _albumsJsonDirty = true;
  _artistsJson = null;
  _artistsJsonDirty = true;
  _libraryUpdatedTimer = null;
  _libraryUpdatedPending = false;
  _tracksDumpInflight = null;
  _albumsDumpInflight = null;
  _artistsDumpInflight = null;

  // 库导出（tracks/albums/artists）在工作线程里计算，避免长列表排序/装饰阻塞主进程。
  // 工作线程失败时回退到主线程同步计算，保证功能可用。
  async _dumpWithFallback(dumpFn, fallbackFn, onSuccess) {
    try {
      const json = await dumpFn();
      onSuccess(json);
      return json;
    } catch (e) {
      console.warn('[bridge] 工作线程导出失败，回退主线程计算:', (e && e.message) || e);
      return _dump(fallbackFn());
    }
  }

  async _queryLibrary(what, fallbackFn, args = []) {
    if (this._metadataWorker) {
      try {
        return await this._metadataWorker.query(what, args);
      } catch (e) {
        console.warn('[bridge] library query worker fallback:', what, (e && e.message) || e);
      }
    }
    return _dump(fallbackFn());
  }

  async _getTracksJsonAsync() {
    if (!this._allTracksJsonDirty && this._allTracksJson) return this._allTracksJson;
    if (this._tracksDumpInflight) return this._tracksDumpInflight;
    this._tracksDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpTracks(),
      () => this._lib.getAllTracks(),
      (json) => { this._allTracksJson = json; this._allTracksJsonDirty = false; }
    ).finally(() => { this._tracksDumpInflight = null; });
    return this._tracksDumpInflight;
  }

  async _getAlbumsJsonAsync() {
    if (!this._albumsJsonDirty && this._albumsJson) return this._albumsJson;
    if (this._albumsDumpInflight) return this._albumsDumpInflight;
    this._albumsDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpAlbums(),
      () => this._lib.getAlbums(),
      (json) => { this._albumsJson = json; this._albumsJsonDirty = false; }
    ).finally(() => { this._albumsDumpInflight = null; });
    return this._albumsDumpInflight;
  }

  async _getArtistsJsonAsync() {
    if (!this._artistsJsonDirty && this._artistsJson) return this._artistsJson;
    if (this._artistsDumpInflight) return this._artistsDumpInflight;
    this._artistsDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpArtists(),
      () => this._lib.getArtists(),
      (json) => { this._artistsJson = json; this._artistsJsonDirty = false; }
    ).finally(() => { this._artistsDumpInflight = null; });
    return this._artistsDumpInflight;
  }

  _getFoldersJsonCached() {
    if (this._foldersJsonDirty) {
      this._foldersJson = _dump(this._lib.getFolders());
      this._foldersJsonDirty = false;
    }
    return this._foldersJson;
  }

  _emitLibraryUpdated() {
    this._allTracksJsonDirty = true;
    this._foldersJsonDirty = true;
    this._albumsJsonDirty = true;
    this._artistsJsonDirty = true;
    this._libraryUpdatedPending = true;
    if (this._libraryUpdatedTimer) return;
    this._libraryUpdatedTimer = setTimeout(() => {
      this._libraryUpdatedTimer = null;
      if (!this._libraryUpdatedPending) return;
      this._libraryUpdatedPending = false;

      // 只发轻量状态通知，不再在主线程上现算整库 JSON；
      // 前端收到后按需调用 get_library / get_albums / get_artists 拉取
      this._emit('library_updated', _dump({ changed: true }));
      const foldersJson = this._getFoldersJsonCached();
      this._emit('folders_updated', foldersJson);
    }, this._LIBRARY_UPDATED_DEBOUNCE_MS);
    if (this._libraryUpdatedTimer.unref) this._libraryUpdatedTimer.unref();
  }

  _sendAudioPcm(channel, float32Array) {

    const ipcChannel = channel === 'main' ? 'audio_pcm_main' : 'audio_pcm_next';

    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send(ipcChannel, float32Array);
    }
  }

  _sendFfmpegState(channel, finished) {

    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send('audio_ffmpeg_state', channel, finished);
    }
  }

  _emit(event, payload) {

    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send('bridge:event', { event, payload });
    }

    if (this._floatingWindow && !this._floatingWindow.isDestroyed() && FLOATING_EVENTS.has(event)) {
      this._floatingWindow.webContents.send('bridge:event', { event, payload });
    }

    this.emit(event, payload);
  }

  emitFloatingWindowClosed() {
    this._emit('floating_window_closed');
  }

  setFloatingClosedCallback(cb) {
    this._floatingClosedCallback = cb;
  }

  /**
   * 主进程侧改了设置（桌面歌词的锁定/字号/关闭）后广播全量 settings，
   * 让主窗设置页与正在播放页的开关不必等下次打开才对齐。
   * 只广播不落盘：调用方负责先 settings.set()。
   */
  broadcastSettings() {
    const settingsJson = _dump(this._settings.all());
    this.emit('settings_changed', settingsJson);
    this._emit('settings_changed', settingsJson);
  }

  _hydrateTrackLyrics(tracks) {
    if (!Array.isArray(tracks)) return;
    let need = null;
    for (const t of tracks) {
      if (t && t.id && t.lyrics === undefined) {
        (need || (need = [])).push(t.id);
      }
    }
    if (!need) return;
    let map;
    try {
      map = this._lib.getLyricsByIds(need);
    } catch {
      return;
    }
    for (const t of tracks) {
      if (t && t.id && t.lyrics === undefined) {
        const v = map.get(t.id);

        t.lyrics = v;
      }
    }
  }

  _onTrackChanged(trackJson) {
    try {
      const track = JSON.parse(trackJson);
      const tid = track && track.id ? track.id : null;
      if (track && track.external) {

        this._lib.addExternalPlayHistory(track);
        this._emitHistoryChanged();
      } else if (tid) {
        this._lib.addPlayHistory(tid);
        this._emitHistoryChanged();
      }
    } catch {

    }
    this._emit('track_changed', trackJson);
  }

  _emitPlaylistsChanged() {
    const payload = _dump(this._lib.getPlaylists());
    this.emit('playlists_changed', payload);
    this._emit('playlists_changed', payload);
  }

  _emitHistoryChanged() {
    const payload = _dump(this._lib.getPlayHistory());
    this.emit('history_changed', payload);
    this._emit('history_changed', payload);
  }

  _emitLikedTracksChanged() {
    const payload = _dump(this._lib.getLikedTracks());
    this.emit('liked_tracks_changed', payload);
    this._emit('liked_tracks_changed', payload);
  }

  _emitLikedArtistsChanged() {
    const payload = _dump(this._lib.getLikedArtists());
    this.emit('liked_artists_changed', payload);
    this._emit('liked_artists_changed', payload);
  }

  _refreshPlayerArtistMetadata() {
    if (!this._player || typeof this._player.refreshTrackMetadata !== 'function') return;
    this._player.refreshTrackMetadata((track) => {
      const fresh = this._lib.getTrack(track.id);
      if (!fresh) return null;
      this._lib._decorateTrack(fresh);
      return fresh;
    });
  }

  _emitLikedAlbumsChanged() {
    const payload = _dump(this._lib.getLikedAlbums());
    this.emit('liked_albums_changed', payload);
    this._emit('liked_albums_changed', payload);
  }

  _emitSubsonicServersChanged() {
    const payload = _dump(this._lib.getSubsonicServers());
    this.emit('subsonic_servers_changed', payload);
    this._emit('subsonic_servers_changed', payload);
  }

  _emitRemoteServersChanged() {
    const payload = _dump(this._lib.getAllRemoteServers());
    this.emit('remote_servers_changed', payload);
    this._emit('remote_servers_changed', payload);

    this._emitSubsonicServersChanged();
  }

  registerIpcHandlers() {

    ipcMain.on('audio_output', (_e, arrayBuffer) => {
      const renderer = this._player._renderer;
      if (renderer && renderer.isInitialized) {
        const result = renderer.pushProcessedPcm(new Float32Array(arrayBuffer));
        if (result !== 0 && result !== -2) {
          console.error('[bridge] audio_output push failed:', result);
        }

        const latencyMs = renderer.getBufferLatencyMs();

        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_latency', latencyMs);
        }
      }
    });

    ipcMain.on('audio_ended', () => {
      this._player._handleAudioEnded();
    });
    ipcMain.on('audio_position_tick', (_e, ms) => {
      this._player._handleAudioPositionTick(ms);
    });
    ipcMain.on('audio_crossfade_complete', (_e, positionMs) => {
      this._player._handleAudioCrossfadeComplete(positionMs);
    });
    ipcMain.on('audio_crossfade_start', () => {
      this._player._handleAudioCrossfadeStart();
    });
    ipcMain.on('audio_gapless_switch', () => {
      this._player._handleGaplessSwitch();
    });

    // 虚拟低音参数由渲染进程算好后送过来，原生 DSP 在设备回调里应用。
    ipcMain.handle('set_vbe_params', (_e, params) => {
      if (this._player) this._player.setVbeParams(params);
      return true;
    });
    ipcMain.handle('set_vbe_enabled', (_e, on) => {
      if (this._player) this._player.setVbeEnabled(!!on);
      return true;
    });
    ipcMain.handle('reset_vbe', () => {
      if (this._player) this._player.resetVbe();
      return true;
    });

    ipcMain.handle('ffmpeg_flow_control', (_e, opts) => {
      const renderer = this._player._renderer;
      if (!renderer || !opts) return false;
      if (opts.pause) {
        renderer.pauseStdout(opts.channel || 'main');
      } else {
        renderer.resumeStdout(opts.channel || 'main');
      }
      return true;
    });

    ipcMain.on('decode_audio_file', async (_e, filePath) => {
      if (!filePath) return;

      const sendOk = (ab) => {
        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_file_decoded', filePath, ab);
        }
      };
      const sendErr = (msg) => {
        console.error('[bridge] decode_audio_file error:', filePath, msg);
        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_file_decode_error', filePath, msg);
        }
      };

      try {
        if (filePath.startsWith('http://') || filePath.startsWith('https://')) {

          const resp = await net.fetch(filePath);
          if (!resp.ok) {
            sendErr(`HTTP ${resp.status}: ${resp.statusText}`);
            return;
          }
          const buf = await resp.arrayBuffer();
          sendOk(buf);
        } else {

          fs.readFile(filePath, (err, data) => {
            if (err) {
              sendErr(err.message);
              return;
            }
            // Buffer 独占整个 ArrayBuffer 时直接复用，避免再复制一份整文件数据
            const ab = (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength)
              ? data.buffer
              : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            sendOk(ab);
          });
        }
      } catch (e) {
        sendErr(e.message);
      }
    });

    ipcMain.handle('get_library', () => this._getTracksJsonAsync());
    ipcMain.handle('get_albums', () => this._getAlbumsJsonAsync());
    ipcMain.handle('get_artists', () => this._getArtistsJsonAsync());
    ipcMain.handle('get_folders', () => this._getFoldersJsonCached());
    ipcMain.handle('get_album_tracks', (_e, albumJson) => {
      const data = JSON.parse(albumJson);
      const album = data.album || '';
      const albumArtist = data.album_artist || null;
      return this._queryLibrary(
        'album_tracks',
        () => this._lib.getAlbumTracks(album, albumArtist),
        [album, albumArtist]
      );
    });
    ipcMain.handle('get_artist_tracks', (_e, artist) => {
      return this._queryLibrary('artist_tracks', () => this._lib.getArtistTracks(artist), [artist]);
    });
    ipcMain.handle('search_tracks', (_e, query) => _dump(this._lib.searchTracks(query)));

    ipcMain.handle('open_folder_dialog', () => {
      this.suspendBusyMonitor();
      try {
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择音乐文件夹',
          properties: ['openDirectory'],
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('pick_cache_folder', () => {
      this.suspendBusyMonitor();
      try {
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择缓存文件夹',
          buttonLabel: '选择',
          properties: ['openDirectory', 'createDirectory'],
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('set_cache_dir', async (_e, newPath) => {
      return this._setCacheDir(newPath);
    });

    ipcMain.handle('stream_cache_stats', async () => {
      const cache = this._coverServer && this._coverServer.streamCache;
      if (!cache) return _dump({ error: 'unavailable' });
      try {
        return _dump(await cache.stats());
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('clear_stream_cache', async () => {
      const cache = this._coverServer && this._coverServer.streamCache;
      if (!cache) return _dump({ error: 'unavailable' });
      try {
        return _dump(await cache.clear());
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('add_folder', (_e, folderPath) => {
      if (!folderPath) return _dump({ error: 'no path' });
      const folder = this._lib.addFolder(folderPath);
      const resolvedPath = folder.path || folderPath;
      const folders = this._settings.get('music_folders', []);
      if (!folders.includes(resolvedPath)) {
        folders.push(resolvedPath);
        this._settings.set('music_folders', folders);
      }
      this._scanFolderAsync(resolvedPath);

      if (this._libraryWatcher) this._libraryWatcher.syncFolders();
      return _dump(folder);
    });

    ipcMain.handle('remove_folder', (_e, folderPath) => {
      this._lib.removeFolder(folderPath);
      const folders = this._settings.get('music_folders', []);
      const idx = folders.indexOf(folderPath);
      if (idx >= 0) {
        folders.splice(idx, 1);
        this._settings.set('music_folders', folders);
      }

      if (this._libraryWatcher) this._libraryWatcher.syncFolders();
      this._player.reloadLikedTracks();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('rescan_folder', (_e, folderPath) => {
      const folderInfo = this._lib.rescanFolder(folderPath);
      const resolvedPath = folderInfo.path || folderPath;

      this._scanFolderAsync(resolvedPath, true);
      return _dump(folderInfo);
    });

    ipcMain.handle('play_track', (_e, trackId) => {
      const track = this._lib.getTrack(trackId);
      if (track) this._player.playTracks([track]);
    });

    ipcMain.handle('play_from_list', (_e, tracksJson, index) => {
      const tracks = JSON.parse(tracksJson);

      this._hydrateTrackLyrics(tracks);
      this._player.playTracks(tracks, index);
    });

    // 指定进度起播：年度故事用它在每幕跳到配乐的过渡点，同时保持
    // 队列、进度、媒体会话与底栏都是真实播放状态。
    ipcMain.handle('play_tracks_at', (_e, tracksJson, index, positionMs, paused) => {
      const tracks = JSON.parse(tracksJson);
      if (!Array.isArray(tracks) || !tracks.length) return;

      this._hydrateTrackLyrics(tracks);
      this._player.playTracksAt(tracks, parseInt(index, 10) || 0,
        parseInt(positionMs, 10) || 0, !!paused);
    });

    // 年度短片需要绕开播放队列，单独读取一首库内曲目做背景音乐。
    // 远端曲目（subsonic/webdav）由播放器解析成可读的本地代理地址。
    ipcMain.handle('resolve_playable_path', (_e, track) => {
      if (!track) return '';
      try {
        return this._player
          ? (this._player._resolvePlayablePath(track) || track.path || '')
          : (track.path || '');
      } catch {
        return track.path || '';
      }
    });

    ipcMain.handle('play_dropped_files', async (_e, paths) => {
      let list = paths;
      if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { list = []; }
      }
      if (!Array.isArray(list) || list.length === 0) return _dump({ count: 0, external: 0 });
      let tracks = [];
      try {
        tracks = await this._lib.resolveDroppedFiles(list);
      } catch (e) {
        console.warn('[bridge] play_dropped_files resolve failed:', (e && e.message) || e);
        return _dump({ count: 0, external: 0, error: 'resolve_failed' });
      }
      if (tracks.length === 0) return _dump({ count: 0, external: 0 });
      this._player.playTracks(tracks, 0);
      return _dump({
        count: tracks.length,
        external: tracks.filter((t) => t.external).length,
      });
    });

    ipcMain.handle('play', () => this._player.play());
    ipcMain.handle('pause', () => this._player.pause());
    ipcMain.handle('next_track', () => this._player.nextTrack());
    ipcMain.handle('prev_track', () => this._player.prevTrack());
    ipcMain.handle('seek', (_e, positionMs) => this._player.seek(positionMs));

    ipcMain.handle('set_volume', (_e, level) => {
      this._player.setVolume(level);
      this._settings.set('volume', level);
    });

    ipcMain.handle('set_shuffle', (_e, enabled) => {
      this._player.setShuffle(enabled);
      this._settings.set('shuffle', enabled);
    });

    ipcMain.handle('set_repeat', (_e, mode) => {
      this._player.setRepeat(mode);
      this._settings.set('repeat', mode);
    });

    // 人声控制：落盘 + 转发给播放器，再广播 settings_changed 让渲染侧对齐
    ipcMain.handle('set_vocal_control', (_e, enabled) => {
      const on = !!enabled;
      this._settings.set('vocal_control', on);
      this._player.setVocalControl(on);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return on;
    });

    ipcMain.handle('set_vocal_volume', (_e, level) => {
      let v = parseInt(level, 10);
      if (!isFinite(v)) v = 100;
      v = Math.max(0, Math.min(100, v));
      this._settings.set('vocal_volume', v);
      this._player.setVocalVolume(v);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return v;
    });

    ipcMain.handle('get_audio_devices', () => this._player.getAudioDevices());
    ipcMain.handle('set_output_device', (_e, deviceId) => {
      this._player.setOutputDevice(deviceId);
      this._settings.set('audio_output_device', deviceId);
    });

    ipcMain.handle('set_tempo', (_e, tempo) => {
      this._player.setTempo(parseFloat(tempo));
    });
    ipcMain.handle('set_pitch', (_e, pitch) => {
      this._player.setPitch(parseFloat(pitch));
    });
    ipcMain.handle('set_rate', (_e, rate) => {
      this._player.setRate(parseFloat(rate));
    });
    ipcMain.handle('get_tempo', () => this._player.tempo);
    ipcMain.handle('get_pitch', () => this._player.pitch);
    ipcMain.handle('get_rate', () => this._player.rate);

    ipcMain.handle('set_automix', (_e, enabled) => {
      this._player.setAutomixEnabled(!!enabled);
    });
    ipcMain.handle('get_automix', () => this._player.automixEnabled);
    ipcMain.handle('set_radical_transitions', (_e, enabled) => {
      this._player.setRadicalTransitionsEnabled(!!enabled);
    });
    ipcMain.handle('get_radical_transitions', () => this._player.radicalTransitionsEnabled);

    ipcMain.handle('set_crossfade_duration', (_e, ms) => {
      this._player.setCrossfadeDuration(parseInt(ms, 10));
    });
    ipcMain.handle('get_crossfade_duration', () => this._player.crossfadeDurationMs);

    ipcMain.handle('get_system_accent_color', async () => _getSystemAccentColor());

    /* ---------- AutoMix：TrackProfile 档案库 ---------- */
    ipcMain.handle('get_track_profile', (_e, trackId, version, hash) => {
      if (!this._profiles || !trackId) return null;
      try {
        return this._profiles.get(trackId, version, hash);
      } catch (e) {
        console.warn('[bridge] get_track_profile error:', e.message);
        return null;
      }
    });

    ipcMain.handle('save_track_profile', (_e, trackId, version, hash, costMs, profile) => {
      if (!this._profiles || !trackId || !profile) return false;
      try {
        return this._profiles.set(trackId, version, hash, costMs, profile);
      } catch (e) {
        console.warn('[bridge] save_track_profile error:', e.message);
        return false;
      }
    });

    ipcMain.handle('delete_track_profile', (_e, trackId) => {
      if (!this._profiles || !trackId) return false;
      try { this._profiles.delete(trackId); return true; } catch { return false; }
    });

    ipcMain.handle('profile_stats', () => {
      if (!this._profiles) return { entries: 0, bytes: 0, available: false };
      const s = this._profiles.stats();
      return { entries: s.entries, bytes: s.bytes, available: true };
    });

    ipcMain.handle('prune_track_profiles', (_e, version) => {
      if (!this._profiles) return 0;
      try { return this._profiles.pruneOtherVersions(version); } catch { return 0; }
    });

    ipcMain.handle('analyze_track_profile', async (_e, trackId, filePath, meta) => {
      if (!this._analysis) return null;
      try {
        return await this._analysis.analyze(trackId, filePath, meta || {});
      } catch (e) {
        console.warn('[bridge] analyze_track_profile failed:', e.message);
        return null;
      }
    });

    ipcMain.handle('analysis_stats', () => {
      if (!this._analysis) return { available: false };
      return Object.assign({ available: true, version: PROFILE_VERSION }, this._analysis.stats());
    });

    ipcMain.handle('get_track_loudness', async (_e, trackId, filePath) => {
      if (!this._loudness) return null;
      try {
        const key = LoudnessAnalyzer.keyFor(trackId, filePath);
        const cached = this._loudness.get(key);
        if (cached) {

          return cached.unsupported
            ? { key: key, unsupported: true }
            : { key: key, integratedLufs: cached.i, peakDb: cached.peak };
        }

        this._loudness.request(key, filePath).catch(() => {});
        const settled = this._loudness.get(key);
        if (settled) {
          return settled.unsupported
            ? { key: key, unsupported: true }
            : { key: key, integratedLufs: settled.i, peakDb: settled.peak };
        }
        return { key: key, pending: true };
      } catch (e) {
        console.warn('[bridge] get_track_loudness error:', e.message);
        return null;
      }
    });

    ipcMain.handle('analyze_track_loudness', async (_e, trackId, filePath) => {
      if (!this._loudness) return null;
      try {
        const key = LoudnessAnalyzer.keyFor(trackId, filePath);
        const entry = await this._loudness.request(key, filePath);
        if (!entry || entry.unsupported) return null;
        return { integratedLufs: entry.i, peakDb: entry.peak, key: key };
      } catch (e) {
        console.warn('[bridge] analyze_track_loudness error:', e.message);
        return null;
      }
    });

    ipcMain.handle('get_track_quality', async (_e, trackId, filePath, suffix) => {
      try {
        const id = trackId || '';
        const p = filePath || '';

        // 流媒体（Subsonic / WebDAV / HTTP）不探测，用服务器给的 suffix 兜底
        const isStream = !p
          || /^(subsonic|webdav|smb):\/\//i.test(p)
          || /^https?:\/\//i.test(p);
        if (isStream) {
          const q = _qualityClassifyFromSuffix ? _qualityClassifyFromSuffix(suffix) : null;
          return q ? { key: '', quality: q, stream: true } : { key: '', unsupported: true };
        }

        const key = AudioQualityProbe
          ? AudioQualityProbe.keyFor(id, p)
          : (id || p);
        if (!this._quality) {
          const q = _qualityClassifyFromPath ? _qualityClassifyFromPath(p) : null;
          return q ? { key: key, quality: q } : { key: key, unsupported: true };
        }

        const cached = this._quality.get(key);
        if (cached) {
          return cached.unsupported
            ? { key: key, unsupported: true }
            : {
              key: key,
              quality: cached.q,
              codec: cached.codec || '',
              sampleRate: cached.sr || 0,
              bitsPerSample: cached.bits || 0,
              bitrate: cached.br || 0,
            };
        }

        this._quality.request(key, p, { trackId: id, filePath: p }).catch(() => {});
        return { key: key, pending: true };
      } catch (e) {
        console.warn('[bridge] get_track_quality error:', e.message);
        return null;
      }
    });

    ipcMain.handle('set_transition_plan', (_e, plan) => {
      this._currentTransitionPlan = plan || null;
      if (plan) {
        console.log('[bridge] Transition plan received: start=' + plan.transitionStartMs +
          'ms, duration=' + plan.crossfadeDurationMs + 'ms, confidence=' + plan.confidence);
        // 流媒体 next 的预滚起点只能在计划确定后重设；本地 buffer 不需要。
        if (this._player && typeof this._player.applyTransitionPlan === 'function') {
          this._player.applyTransitionPlan(plan).catch((e) => {
            console.warn('[bridge] applyTransitionPlan failed:', e.message);
          });
        }
      }
      return true;
    });

    ipcMain.handle('get_cover_base_url', () => this._coverServer.baseUrl);
    ipcMain.handle('get_media_base_url', () => this._coverServer.mediaBaseUrl);

    ipcMain.handle('prefetch_artist_images', (_e, namesJson) => {
      try {
        const names = JSON.parse(namesJson || '[]');
        if (this._coverServer && typeof this._coverServer.prefetchArtistImages === 'function') {
          return this._coverServer.prefetchArtistImages(names);
        }
        return { queued: 0, error: 'cover server unavailable' };
      } catch (e) {
        return { queued: 0, error: e && e.message };
      }
    });

    ipcMain.handle('prefetch_artist_aliases', (_e, namesJson) => {
      try {
        const names = JSON.parse(namesJson || '[]');
        if (this._coverServer && typeof this._coverServer.prefetchArtistAliases === 'function') {
          return this._coverServer.prefetchArtistAliases(names);
        }
        return { queued: 0, error: 'cover server unavailable' };
      } catch (e) {
        return { queued: 0, error: e && e.message };
      }
    });

    // ── 歌手链接（只做显示映射，不回写曲目标签） ─────────────────────
    ipcMain.handle('get_artist_links', () => _dump(this._lib.getArtistLinks()));
    ipcMain.handle('get_artist_link_candidates', async (_e, name) => {
      try {
        const data = this._lib.getArtistLinkCandidates(name);
        if (this._coverServer && typeof this._coverServer.getArtistAliases === 'function') {
          let aliases = [];
          try { aliases = await this._coverServer.getArtistAliases(data.current.name); } catch {  }
          this._lib.applyArtistAliasHints(data, aliases);
        }
        return _dump(data);
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });
    ipcMain.handle('save_artist_link', (_e, payloadJson) => {
      try {
        const payload = JSON.parse(payloadJson || '{}');
        const link = this._lib.saveArtistLink(payload);
        // 链接只改变显示名，不影响抓到/缓存的艺人图片与别名，别顺手清缓存。
        this._refreshPlayerArtistMetadata();
        this._emitLibraryUpdated();
        this._emitLikedArtistsChanged();
        return _dump({ ok: true, link });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });
    ipcMain.handle('delete_artist_link', (_e, idOrName) => {
      try {
        const ok = this._lib.deleteArtistLink(idOrName);
        if (ok) {
          this._refreshPlayerArtistMetadata();
          this._emitLibraryUpdated();
          this._emitLikedArtistsChanged();
        }
        return _dump({ ok });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    // ── 艺人信息人工修正（别名 / 介绍 / 头像） ───────────────────────
    ipcMain.handle('get_artist_override', (_e, name) => {
      const ov = this._lib.getArtistOverride(name);
      return _dump(ov || { name: String(name || ''), aliases: null, bio: null, image_path: '', updated_at: 0 });
    });

    ipcMain.handle('save_artist_override', (_e, name, patchJson) => {
      try {
        const patch = JSON.parse(patchJson || '{}');
        const clean = {};
        if ('aliases' in patch) {
          clean.aliases = Array.isArray(patch.aliases)
            ? patch.aliases.map((s) => String(s).trim()).filter(Boolean).slice(0, 30)
            : null;
        }
        if ('bio' in patch) {
          clean.bio = (typeof patch.bio === 'string') ? patch.bio.trim().slice(0, 20000) : null;
        }
        const ov = this._lib.setArtistOverride(name, clean);
        if (this._coverServer) this._coverServer.invalidateArtist(name);
        return _dump({ ok: true, override: ov, version: Date.now() });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('pick_artist_image', async (_e, name) => {
      this.suspendBusyMonitor();
      let picked;
      try {
        picked = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择艺人图片',
          buttonLabel: '使用',
          properties: ['openFile'],
          filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'avif', 'gif'] }],
        });
      } finally {
        this.resumeBusyMonitor();
      }
      if (!picked || picked.length === 0) return _dump({ ok: false, canceled: true });
      try {
        return _dump(await this._storeArtistImage(name, picked[0]));
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('apply_artist_image_candidate', async (_e, name, id) => {
      try {
        const srv = this._coverServer;
        const cand = (srv && typeof srv.getCandidateImage === 'function') ? srv.getCandidateImage(id) : null;
        if (!cand) return _dump({ ok: false, error: 'candidate_expired' });
        return _dump(await this._storeArtistImageBuffer(name, cand.buffer, ''));
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('clear_artist_image', (_e, name) => {
      try {
        const ov = this._lib.getArtistOverride(name);
        const prevImage = ov && ov.image_path;
        this._lib.clearArtistOverrideField(name, 'image_path');
        if (prevImage) { try { fs.unlinkSync(prevImage); } catch {  } }
        if (this._coverServer) this._coverServer.invalidateArtist(name);
        return _dump({ ok: true, version: Date.now() });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('find_video_for_track', (_e, trackId) => {
      const track = this._lib.getTrack(trackId);
      if (!track || track.source === 'subsonic') return null;
      const trackPath = track.path;
      if (!trackPath) return null;

      const dir = path.dirname(trackPath);
      const baseName = path.basename(trackPath, path.extname(trackPath));

      const VIDEO_EXTS = ['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.flv', '.wmv', '.mpg', '.mpeg', '.ts'];

      for (const vext of VIDEO_EXTS) {
        const videoPath = path.join(dir, baseName + vext);
        if (fs.existsSync(videoPath)) {

          const b64 = Buffer.from(videoPath, 'utf-8').toString('base64')
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          const url = this._coverServer.baseUrl + '/video/' + b64;
          return { path: videoPath, url: url };
        }
      }
      return null;
    });

    ipcMain.handle('search_netease_lyrics', async (_e, query) => {
      const { search } = require('./lyrics');
      return search(query);
    });
    ipcMain.handle('fetch_netease_lyrics', async (_e, songId) => {
      const { fetchLyrics } = require('./lyrics');
      return fetchLyrics(songId);
    });

    ipcMain.handle('search_lyrics', async (_e, query, source) => {
      const { searchLyrics } = require('./lyrics');
      return searchLyrics(query, source);
    });
    ipcMain.handle('fetch_lyrics', async (_e, songId, source) => {
      const { fetchLyricsById } = require('./lyrics');
      return fetchLyricsById(songId, source);
    });

    ipcMain.handle('add_next', (_e, trackJson) => {
      const track = JSON.parse(trackJson);
      this._player.addNext(track);
    });
    ipcMain.handle('append_queue', (_e, trackJson) => {
      const track = JSON.parse(trackJson);
      this._player.appendQueue(track);
    });
    ipcMain.handle('remove_from_queue', (_e, index) => this._player.removeFromQueue(index));
    ipcMain.handle('reorder_queue', (_e, fromIndex, toIndex) => this._player.reorderQueue(fromIndex, toIndex));
    ipcMain.handle('play_queue_at', (_e, index) => {
      const queue = this._player.getQueue();
      if (queue && index >= 0 && index < queue.length) {
        this._player.playTracks(queue, index);
      }
    });

    ipcMain.handle('peek_next_track', () => {
      const nxt = this._player.peekNextTrack();
      return nxt ? _dump(nxt) : '{}';
    });
    ipcMain.handle('advance_to_next', () => this._player.advanceToNext());

    ipcMain.handle('toggle_liked', () => {
      this._player.toggleLiked();
      this._emitLikedTracksChanged();
    });
    ipcMain.handle('is_current_liked', () => this._player.isCurrentLiked);
    ipcMain.handle('toggle_liked_track', (_e, trackId) => {
      const newState = this._player.toggleLikedTrack(trackId);
      this._emitLikedTracksChanged();
      return newState;
    });
    ipcMain.handle('is_track_liked', (_e, trackId) => this._player.isTrackLiked(trackId));
    ipcMain.handle('get_liked_tracks', () => _dump(this._lib.getLikedTracks()));

    // 喜爱艺人 / 专辑：返回切换后的状态，前端据此即时改按钮，随后事件刷新列表。
    ipcMain.handle('toggle_liked_artist', (_e, name) => {
      const liked = !this._lib.isArtistLiked(name);
      this._lib.setLikedArtist(name, liked);
      this._emitLikedArtistsChanged();
      return liked;
    });
    ipcMain.handle('is_artist_liked', (_e, name) => this._lib.isArtistLiked(name));
    ipcMain.handle('get_liked_artists', () => _dump(this._lib.getLikedArtists()));

    ipcMain.handle('toggle_liked_album', (_e, album, albumArtist) => {
      const liked = !this._lib.isAlbumLiked(album, albumArtist);
      this._lib.setLikedAlbum(album, albumArtist, liked);
      this._emitLikedAlbumsChanged();
      return liked;
    });
    ipcMain.handle('is_album_liked', (_e, album, albumArtist) => this._lib.isAlbumLiked(album, albumArtist));
    ipcMain.handle('get_liked_albums', () => _dump(this._lib.getLikedAlbums()));

    ipcMain.handle('get_play_history', (_e, limit) => {
      const lim = parseInt(limit, 10) || 200;
      return this._queryLibrary('play_history', () => this._lib.getPlayHistory(lim), [lim]);
    });
    ipcMain.handle('clear_play_history', () => {
      this._lib.clearPlayHistory();
      this._emitHistoryChanged();
    });
    ipcMain.handle('get_play_stats', () => {
      return _dump(this._lib.getPlayStats());
    });
    ipcMain.handle('get_yearly_report', (_e, year) => {
      const y = parseInt(year, 10) || new Date().getFullYear();
      return this._queryLibrary('yearly_report', () => this._lib.getYearlyReport(y), [y]);
    });
    ipcMain.handle('get_daily_mixes', () => {
      return this._queryLibrary('daily_mixes', () => this._lib.getDailyMixes());
    });
    ipcMain.handle('get_explore_tracks', () => {
      return this._queryLibrary('explore_tracks', () => this._lib.getExploreTracks());
    });
    ipcMain.handle('get_similar_recommendations', () => {
      return this._queryLibrary('similar_recommendations', () => this._lib.getSimilarRecommendations());
    });

    ipcMain.handle('get_playlists', () => _dump(this._lib.getPlaylists()));
    ipcMain.handle('create_playlist', (_e, name) => {
      const playlist = this._lib.createPlaylist(name);
      this._emitPlaylistsChanged();
      return _dump(playlist);
    });
    ipcMain.handle('rename_playlist', (_e, playlistId, name) => {
      this._lib.renamePlaylist(parseInt(playlistId, 10), name);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('delete_playlist', (_e, playlistId) => {
      this._lib.deletePlaylist(parseInt(playlistId, 10));
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('add_to_playlist', (_e, playlistId, trackId) => {
      this._lib.addToPlaylist(parseInt(playlistId, 10), trackId);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('add_tracks_to_playlist', (_e, playlistId, trackIdsJson) => {
      const trackIds = JSON.parse(trackIdsJson);
      const added = this._lib.addTracksToPlaylist(parseInt(playlistId, 10), trackIds);
      this._emitPlaylistsChanged();
      return _dump({ added });
    });
    ipcMain.handle('ensure_recap_playlist', (_e, name, trackIdsJson) => {
      let trackIds = [];
      try { trackIds = JSON.parse(trackIdsJson || '[]'); } catch {  }
      const playlist = this._lib.ensureRecapPlaylist(name, Array.isArray(trackIds) ? trackIds : []);
      if (playlist && (playlist.created || playlist.added > 0)) this._emitPlaylistsChanged();
      return _dump(playlist);
    });
    ipcMain.handle('remove_from_playlist', (_e, playlistId, trackId) => {
      this._lib.removeFromPlaylist(parseInt(playlistId, 10), trackId);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('get_playlist_tracks', (_e, playlistId) => {
      return _dump(this._lib.getPlaylistTracks(parseInt(playlistId, 10)));
    });
    ipcMain.handle('get_all_playlist_track_ids', () => {
      return _dump(this._lib.getAllPlaylistTrackIds());
    });

    ipcMain.handle('add_tracks_to_remote_playlist', async (_e, playlistId, trackIdsJson) => {
      const trackIds = JSON.parse(trackIdsJson || '[]');
      if (trackIds.length === 0) return _dump({ error: '没有曲目' });

      const info = this._lib.getPlaylistRemoteInfo(playlistId);
      if (!info || info.source !== 'subsonic' || !info.server_id || !info.remote_id) {
        return _dump({ error: '该歌单不是远程歌单，或信息不完整' });
      }

      const cfg = this._lib.getSubsonicServer(info.server_id);
      if (!cfg) return _dump({ error: '服务器不存在' });

      const { subsonicIds, skipped } = this._lib.getSubsonicTrackIds(trackIds, info.server_id);
      if (subsonicIds.length === 0) {
        return _dump({ error: '所选曲目不属于该 Subsonic 服务器，无法添加到远程歌单', skipped: trackIds.length });
      }

      const { SubsonicClient } = require('./subsonic');
      const client = new SubsonicClient(cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic', 30.0);

      try {

        await client.updatePlaylist(info.remote_id, { songIdsToAdd: subsonicIds });

        const added = this._lib.addTracksToPlaylist(parseInt(playlistId, 10), trackIds);
        this._emitPlaylistsChanged();
        return _dump({ added, skipped: skipped.length, total: trackIds.length });
      } catch (e) {
        return _dump({ error: String(e.message || e) });
      }
    });

    ipcMain.handle('get_subsonic_servers', () => _dump(this._lib.getSubsonicServers()));

    ipcMain.handle('add_subsonic_server', (_e, name, serverUrl, username, password, protocolMode) => {
      const server = this._lib.addSubsonicServer(name, serverUrl, username, password, protocolMode || 'subsonic');
      this._emitSubsonicServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_subsonic_server', (_e, serverId) => {
      this._lib.removeSubsonicServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitSubsonicServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_subsonic_server', (_e, serverId, name, serverUrl, username, password, protocolMode) => {
      const updated = this._lib.updateSubsonicServer(
        parseInt(serverId, 10), name, serverUrl, username, password, protocolMode
      );
      this._emitSubsonicServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_subsonic_server', async (_e, serverId) => {
      const { SubsonicClient, SubsonicError } = require('./subsonic');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = new SubsonicClient(
        cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic'
      );
      try {
        const resp = await client.ping();
        return _dump({
          ok: true,
          version: resp.version,
          server: cfg.name,
          openSubsonic: resp.openSubsonic || false,
        });
      } catch (e) {
        if (e instanceof SubsonicError) {
          return _dump({ ok: false, error: e.message, code: e.code });
        }
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('sync_subsonic_server', (_e, serverId) => {
      return this._syncSubsonicServer(parseInt(serverId, 10));
    });

    ipcMain.handle('get_remote_servers', () => _dump(this._lib.getAllRemoteServers()));

    ipcMain.handle('get_webdav_servers', () => _dump(this._lib.getWebDAVServers()));

    ipcMain.handle('add_webdav_server', (_e, name, serverUrl, username, password) => {
      const server = this._lib.addWebDAVServer(name, serverUrl, username, password);
      this._emitRemoteServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_webdav_server', (_e, serverId) => {
      this._lib.removeWebDAVServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitRemoteServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_webdav_server', (_e, serverId, name, serverUrl, username, password) => {
      const updated = this._lib.updateWebDAVServer(
        parseInt(serverId, 10), name, serverUrl, username, password
      );
      this._emitRemoteServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_webdav_server', async (_e, serverId) => {
      const { WebDAVClient } = require('./webdav');
      const cfg = this._lib.getWebDAVServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = new WebDAVClient(cfg.server_url, cfg.username, cfg.password, 20.0);
      try {
        const result = await client.ping();
        return _dump(result);
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('sync_webdav_server', (_e, serverId) => {
      return this._syncWebDAVServer(parseInt(serverId, 10));
    });

    ipcMain.handle('get_smb_servers', () => _dump(this._lib.getSMBServers()));

    ipcMain.handle('add_smb_server', (_e, name, host, shareName, username, password, domain) => {
      const server = this._lib.addSMBServer(name, host, shareName, username, password, domain || '');
      this._emitRemoteServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_smb_server', (_e, serverId) => {
      this._lib.removeSMBServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitRemoteServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_smb_server', (_e, serverId, name, host, shareName, username, password, domain) => {
      const updated = this._lib.updateSMBServer(
        parseInt(serverId, 10), name, host, shareName, username, password, domain
      );
      this._emitRemoteServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_smb_server', async (_e, serverId) => {
      const { SMBClient } = require('./smb');
      const cfg = this._lib.getSMBServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = new SMBClient(cfg.host, cfg.share_name, cfg.username, cfg.password, cfg.domain || '', 20.0);
      try {
        const result = await client.ping();
        return _dump(result);
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('sync_smb_server', (_e, serverId) => {
      return this._syncSMBServer(parseInt(serverId, 10));
    });

    ipcMain.handle('store_cover_colors', (_e, trackId, colorsJson) => {
      try {
        this._lib.storeCoverColors(trackId, colorsJson);
        return _dump({ ok: true });
      } catch (e) {
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('store_cover_colors_batch', (_e, colorsJson) => {
      try {
        const entries = JSON.parse(colorsJson || '{}');
        const stored = this._lib.storeCoverColorsBatch(entries);
        return _dump({ ok: true, stored });
      } catch (e) {
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('get_cover_colors', (_e, trackIdsJson) => {
      try {
        const trackIds = JSON.parse(trackIdsJson || '[]');
        const result = this._lib.getBatchCoverColors(trackIds);
        return _dump(result);
      } catch (e) {
        return _dump({});
      }
    });

    ipcMain.handle('subsonic_browse', async (_e, serverId, endpoint, paramsJson) => {
      const { SubsonicClient, SubsonicError } = require('./subsonic');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = new SubsonicClient(
        cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic'
      );
      const params = paramsJson ? JSON.parse(paramsJson) : {};
      try {
        let result;
        if (endpoint === 'artists') result = await client.getArtists();
        else if (endpoint === 'albums') result = await client.getAlbumList(params.type || 'newest', parseInt(params.size || 100), parseInt(params.offset || 0));
        else if (endpoint === 'album') result = await client.getAlbum(params.id || '');
        else if (endpoint === 'artist') result = await client.getArtist(params.id || '');
        else if (endpoint === 'search') result = await client.search3(params.query || '', parseInt(params.artist_count || 20), parseInt(params.album_count || 30), parseInt(params.song_count || 50));
        else if (endpoint === 'playlists') result = await client.getPlaylists();
        else if (endpoint === 'playlist') result = await client.getPlaylist(params.id || '');
        else return _dump({ error: `未知 endpoint: ${endpoint}` });
        return _dump(result);
      } catch (e) {
        if (e instanceof SubsonicError) return _dump({ error: e.message, code: e.code });
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('get_subsonic_lyrics', async (_e, trackId) => {
      const { SubsonicClient } = require('./subsonic');
      const track = this._lib.getTrack(trackId);
      if (!track) return _dump({ lyrics: null, error: '曲目不存在' });
      if (track.source !== 'subsonic') return _dump({ lyrics: null, error: '非 Subsonic 曲目' });

      const cfg = this._lib.getSubsonicServerForTrack(trackId);
      if (!cfg) return _dump({ lyrics: null, error: '服务器配置不存在' });

      let client;
      try {
        client = new SubsonicClient(cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic', 15.0);
      } catch (e) {
        return _dump({ lyrics: null, error: `客户端初始化失败：${e}` });
      }

      const subsonicId = track.subsonic_id || '';
      let lyrics = null;

      if (subsonicId) {
        try { lyrics = await client.getLyricsBySongId(subsonicId); } catch { lyrics = null; }
      }
      if (!lyrics) {
        try { lyrics = await client.getLyrics(track.artist || '', track.title || ''); } catch { lyrics = null; }
      }

      if (lyrics) return _dump({ lyrics, error: null });
      return _dump({ lyrics: null, error: '服务器未返回歌词' });
    });

    ipcMain.handle('fetch_subsonic_playlists', async (_e, serverId) => {
      const { SubsonicClient } = require('./subsonic');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = new SubsonicClient(cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic', 30.0);
      try {
        const playlists = await client.getPlaylists();
        return _dump({ playlists, error: null });
      } catch (e) {
        return _dump({ error: e.message || String(e) });
      }
    });

    ipcMain.handle('import_subsonic_playlists', async (_e, serverId, playlistIdsJson) => {
      const { SubsonicClient } = require('./subsonic');
      const { subsonicTrackId } = require('./library');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const playlistIds = JSON.parse(playlistIdsJson || '[]');
      const client = new SubsonicClient(cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic', 60.0);
      const results = [];
      let imported = 0;
      let skipped = 0;
      for (const remoteId of playlistIds) {
        try {
          const existing = this._lib.findRemotePlaylist(serverId, remoteId);
          if (existing) {
            skipped++;
            results.push({ remoteId, status: 'skipped', error: '已导入' });
            continue;
          }
          const remotePlaylist = await client.getPlaylist(remoteId);
          const playlist = this._lib.importRemotePlaylist(serverId, remoteId, remotePlaylist.name, remotePlaylist.changed, remotePlaylist.cover_art_id, remotePlaylist.owner);

          this._lib.upsertSubsonicTracksBatch(serverId, remotePlaylist.tracks);
          const trackIds = remotePlaylist.tracks.map((track) => subsonicTrackId(serverId, track.id));
          this._lib.replacePlaylistTracks(playlist.id, trackIds);

          if (remotePlaylist.owner) {
            client.getUser(remotePlaylist.owner).then((user) => {
              if (user.email) {
                this._lib.updatePlaylistOwnerEmail(playlist.id, user.email);
                this._emitPlaylistsChanged();
              }
            }).catch((e) => {
              console.warn('[import_subsonic_playlists] getUser failed for', remotePlaylist.owner, ':', e.message);
            });
          }
          imported++;
          results.push({ remoteId, status: 'ok', playlist });
        } catch (e) {
          console.error('[import_subsonic_playlists] Failed for', remoteId, ':', e);
          results.push({ remoteId, status: 'error', error: String(e.message || e) });
        }
      }
      this._emitPlaylistsChanged();
      return _dump({ imported, skipped, results });
    });

    ipcMain.handle('sync_remote_playlist', async (_e, playlistId) => {
      const { SubsonicClient } = require('./subsonic');
      const { subsonicTrackId } = require('./library');
      const info = this._lib.getPlaylistRemoteInfo(playlistId);
      if (!info || info.source !== 'subsonic' || !info.server_id || !info.remote_id) {
        return _dump({ error: '该歌单不是远程歌单，或信息不完整' });
      }
      const cfg = this._lib.getSubsonicServer(info.server_id);
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = new SubsonicClient(cfg.server_url, cfg.username, cfg.password, cfg.protocol_mode || 'subsonic', 60.0);
      try {
        const remotePlaylist = await client.getPlaylist(info.remote_id);
        this._lib.updateRemotePlaylist(playlistId, remotePlaylist.name, remotePlaylist.changed, remotePlaylist.cover_art_id, remotePlaylist.owner);

        this._lib.upsertSubsonicTracksBatch(info.server_id, remotePlaylist.tracks);
        const trackIds = remotePlaylist.tracks.map((track) => subsonicTrackId(info.server_id, track.id));
        const added = this._lib.replacePlaylistTracks(playlistId, trackIds);

        if (remotePlaylist.owner) {
          client.getUser(remotePlaylist.owner).then((user) => {
            if (user.email) {
              this._lib.updatePlaylistOwnerEmail(playlistId, user.email);
              this._emitPlaylistsChanged();
            }
          }).catch(() => {  });
        }
        this._emitPlaylistsChanged();
        return _dump({ ok: true, trackCount: added, name: remotePlaylist.name });
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('apply_lyrics', (_e, trackId, lyrics) => {
      this._lib.updateLyrics(trackId, lyrics);
      this._player.updateTrackLyrics(trackId, lyrics);

      return _dump({ success: true });
    });

    ipcMain.handle('apply_lyrics_temporary', (_e, trackId, lyrics) => {
      this._player.updateTrackLyrics(trackId, lyrics);
      return _dump({ success: true });
    });

    ipcMain.handle('get_embedded_lyrics', async (_e, trackId) => {
      const lyrics = await this._lib.getEmbeddedLyrics(trackId);
      return lyrics || '';
    });

    ipcMain.handle('get_player_state', () => {
      return _dump({
        current_track: this._player.currentTrack,
        state: this._player.state,
        position: this._player.position,
        duration: this._player.duration,
        volume: this._player.volume,
        shuffle: this._player.shuffle,
        repeat: this._player.repeat,
        tempo: this._player.tempo,
        pitch: this._player.pitch,
        rate: this._player.rate,
      });
    });

    ipcMain.handle('renderer_ready', (_e, webAudioEnabled) => {
      if (webAudioEnabled) {
        this._player.setWebAudioEnabled(true);
      }
      this.emit('renderer-ready');
      return true;
    });

    ipcMain.handle('get_queue', () => {
      return _dump({
        queue: this._player.getQueue(),
        current_index: this._player.current_index,
      });
    });

    ipcMain.handle('get_settings', () => _dump(this._settings.all()));

    ipcMain.handle('save_settings', (_e, dataJson) => {
      const data = JSON.parse(dataJson);
      this._settings.update(data);
      if ('artist_separators' in data && this._metadataWorker) {
        this._metadataWorker.setSeparators(this._settings.get('artist_separators', ';') || ';');
      }
      // 亚克力材质要在广播 settings_changed 之前落到窗口上：
      // 渲染侧收到事件后立刻撤/挂 acrylic-window 类，两边必须是同一个状态。
      if ('acrylic_background' in data) this._applyWindowAcrylic(!!data.acrylic_background);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);

      const AUTO_REFRESH_KEYS = [
        'library_auto_refresh', 'library_auto_watch', 'library_watch_poll_minutes', 'library_watch_debounce_ms',
        'subsonic_auto_sync', 'subsonic_sync_interval_minutes',
      ];
      if (AUTO_REFRESH_KEYS.some((k) => k in data)) this.startAutoRefresh();

      // 空间化开关决定解码侧是否保留真实声道数，必须立刻生效
      if ('spatial_audio' in data) this._player.setSpatialEnabled(!!data.spatial_audio);

      // 上限调小或刚启用时立即按新水位淘汰，避免占用滞后于设置。
      if ('stream_cache_limit_mb' in data || 'stream_cache_enabled' in data) {
        const cache = this._coverServer && this._coverServer.streamCache;
        if (cache && cache.enabled) cache.enforceLimit();
      }
    });

    ipcMain.handle('set_wasapi_exclusive', async (_e, enabled) => {
      const success = await this._player.setExclusiveMode(!!enabled);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);

      return (success && this._player.isExclusive) ? 'wasapi_exclusive' : 'shared';
    });

    ipcMain.handle('toggle_floating_window', () => this._toggleFloatingWindow());
    ipcMain.handle('close_floating_window', () => this._closeFloatingWindow());

    ipcMain.handle('open_external', (_e, url) => {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return false;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      shell.openExternal(url);
      return true;
    });
    // 亚克力窗口背景：on=true 申请 DWM acrylic + 透明窗口底色；返回实际生效状态。
    ipcMain.handle('set_window_acrylic', (_e, enabled) => {
      return this._applyWindowAcrylic(!!enabled);
    });
    // 只有 Win11 22H2+ 才有系统材质，设置页据此决定是否展示开关
    ipcMain.handle('window_acrylic_support', () => WindowMaterial.isSupported());

    ipcMain.handle('minimize_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) win.minimize();
    });
    ipcMain.handle('maximize_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) {
        if (win.isMaximized()) {
          win.unmaximize();
        } else {
          win.maximize();
        }
      }
    });
    ipcMain.handle('close_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) win.close();
    });

    ipcMain.handle('set_window_icon_theme', (_e, theme) => {
      const win = this._mainWindow;
      if (!win || win.isDestroyed()) return;
      const isDark = theme === 'dark';
      const names = isDark ? ['icon-dark.png', 'icon.png'] : ['icon.png', 'icon-dark.png'];
      let img = null;
      for (const name of names) {
        const iconPath = path.join(__dirname, '..', 'build', name);
        try {
          if (fs.existsSync(iconPath)) { img = nativeImage.createFromPath(iconPath); break; }
        } catch {  }
      }
      if (img) win.setIcon(img);
    });

    ipcMain.handle('toggle_fullscreen', () => {
      if (this._mainWindow && !this._mainWindow.isDestroyed()) {
        this._mainWindow.setFullScreen(!this._mainWindow.isFullScreen());
      }
    });
    ipcMain.handle('quit_app', () => app.quit());
    ipcMain.handle('restart_app', () => {
      app.relaunch();
      app.exit();
    });
    ipcMain.handle('show_in_explorer', (_e, filePath) => {
      shell.showItemInFolder(filePath);
    });

    ipcMain.handle('pick_tag_editor_path', () => {
      this.suspendBusyMonitor();
      try {
        const filters = process.platform === 'win32'
          ? [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd'] }, { name: '所有文件', extensions: ['*'] }]
          : [{ name: '所有文件', extensions: ['*'] }];
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择音乐标签编辑应用',
          properties: ['openFile'],
          filters: filters,
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('open_in_tag_editor', (_e, filePathOrPaths) => {
      const exePath = this._settings.get('tag_editor_path', '');
      if (!exePath) {
        return _dump({ error: 'no_tag_editor_path' });
      }
      if (!fs.existsSync(exePath)) {
        return _dump({ error: 'exe_not_found' });
      }
      const paths = Array.isArray(filePathOrPaths)
        ? filePathOrPaths.filter(Boolean)
        : [filePathOrPaths].filter(Boolean);
      if (paths.length === 0) {
        return _dump({ error: 'no_file' });
      }
      try {
        const child = spawn(exePath, paths, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.on('error', (err) => {
          console.error('[tag_editor] 启动失败:', err.message);
        });
        child.unref();
        return _dump({ ok: true });
      } catch (e) {
        console.error('[tag_editor] 启动异常:', e);
        return _dump({ error: 'launch_failed', message: e.message });
      }
    });

    ipcMain.handle('get_app_info', () => {
      const versionData = _readVersionInfo();

      return _dump({
        version: versionData.version,
        build: versionData.build,
        codename: versionData.codename,
        diagnostic: {
          electron_version: process.versions.electron,
          chrome_version: process.versions.chrome,
          node_version: process.versions.node,
          platform: process.platform,
          arch: process.arch,
        },
      });
    });

    // 检查更新：并行问 GitHub / GitLab，取版本号最大的候选与本地 version.json 比对。
    // 返回结构固定，前端只认 hasUpdate / url / notes，出错也不抛异常。
    ipcMain.handle('check_for_update', async () => {
      const cur = _readVersionInfo();
      const out = {
        ok: false,
        current: cur.version,
        latest: '',
        hasUpdate: false,
        url: UPDATE_GH_WEB + '/releases',
        downloadUrl: '',
        name: '',
        publishedAt: '',
        notes: '',
        source: '',
        error: '',
      };

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const cand = await _collectUpdateCandidates(ctrl.signal);
        if (!cand) {
          return _dump(Object.assign(out, { ok: true, error: 'no_release' }));
        }

        out.ok = true;
        out.latest = cand.version;
        out.name = cand.name || '';
        out.publishedAt = cand.publishedAt || '';
        out.notes = String(cand.notes || '').slice(0, 6000);
        out.url = cand.url || out.url;
        out.downloadUrl = cand.downloadUrl || '';
        out.source = cand.source || '';
        out.hasUpdate = _isNewerVersion(cand.version, cur.version);
        return _dump(out);
      } catch (e) {
        const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        return _dump(Object.assign(out, { error: aborted ? 'timeout' : 'network' }));
      } finally {
        clearTimeout(timer);
      }
    });

    ipcMain.handle('get_diagnostic_info', () => {
      const os = require('os');
      const mem = process.memoryUsage();
      let killCount = 0;
      try {
        const { getInstance } = require('./memory_manager');
        killCount = getInstance().killCount;
      } catch {  }

      let deviceVendor = '';
      try {
        if (process.platform === 'win32') {
          const { execSync } = require('child_process');
          const out = execSync(
            'wmic computersystem get manufacturer /value',
            { encoding: 'utf8', timeout: 3000, windowsHide: true }
          ).trim();
          const m = out.match(/Manufacturer=(.+)/);
          if (m) deviceVendor = m[1].trim();
        }
      } catch {  }

      const fmtMB = (bytes) => (bytes / (1024 * 1024)).toFixed(1) + ' MB';

      return _dump({
        SystemOsVersion: os.type() + ' ' + os.release() + (process.platform === 'win32' ? ' (' + os.version() + ')' : ''),
        SystemOsArch: process.platform + '-' + process.arch,
        SystemDeviceName: os.hostname(),
        SystemDeviceVendor: deviceVendor || 'N/A',
        AppRoot: app.getAppPath(),
        AppCurrentDirectory: process.cwd(),
        AppCurrentMemoryUsage: 'RSS: ' + fmtMB(mem.rss) + ' | Heap: ' + fmtMB(mem.heapUsed) + ' / ' + fmtMB(mem.heapTotal) + ' | External: ' + fmtMB(mem.external),
        DiagnosticMemoryKillCount: String(killCount),
      });
    });
  }

  async _setCacheDir(newPath) {
    if (this._cacheMigrating) {
      return _dump({ accepted: false, busy: true });
    }

    const { resolveCacheDir, defaultCacheDir, migrateCache } = require('./cache_dir');
    const raw = (newPath == null ? '' : String(newPath)).trim();
    const oldBase = resolveCacheDir(this._settings);
    const newBase = raw ? path.resolve(raw) : defaultCacheDir(this._settings);

    const applyDir = () => {
      this._settings.set('cache_dir', raw);
      if (this._lib && typeof this._lib.setCacheDir === 'function') {
        this._lib.setCacheDir(newBase);
      }
      if (this._coverServer && typeof this._coverServer.setCacheDir === 'function') {
        this._coverServer.setCacheDir(newBase);
      }
    };

    // 目录未变化：直接落设置并通知，无需迁移。
    if (oldBase === newBase) {
      try {
        applyDir();
        this._emit('cache_migrate_done', _dump({ ok: true, noop: true, dir: newBase, moved: [], skipped: [], toDefault: !raw }));
      } catch (e) {
        this._emit('cache_migrate_done', _dump({ ok: false, error: String(e && e.message ? e.message : e), toDefault: !raw }));
      }
      return _dump({ accepted: true });
    }

    // 后台异步迁移，进度经事件推送到渲染进程。
    this._cacheMigrating = true;
    (async () => {
      try {
        const m = await migrateCache(oldBase, newBase, (p) => {
          try { this._emit('cache_migrate_progress', _dump(p)); } catch (e) {  }
        });
        applyDir();
        this._emit('cache_migrate_done', _dump({ ok: true, noop: false, dir: newBase, moved: m.moved, skipped: m.skipped, toDefault: !raw }));
      } catch (e) {
        this._emit('cache_migrate_done', _dump({ ok: false, error: String(e && e.message ? e.message : e), toDefault: !raw }));
      } finally {
        this._cacheMigrating = false;
      }
    })();

    return _dump({ accepted: true });
  }

  _scanFolderAsync(folderPath, useIncremental = false) {
    setImmediate(() => {
      const run = useIncremental
        ? this._scanWorker.syncIncremental(folderPath)
        : this._scanWorker.scanFolder(folderPath);
      run
        .then((res) => {
          if (res) console.log('[scan] 扫描完成:', folderPath, JSON.stringify(res));
        })
        .catch((e) => {
          console.error('[scan] 后台扫描失败:', (e && e.message) || e);
        })
        .finally(() => {
          try {
            this._emitLibraryUpdated();
          } catch (e) {
            console.error('[scan] 推送更新失败:', e);
          }
        });
    });
  }

  startAutoRefresh() {
    this.stopAutoRefresh();
    try {
      const { LibraryWatcher, RemoteSyncScheduler } = require('./auto_refresh');
      this._libraryWatcher = new LibraryWatcher(this._lib, this._settings, {
        scan: (folderPath, opts) => this._scanWorker.syncIncremental(
          folderPath, (opts && opts.sizeCheckPaths) || null
        ),
        onChanged: (folderPath, stats) => this._onAutoRefreshChanged(folderPath, stats),
      });
      this._remoteSyncScheduler = new RemoteSyncScheduler(
        this._lib, this._settings, (serverId) => this._syncSubsonicServer(serverId)
      );
      this._libraryWatcher.start();
      this._remoteSyncScheduler.start();
    } catch (e) {
      console.error('[auto-refresh] 启动失败:', e.message || e);
    }
  }

  stopAutoRefresh() {
    if (this._libraryWatcher) {
      try { this._libraryWatcher.stop(); } catch {  }
      this._libraryWatcher = null;
    }
    if (this._remoteSyncScheduler) {
      try { this._remoteSyncScheduler.stop(); } catch {  }
      this._remoteSyncScheduler = null;
    }
  }

  _onAutoRefreshChanged(folderPath, stats) {
    try {
      if (stats.removed > 0) {

        this._player.reloadLikedTracks();
        this._emitLikedTracksChanged();
        this._emitPlaylistsChanged();
      }
      this._emitLibraryUpdated();
    } catch (e) {
      console.error('[auto-refresh] 推送库更新失败:', e.message || e);
    }
  }

  _startLibraryUpdate(kind, serverId, activeSet, getConfig, afterSuccess) {
    if (activeSet.has(serverId)) {
      return _dump({ ok: false, error: '该服务器正在同步，请稍候' });
    }
    activeSet.add(serverId);

    setImmediate(async () => {
      try {
        const config = getConfig();
        if (!config) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId, error: '服务器不存在',
          }));
          return;
        }
        let stats;
        try {
          stats = await this._updateWorker.request(kind, { ...config, id: serverId });
        } catch (error) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId,
            error: error && error.message ? error.message : String(error),
            code: error && error.code,
          }));
          return;
        }
        if (stats && stats.error) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId, error: stats.error,
            warnings: stats.warnings || [],
          }));
          return;
        }
        try { afterSuccess(serverId); } catch { }
        this._emitLibraryUpdated();
        this._emit('subsonic_sync_result', _dump({
          ok: true, server_id: serverId, stats,
        }));
      } finally {
        activeSet.delete(serverId);
      }
    });

    return _dump({ ok: true, started: true, message: '已开始同步' });
  }

  _syncSubsonicServer(serverId) {
    return this._startLibraryUpdate('subsonic', serverId, _syncingServers,
      () => this._lib.getSubsonicServer(serverId),
      () => this._emitSubsonicServersChanged());
  }

  _syncWebDAVServer(serverId) {
    return this._startLibraryUpdate('webdav', serverId, _syncingWebDAVServers,
      () => this._lib.getWebDAVServer(serverId),
      () => this._emitRemoteServersChanged());
  }

  _syncSMBServer(serverId) {
    return this._startLibraryUpdate('smb', serverId, _syncingSMBServers,
      () => this._lib.getSMBServer(serverId),
      () => this._emitRemoteServersChanged());
  }

  _toggleFloatingWindow() {
    if (this._floatingWindow) {
      this._closeFloatingWindow();
    } else {
      this._createFloatingWindow();
    }
  }

  isFloatingWindowUrl(url) {
    return /(^|[\\/])floating\.html([?#]|$)/.test(String(url || ''));
  }

  // 给主进程外围控制器（切歌通知等）判断「用户是不是正在这个窗口里」用。
  floatingWindow() {
    const w = this._floatingWindow;
    return (w && !w.isDestroyed()) ? w : null;
  }

  floatingWindowOptions() {
    // 🔴 不给 icon 的话，迷你播放器在任务栏/Alt-Tab 里是 Electron 默认图标。
    let icon = null;
    try {
      const p = path.join(__dirname, '..', 'build', 'app-icon.ico');
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) icon = img;
      }
    } catch {  }
    return {
      width: 420,
      height: 191,
      useContentSize: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      frame: false,
      transparent: false,
      roundedCorners: true,
      thickFrame: true,
      hasShadow: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#202020',
      autoHideMenuBar: true,
      title: 'Mini Window | ' + AppDisplayName.nameFor(this._settings.get('app_display_name', 'project')),
      ...(icon ? { icon } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
      },
    };
  }

  adoptFloatingWindow(child, details) {
    if (!child || child.isDestroyed()) return;
    if (details && details.url && !this.isFloatingWindowUrl(details.url)) return;

    if (this._floatingWindow && !this._floatingWindow.isDestroyed() && this._floatingWindow !== child) {
      try { child.close(); } catch {  }
      return;
    }

    this._floatingOpening = false;
    this._floatingWindow = child;
    child.once('ready-to-show', () => {
      if (!child.isDestroyed()) child.show();
    });
    child.on('closed', () => {
      this._floatingWindow = null;
      this._floatingOpening = false;
      this.emitFloatingWindowClosed();
      if (this._floatingClosedCallback) {
        try { this._floatingClosedCallback(); } catch {  }
      }
    });
  }

  _createFloatingWindow() {
    const win = this._mainWindow;
    if (!win || win.isDestroyed()) return;
    if (this._floatingWindow || this._floatingOpening) return;
    this._floatingOpening = true;

    win.webContents
      .executeJavaScript(
        "(function(){try{window.open('floating.html','carminium-mini','width=420,height=191');return 'ok';}catch(e){return 'ERR:'+(e&&e.message);}})()"
      )
      .then((r) => {
        if (r && r !== 'ok') { this._floatingOpening = false; console.warn('[bridge] floating open returned', r); }
      })
      .catch((e) => {
        this._floatingOpening = false;
        console.warn('[bridge] floating open failed:', (e && e.message) || e);
      });
  }

  _closeFloatingWindow() {
    if (this._floatingWindow) {
      this._floatingWindow.close();
    }
  }

  close() {
    this._closeFloatingWindow();

    this.stopAutoRefresh();

    if (this._busyMonitorTimer) {
      clearInterval(this._busyMonitorTimer);
      this._busyMonitorTimer = null;
      if (this._busyLagOn) {
        try { this._emit('app_busy', _dump({ source: 'main-loop', busy: false, lag: 0 })); } catch {  }
      }
      this._busyLagOn = false;
    }

    if (this._scanWorker) {
      try { this._scanWorker.stop(); } catch {  }
      this._scanWorker = null;
    }
    if (this._metadataWorker) {
      try { this._metadataWorker.stop(); } catch {  }
      this._metadataWorker = null;
    }
    if (this._updateWorker) {
      try { this._updateWorker.stop(); } catch {  }
      this._updateWorker = null;
    }

    if (this._libraryUpdatedTimer) {
      clearTimeout(this._libraryUpdatedTimer);
      this._libraryUpdatedTimer = null;
    }
    this._libraryUpdatedPending = false;


    if (this._loudness) {
      try { this._loudness.flush(); } catch (e) {
        console.warn('[bridge] Loudness flush failed:', e.message);
      }
    }

    if (this._quality) {
      try { this._quality.flush(); } catch (e) {
        console.warn('[bridge] Quality flush failed:', e.message);
      }
    }
  }
}

async function _getSystemAccentColor() {
  const { execFile } = require('child_process');

  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout || '');
    });
  });

  try {

    const output = await run('reg', [
      'query', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\DWM', '/v', 'AccentColor',
    ]);
    const match = output.match(/AccentColor\s+REG_DWORD\s+0x([0-9a-fA-F]{8})/);
    if (match) {
      const argb = parseInt(match[1], 16);
      const r = (argb >> 16) & 0xff;
      const g = (argb >> 8) & 0xff;
      const b = argb & 0xff;

      const a = (argb >> 24) & 0xff;
      if (a > 0 && (r > 0 || g > 0 || b > 0)) {
        return [r, g, b];
      }
    }

    const output2 = await run('reg', [
      'query',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent',
      '/v', 'AccentColorMenu',
    ]);
    const match2 = output2.match(/AccentColorMenu\s+REG_DWORD\s+0x([0-9a-fA-F]{8})/);
    if (match2) {
      const argb = parseInt(match2[1], 16);
      const r = (argb >> 16) & 0xff;
      const g = (argb >> 8) & 0xff;
      const b = argb & 0xff;
      if (r > 0 || g > 0 || b > 0) {
        return [r, g, b];
      }
    }
  } catch (e) {
    console.warn('[bridge] Failed to read system accent color:', e.message);
  }
  return null;
}

module.exports = { Bridge };
