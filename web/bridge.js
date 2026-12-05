(function () {
  'use strict';

  const isElectron = !!(window.__electronAPI && window.__electronAPI.isElectron);
  const isTauri = !isElectron && !!(window.__TAURI__ || window.__TAURI_INTERNALS__);

  if (isTauri) {
    const isAndroid = /Android/i.test(navigator.userAgent || '');
    window.__CARMINIUM_MOBILE__ = true;
    window.__CARMINIUM_MOBILE_OS__ = isAndroid ? 'android' : 'ios';
    window.__CARMINIUM_PLATFORM__ = 'ios';
    document.documentElement.dataset.platform = 'ios';
    document.documentElement.dataset.mobileOs = isAndroid ? 'android' : 'ios';
  }

  const _handlers = {};

  // IPC 慢调用检测：所有 App.backend.* 都经这里。主进程卡住时 invoke 会迟迟不 resolve，
  // 超过阈值就通知 busy.js 亮「忙」，返回/ reject 后再收起（由 busy.js 做迟滞）。
  // 文件选择对话框要等用户操作，不是程序忙，排除掉。
  const BUSY_IPC_MS = 400;
  const IPC_BUSY_IGNORE = new Set([
    'open_folder_dialog', 'pick_cache_folder', 'pick_artist_image', 'pick_tag_editor_path',
    'renderer_ready',
  ]);

  function _busySignal(method, on, pending) {
    if (!window.__bridge || !window.__bridge.dispatch) return;
    window.__bridge.dispatch('app:busy-ipc', { method: method, on: on, pending: !!pending });
  }

  function _busyPending(value) {
    if (!value) return false;
    if (typeof value === 'object') return !!value.pending;
    if (typeof value === 'string') {
      try { return !!JSON.parse(value).pending; } catch (e) { return false; }
    }
    return false;
  }

  function invoke(method) {
    const api = window.__electronAPI;
    if (!api || typeof api.invoke !== 'function') return Promise.resolve(undefined);
    if (IPC_BUSY_IGNORE.has(method)) return api.invoke(method, ...Array.prototype.slice.call(arguments, 1));

    let timer = 0;
    timer = setTimeout(function () {
      timer = 0;
      _busySignal(method, true);
    }, BUSY_IPC_MS);

    const settle = function (value) {
      if (timer) { clearTimeout(timer); timer = 0; }
      _busySignal(method, false, _busyPending(value));
    };

    let promise;
    try {
      promise = api.invoke(method, ...Array.prototype.slice.call(arguments, 1));
    } catch (e) {
      settle();
      throw e;
    }
    if (!promise || typeof promise.then !== 'function') { settle(); return promise; }
    return promise.then(
      function (value) { settle(value); return value; },
      function (error) { settle(); throw error; }
    );
  }

  window.__bridge = {
    on: function (event, cb) {
      if (!_handlers[event]) _handlers[event] = [];
      _handlers[event].push(cb);
    },
    dispatch: function (event, payload) {
      const cbs = _handlers[event];
      if (cbs) {
        for (const cb of cbs) {
          try { cb(payload); } catch (e) { console.error('[bridge] handler error:', e); }
        }
      }
    }
  };

  window.__coverBase = '';

  window.coverUrl = function (trackId) {
    return window.__coverBase + '/cover/' + trackId;
  };

  // 用户自定义头像后的版本号：改名/换图时递增，用来破 HTTP 缓存
  // （cover-server 对 artist-image 给了 max-age，不带版本会继续看到旧图）。
  window.__artistImageVersions = window.__artistImageVersions || Object.create(null);

  window.artistImageUrl = function (name, version) {
    if (!name) return '';
    var url = window.__coverBase + '/artist-image/' + encodeURIComponent(name);
    var v = version || window.__artistImageVersions[name] || '';
    if (v) url += '?v=' + encodeURIComponent(String(v));
    return url;
  };

  const SIGNAL_NAMES = new Set([
    'track_changed', 'playback_state_changed', 'position_changed',
    'duration_changed', 'volume_changed', 'shuffle_changed',
    'repeat_changed', 'queue_changed', 'liked_changed',
    'library_updated', 'folders_updated', 'settings_changed',
    'floating_window_closed', 'bpm_analyzed',
    'lyrics_changed', 'playlists_changed', 'history_changed',
    'liked_tracks_changed', 'subsonic_servers_changed',
    'liked_artists_changed', 'liked_albums_changed',
    'remote_servers_changed', 'library_scan_status',
    'playback_error'
  ]);

  function createSignal(eventName) {
    return {
      connect: function (cb) {
        window.__bridge.on(eventName, cb);
      }
    };
  }

  // 回到前台：先落一次后台积压的 UI 事件，再交给 App 做权威状态对齐
  // （后台 rAF 停摆、定时器被节流，只靠事件流很容易停在旧曲目上）。
  function _onAppForeground() {
    if (window.uiSync && typeof window.uiSync.flushNow === 'function') {
      window.uiSync.flushNow();
    }
    if (typeof window.__onAppForeground === 'function') {
      try { window.__onAppForeground(); } catch (e) { console.error('[bridge] foreground resync error:', e); }
    }
  }

  if (isElectron) {
    window.pywebview = {
      api: new Proxy({}, {
        get: function (_target, method) {
          if (typeof method !== 'string') return undefined;
          return function () {
            const args = Array.prototype.slice.call(arguments);
            return invoke(method, ...args);
          };
        }
      })
    };

    window.__electronAPI.onBridgeEvent(function (event, payload) {
      window.__bridge.dispatch(event, payload);
    });

    // 前台/后台不再做「冻结」：托盘常驻之后窗口隐藏是常态，一旦冻结，进度、歌词、
    // 逐字高亮、曲目信息会停在挂起那一刻，回到前台再对齐也容易漏项（显示成旧数据）。
    // 现在只保留「回到前台对齐一次」这一件事；隐藏窗口本来就没有帧，
    // 各处的 document.hidden 判断已经覆盖了真正需要省掉绘制的场景。
    window.__bridge.on('app:visibility', function (state) {
      if (state === 'background') return;
      _onAppForeground();
    });

    // 窗口被别的窗口盖住时主进程收不到 blur/focus，但页面会变成 hidden；
    // 这里补一条，保证不管从哪条路径回到可见都会对齐一次状态。
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      _onAppForeground();
    });

    setupMediaSession();
  } else if (isTauri) {
    const tauriCore = (window.__TAURI__ && window.__TAURI__.core) || window.__TAURI_INTERNALS__;
    const tauriInvoke = tauriCore && tauriCore.invoke ? tauriCore.invoke.bind(tauriCore) : null;
    const tauriEvent = window.__TAURI__ && window.__TAURI__.event;

    window.__coverBase = (window.__CARMINIUM_MOBILE_OS__ === 'android')
      ? 'http://carminium.localhost'
      : 'carminium://localhost';

    window.pywebview = {
      api: new Proxy({}, {
        get: function (_target, method) {
          if (typeof method !== 'string') return undefined;
          return function () {
            const args = Array.prototype.slice.call(arguments);
            if (!tauriInvoke) return Promise.resolve(undefined);
            return tauriInvoke('dispatch_bridge', { method: method, args: args });
          };
        }
      })
    };

    if (tauriEvent && typeof tauriEvent.listen === 'function') {
      Promise.resolve(
        tauriEvent.listen('bridge:event', function (evt) {
          const data = evt && evt.payload;
          if (data && data.event) {
            window.__bridge.dispatch(data.event, data.payload);
          }
        })
      ).catch(function (e) {
        console.warn('[bridge] event.listen failed:', e);
      });
    }

    // Surface any fatal boot JS error on #splash so iOS testing never gets a silent blank screen
    window.addEventListener('error', function (ev) {
      var splash = document.getElementById('splash');
      if (splash && ev && ev.message) {
        var errBox = document.createElement('p');
        errBox.style.cssText = 'font-size:12px;color:#ffb4ab;margin-top:8px;padding:0 16px;word-break:break-word;text-align:center;';
        errBox.textContent = 'JS Error: ' + ev.message;
        splash.appendChild(errBox);
      }
    });

    // Zero-polling Tauri v2 Channel for native AVPlayer position ticks
    if (tauriInvoke && tauriCore && typeof tauriCore.Channel === 'function') {
      try {
        const playbackChannel = new tauriCore.Channel();
        playbackChannel.onmessage = function (msg) {
          if (!msg || msg.type !== 'tick') return;
          if (typeof msg.positionMs === 'number') {
            window.__bridge.dispatch('position_changed', msg.positionMs);
          }
          if (typeof msg.durationMs === 'number' && msg.durationMs > 0) {
            window.__bridge.dispatch('duration_changed', msg.durationMs);
          }
        };
        tauriInvoke('register_playback_channel', { channel: playbackChannel }).catch(function (e) {
          console.warn('[bridge] register_playback_channel failed:', e);
        });
      } catch (e) {
        console.warn('[bridge] Channel init failed:', e);
      }
    }

    window.__appFrozen = false;
    document.addEventListener('visibilitychange', function () {
      window.__appFrozen = !!document.hidden;
      if (!document.hidden) {
        _onAppForeground();
      }
    });
  }

  const App = window.App || {};
  window.App = App;

  App.backend = new Proxy({}, {
    get: function (_target, method) {
      if (SIGNAL_NAMES.has(method)) {
        return createSignal(method);
      }
      return function () {
        const args = Array.prototype.slice.call(arguments);
        const api = window.pywebview && window.pywebview.api;
        if (!api || typeof api[method] !== 'function') {
          console.warn('[bridge] API not ready or method missing:', method);
          return Promise.resolve(undefined);
        }
        if (args.length > 0 && typeof args[args.length - 1] === 'function') {
          const cb = args.pop();
          return api[method].apply(api, args).then(cb);
        }
        return api[method].apply(api, args);
      };
    }
  });

  window.__bridgeReady = false;

  function waitForBridge(callback, maxWait) {
    maxWait = maxWait || 10000;
    const start = Date.now();
    function check() {
      if (window.pywebview && window.pywebview.api) {
        window.__bridgeReady = true;
        callback();
      } else if (Date.now() - start < maxWait) {
        setTimeout(check, 50);
      } else {
        console.error('[bridge] Backend API not available after', maxWait, 'ms');
        var splash = document.getElementById('splash');
        if (splash) {
          splash.innerHTML =
            '<span class="material-symbols-rounded splash-icon" style="color:var(--md-error)">error</span>' +
            '<p class="splash-text">后端连接超时</p>' +
            '<p style="font-size:12px;color:var(--md-on-surface-variant);margin-top:8px">后端 API 不可用，请重启应用</p>';
        }
      }
    }
    check();
  }

  window.__waitForPywebview = waitForBridge;


  var _silenceAudio = null;
  var _silenceUnlocked = false;
  var _currentPositionMs = 0;
  var _currentDurationMs = 0;
  var _metadataReady = false;
  var _pendingPlayState = null;

  function _getSilenceAudio() {
    if (_silenceAudio) return _silenceAudio;

    var sampleRate = 8000;
    var numSamples = sampleRate;
    var buffer = new ArrayBuffer(44 + numSamples);
    var view = new DataView(buffer);

    var writeString = function (offset, str) {
      for (var i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    writeString(36, 'data');
    view.setUint32(40, numSamples, true);
    for (var i = 0; i < numSamples; i++) {
      view.setUint8(44 + i, 0x80);
    }

    var blob = new Blob([buffer], { type: 'audio/wav' });
    var url = URL.createObjectURL(blob);

    _silenceAudio = document.createElement('audio');
    _silenceAudio.src = url;
    _silenceAudio.loop = true;
    _silenceAudio.muted = true;
    _silenceAudio.volume = 0;
    _silenceAudio.style.display = 'none';
    _silenceAudio.setAttribute('aria-hidden', 'true');
    _silenceAudio.title = 'Project Carminium';
    document.body.appendChild(_silenceAudio);

    return _silenceAudio;
  }

  function _unlockSilenceAudio() {
    if (_silenceUnlocked) return;
    _silenceUnlocked = true;

    ['click', 'keydown', 'touchstart', 'pointerdown'].forEach(function (evt) {
      document.removeEventListener(evt, _unlockSilenceAudio, true);
    });

    var audio = _getSilenceAudio();
    var shouldPlay = !audio.paused ||
      navigator.mediaSession.playbackState === 'playing' ||
      _pendingPlayState === 'playing';

    audio.pause();
    audio.muted = false;
    audio.volume = 0;

    if (shouldPlay) {
      var p = audio.play();
      if (p && typeof p.then === 'function') {
        p.catch(function () {  });
      }
    }
  }

  function _applyPlayState(state) {
    var audio = _getSilenceAudio();
    if (state === 'playing') {
      var p = audio.play();
      if (p && typeof p.then === 'function') {
        p.catch(function () {  });
      }
      navigator.mediaSession.playbackState = 'playing';
      if (_currentDurationMs > 0) {
        try {
          var durSec = _currentDurationMs / 1000;
          var posSec = Math.min(_currentPositionMs, _currentDurationMs) / 1000;
          if (durSec > 0 && posSec >= 0) {
            navigator.mediaSession.setPositionState({
              duration: durSec, position: posSec, playbackRate: 1.0,
            });
          }
        } catch (e) {  }
      }
    } else {
      audio.pause();
      navigator.mediaSession.playbackState = (state === 'none') ? 'none' : 'paused';
      if (_currentDurationMs > 0) {
        try {
          var durSec = _currentDurationMs / 1000;
          var posSec = Math.min(_currentPositionMs, _currentDurationMs) / 1000;
          if (durSec > 0 && posSec >= 0) {
            navigator.mediaSession.setPositionState({
              duration: durSec, position: posSec, playbackRate: 0,
            });
          }
        } catch (e) {  }
      }
    }
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;

    document.title = 'Project Carminium';

    _getSilenceAudio();

    ['click', 'keydown', 'touchstart', 'pointerdown'].forEach(function (evt) {
      document.addEventListener(evt, _unlockSilenceAudio, true);
    });

    const actionMap = {
      'play': 'play',
      'pause': 'pause',
      'previoustrack': 'prev_track',
      'nexttrack': 'next_track',
    };
    for (const [action, method] of Object.entries(actionMap)) {
      try {
        navigator.mediaSession.setActionHandler(action, function () {
          invoke(method);
        });
      } catch (e) {  }
    }

    try {
      navigator.mediaSession.setActionHandler('seekto', function (details) {
        if (details && details.seekTime !== undefined && details.seekTime !== null) {
          invoke('seek', Math.round(details.seekTime * 1000));
        }
      });
    } catch (e) {  }

    try {
      navigator.mediaSession.setActionHandler('seekbackward', function (details) {
        var offset = ((details && details.seekOffset) || 10) * 1000;
        invoke('seek', Math.max(0, _currentPositionMs - offset));
      });
    } catch (e) {  }

    try {
      navigator.mediaSession.setActionHandler('seekforward', function (details) {
        var offset = ((details && details.seekOffset) || 10) * 1000;
        invoke('seek', Math.min(_currentDurationMs, _currentPositionMs + offset));
      });
    } catch (e) {  }

    try {
      navigator.mediaSession.setActionHandler('stop', function () {
        invoke('pause');
      });
    } catch (e) {  }


    window.__electronAPI.onSmtc('metadata', function (data) {
      try {
        _metadataReady = true;
        const metadata = {
          title: data.title || '',
          artist: data.artist || '',
          album: data.album || '',
        };
        if (data.artwork) {
          metadata.artwork = [
            { src: data.artwork, sizes: '96x96', type: 'image/jpeg' },
            { src: data.artwork, sizes: '300x300', type: 'image/jpeg' },
            { src: data.artwork, sizes: '512x512', type: 'image/jpeg' },
          ];
        }
        navigator.mediaSession.metadata = new MediaMetadata(metadata);
        if (_pendingPlayState !== null) {
          _applyPlayState(_pendingPlayState);
          _pendingPlayState = null;
        }
      } catch (e) {  }
    });

    window.__electronAPI.onSmtc('state', function (state) {
      try {
        if (!_metadataReady && state === 'playing') {
          _pendingPlayState = 'playing';
          var audio = _getSilenceAudio();
          var p = audio.play();
          if (p && typeof p.then === 'function') {
            p.catch(function () {  });
          }
          return;
        }
        _pendingPlayState = null;
        _applyPlayState(state);
      } catch (e) {  }
    });

    window.__electronAPI.onSmtc('position', function (data) {
      _currentPositionMs = data.position || 0;
      _currentDurationMs = data.duration || 0;
      try {
        const durationSec = _currentDurationMs / 1000;
        const positionSec = Math.min(_currentPositionMs, _currentDurationMs) / 1000;
        if (durationSec > 0 && positionSec >= 0) {
          navigator.mediaSession.setPositionState({
            duration: durationSec,
            position: positionSec,
            playbackRate: 1.0,
          });
        }
      } catch (e) {  }
    });

    window.__electronAPI.onSmtc('lyric_title', function (text) {
      try {
        if (navigator.mediaSession.metadata) {
          const old = navigator.mediaSession.metadata;
          navigator.mediaSession.metadata = new MediaMetadata({
            title: text,
            artist: old.artist,
            album: old.album,
            artwork: old.artwork,
          });
        }
      } catch (e) {  }
    });
  }

})();
