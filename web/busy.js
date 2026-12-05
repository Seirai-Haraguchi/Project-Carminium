'use strict';
/*
 * 全局「忙」状态聚合 + 标题栏指示。
 *
 * 来源刻意做广，覆盖「程序真的在忙」而不是只挑几个已知任务：
 *   1) 显式进度事件：库扫描 / 远端库同步 / 缓存迁移（有明确起止信号）；
 *   2) IPC 慢调用：任何 invoke 超过 400ms 未返回即算忙（批量 SQL、分析、转码、
 *      网络请求、歌词搜索……）；返回 pending 的查询追踪到对应 *_ready 事件；
 *   3) 主进程 event loop 卡顿：electron/bridge.js 的心跳兜底，覆盖没有渲染侧
 *      IPC 在等、也没有进度事件的同步重活；
 *   4) 渲染主线程卡顿：longtask / 心跳间隔（大列表重排、整库 JSON.parse 等）。
 *
 * 两段延迟 + 每段来源 260ms 的收起迟滞：短任务不该让标题栏跳一下；连续任务的
 * done→start 抖动也不会闪。文件选择对话框不算忙（在 preload 白名单里排除）。
 *
 * 显示由 title-bar 上的 .is-busy 决定（见 style.css 的 .title-bar-busy / .m3-loading）。
 */
(function () {
  var App = window.App || (window.App = {});

  var SHOW_DELAY = 320;
  var HIDE_DELAY = 420;
  var SOURCE_END_DELAY = 260;
  var PENDING_CAP_MS = 90000;
  var PENDING_SOURCES = {
    get_track_loudness: 'loudness-pending',
    get_track_quality: 'quality-pending',
  };

  var _sources = Object.create(null);
  var _pendingEnds = Object.create(null);
  var _pendingCaps = Object.create(null);
  var _count = 0;
  var _visible = false;
  var _showTimer = 0;
  var _hideTimer = 0;

  function _paint(on) {
    if (_visible === on) return;
    _visible = on;

    var bar = document.getElementById('title-bar');
    if (bar) bar.classList.toggle('is-busy', on);

    var el = document.getElementById('title-bar-busy');
    if (el) el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  function _evaluate() {
    if (_count > 0) {
      clearTimeout(_hideTimer);
      _hideTimer = 0;
      if (_visible || _showTimer) return;
      _showTimer = setTimeout(function () {
        _showTimer = 0;
        if (_count > 0) _paint(true);
      }, SHOW_DELAY);
      return;
    }

    clearTimeout(_showTimer);
    _showTimer = 0;
    if (!_visible || _hideTimer) return;
    _hideTimer = setTimeout(function () {
      _hideTimer = 0;
      if (_count === 0) _paint(false);
    }, HIDE_DELAY);
  }

  function set(source, on) {
    if (!source) return;
    var had = !!_sources[source];
    var want = !!on;
    if (had === want) return;

    if (want) {
      _sources[source] = true;
      _count++;
    } else {
      delete _sources[source];
      _count = _count > 0 ? _count - 1 : 0;
    }
    _evaluate();
  }

  function begin(source) {
    clearTimeout(_pendingEnds[source]);
    delete _pendingEnds[source];
    set(source, true);
  }

  function endAfter(source, delay) {
    if (!_sources[source]) return;
    clearTimeout(_pendingEnds[source]);
    _pendingEnds[source] = setTimeout(function () {
      delete _pendingEnds[source];
      set(source, false);
    }, delay === undefined ? SOURCE_END_DELAY : delay);
  }

  function _read(payload) {
    if (!payload) return null;
    if (typeof payload === 'string') {
      try { return JSON.parse(payload); } catch (e) { return null; }
    }
    return payload;
  }

  function _onIpcSignal(payload) {
    var s = _read(payload);
    if (!s || !s.method) return;
    var src = 'ipc:' + s.method;
    if (s.on) { begin(src); return; }

    endAfter(src);
    var pendingSource = PENDING_SOURCES[s.method];
    if (!pendingSource || !s.pending) return;

    // 查询本身很快，但主进程已经排队去做全曲扫描；等 *_ready 再收起。
    begin(pendingSource);
    clearTimeout(_pendingCaps[pendingSource]);
    _pendingCaps[pendingSource] = setTimeout(function () {
      delete _pendingCaps[pendingSource];
      endAfter(pendingSource, 0);
    }, PENDING_CAP_MS);
  }

  function _watchIpc() {
    // 两条路径：bridge.js 的主世界 dispatch + preload 跨 isolated world 的 CustomEvent。
    // 重复信号靠 source 名去重，不额外计数。
    var bridge = window.__bridge;
    if (bridge && bridge.on) bridge.on('app:busy-ipc', _onIpcSignal);
    window.addEventListener('app:busy-ipc', function (e) { _onIpcSignal(e && e.detail); });
  }

  function _watchMainThread() {
    // PerformanceObserver 覆盖长 JS 任务；setInterval 心跳兜住那些没被 longtask
    // 条目捕获的阻塞（例如同步 IPC 回调、原生桥接回访）。
    try {
      if (typeof PerformanceObserver === 'function') {
        new PerformanceObserver(function (list) {
          var worst = 0;
          var total = 0;
          list.getEntries().forEach(function (e) {
            if (e.duration > worst) worst = e.duration;
            total += e.duration;
          });
          if (worst < 240 && total < 420) return;
          begin('render-task');
          clearTimeout(_pendingEnds['render-task']);
          _pendingEnds['render-task'] = setTimeout(function () {
            delete _pendingEnds['render-task'];
            endAfter('render-task', 0);
          }, 1100);
        }).observe({ entryTypes: ['longtask'] });
      }
    } catch (e) { /* 不支持 longtask 时只用心跳 */ }

    var last = (window.performance && performance.now) ? performance.now() : Date.now();
    var now = function () { return (window.performance && performance.now) ? performance.now() : Date.now(); };
    setInterval(function () {
      var t = now();
      if (document.hidden) { last = t; return; }
      var delta = t - last;
      last = t;
      if (delta < 420) return;
      begin('render-stall');
      clearTimeout(_pendingEnds['render-stall']);
      _pendingEnds['render-stall'] = setTimeout(function () {
        delete _pendingEnds['render-stall'];
        endAfter('render-stall', 0);
      }, 900);
    }, 120);
  }

  function _watchDecode() {
    var api = window.__electronAPI;
    if (!api || typeof api.onAudioFfmpegState !== 'function') return;
    var started = Object.create(null);
    api.onAudioFfmpegState(function (channel, finished) {
      if (finished) {
        delete started[channel];
        endAfter('decode:' + channel, 0);
        return;
      }
      var at = Date.now();
      started[channel] = at;
      // 切歌时几十毫秒的解码不值得闪；只有拖长的解码才亮。
      setTimeout(function () {
        if (started[channel] === at) begin('decode:' + channel);
      }, 1200);
      setTimeout(function () {
        if (started[channel] === at) {
          delete started[channel];
          endAfter('decode:' + channel, 0);
        }
      }, 15000);
    });
  }

  function _wire() {
    var bridge = window.__bridge;

    _watchIpc();
    _watchMainThread();
    _watchDecode();

    if (!bridge || !bridge.on) return;

    // 主进程 event loop 卡顿兜底（electron/bridge.js 的 _startBusyMonitor）。
    bridge.on('app_busy', function (payload) {
      var s = _read(payload);
      if (!s) return;
      if (s.busy) begin('main-loop');
      else endAfter('main-loop', 120);
    });

    // 本地库扫描（工作线程）：phase 只有 start / scanning / done / error
    bridge.on('library_scan_status', function (payload) {
      var s = _read(payload);
      var phase = s && s.phase;
      set('scan', phase === 'start' || phase === 'scanning');
    });

    // 远端库（Subsonic / WebDAV / SMB）同步：结束信号只有 subsonic_sync_result
    bridge.on('subsonic_sync_progress', function (payload) {
      var s = _read(payload);
      if (!s) return;
      var stage = s.stage;
      if (stage === 'start' || stage === 'progress' || stage === 'playlists_done') {
        set('remote-sync', true);
      }
    });
    bridge.on('subsonic_sync_result', function () { set('remote-sync', false); });

    // 缓存目录迁移（逐个文件搬运 + 校验）
    bridge.on('cache_migrate_progress', function () { set('cache-move', true); });
    bridge.on('cache_migrate_done', function () { set('cache-move', false); });

    // pending 查询的完成信号
    bridge.on('loudness_ready', function () {
      clearTimeout(_pendingCaps['loudness-pending']);
      delete _pendingCaps['loudness-pending'];
      endAfter('loudness-pending', 0);
    });
    bridge.on('quality_ready', function () {
      clearTimeout(_pendingCaps['quality-pending']);
      delete _pendingCaps['quality-pending'];
      endAfter('quality-pending', 0);
    });
  }

  App.busy = {
    set: set,
    begin: begin,
    end: function (source) { endAfter(source, 0); },
    clear: function () {
      _sources = Object.create(null);
      _count = 0;
      for (var k in _pendingEnds) clearTimeout(_pendingEnds[k]);
      for (var j in _pendingCaps) clearTimeout(_pendingCaps[j]);
      _pendingEnds = Object.create(null);
      _pendingCaps = Object.create(null);
      _evaluate();
    },
    isBusy: function () { return _count > 0; },
    sources: function () { return Object.keys(_sources); },
  };

  _wire();
})();
