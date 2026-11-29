(function () {
  'use strict';

  // 端侧人声分离（UVR MDX-Net）。
  //
  // 只在资源足够时启用：有 WebGPU，或 CPU ≥ 8 核且内存 ≥ 8G；否则 probe() 返回 ok=false，
  // 上层回退到中置提取（实时、零依赖）。
  //
  // ORT 与分离库都放在 vendor/ 下本地加载（不走 npm/网络取 JS），但 ORT 的 wasm 运行时与
  // 模型权重仍然是首次联网下载（模型约 30MB，缓存在 CacheStorage 里）。离线、加载失败、
  // 显存/内存不足时一律 reject，让上层退回中置提取，不影响正常播放。
  //
  // 模型推理没有取消/释放接口，所以「跨曲目」串行执行；切歌时旧任务的结果直接丢弃（按序号判断），
  // 免得连着切十首还要排队跑十次。
  //
  // 单曲内部按 chunk 批处理（见 BATCH_WEBGPU）：MDX 把音轨切成 ~5.9s 的块逐块推理，
  // batch=1 时 GPU 基本是 launch-bound（每块几十个 kernel 启动，算力远没吃满），
  // 把 2 块并成一次推理通常能拿到 1.6-1.9×，代价是显存/内存里的张量翻一倍。

  var ORT_SRC = 'vendor/ort.all.min.js';
  var LIB_SRC = 'vendor/web-audio-separation.js';
  var MODEL_NAME = 'UVR_MDXNET_KARA_2';

  // 一次推理塞几个 chunk。
  // - WebGPU：2 是甜点，3 以上显存涨得快、iGPU 容易 OOM；
  // - wasm 回退：batch 只多占内存不加算力（单线程 wasm 本来就是算力上限），保持 1。
  // 可用 window.__vocalBatchSize 覆盖，方便真机上 A/B 测。
  var BATCH_WEBGPU = 2;

  // Stem 本身已经很大。播放期间由 AudioEngine 持有当前曲目，不再额外缓存
  // 已处理曲目，避免切歌或再次开启时留下整首歌的两份 PCM。
  var CACHE_MAX = 0;

  var _lib = null;
  var _libPromise = null;
  var _separator = null;
  var _forceWasm = false;
  // 批处理失败过一次（模型固定 batch=1 导出、或显存撑不住）就永久退回 1
  var _batchUnsupported = false;
  var _seq = 0;
  var _running = null;
  var _cache = new Map();

  function _loadScript(src) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement('script');
      el.src = src;
      el.onload = function () { resolve(); };
      el.onerror = function () { reject(new Error('脚本加载失败: ' + src)); };
      document.head.appendChild(el);
    });
  }

  function probe() {
    var gpu = false;
    try { gpu = !!navigator.gpu; } catch (e) { }
    var cores = navigator.hardwareConcurrency || 0;
    // deviceMemory 是 Chromium 私有字段，且上限只报 8
    var mem = navigator.deviceMemory || 0;
    return {
      ok: gpu || (cores >= 8 && mem >= 8),
      gpu: gpu,
      cores: cores,
      memoryGb: mem,
    };
  }

  function _ensureLib() {
    if (_lib) return Promise.resolve(_lib);
    if (_libPromise) return _libPromise;
    _libPromise = _loadScript(ORT_SRC).then(function () {
      // 动态 import 以文档为基准解析，vocal_separator.js 与 vendor/ 同级
      return import(new URL(LIB_SRC, document.baseURI).href);
    }).then(function (mod) {
      _lib = mod;
      return mod;
    }).catch(function (e) {
      _libPromise = null;
      throw e;
    });
    return _libPromise;
  }

  function _preferredBatch() {
    if (_batchUnsupported || _forceWasm) return 1;
    var override = Number(window.__vocalBatchSize);
    if (isFinite(override) && override >= 1) return Math.floor(override);
    return BATCH_WEBGPU;
  }

  function _makeSeparator(mod, onProgress, batchSize) {
    var sep = mod.createSeparator(MODEL_NAME, {
      common: {
        // 显式指定 stem 名后，separate() 的返回顺序固定为 [vocals, instrumental]
        // （库内部先写 secondary 再写 primary）
        secondaryStemName: 'vocals',
        primaryStemName: 'instrumental',
        outputFormat: 'wav',
        logLevel: 'warn',
        onProgress: onProgress,
      },
      mdx: {
        executionProviders: _forceWasm ? ['wasm'] : ['webgpu', 'wasm'],
        batchSize: batchSize || 1,
      },
    });
    sep.onProgress = onProgress;
    return sep;
  }

  // 跑一次推理；batch>1 出错（模型不支持动态 batch / 显存不够）就退回 1 再跑一遍。
  // 同一个 session 换个 batch 是安全的——每次 separate() 都会重新建输入张量，
  // 所以不用 dispose，省掉一次模型重建（缓存命中也要 1-2s）和显存重分配。
  function _separateOnce(mod, mediaUrl, progress) {
    function attempt(batch) {
      if (!_separator) {
        console.info('[vocal] 分离会话建立: batch=' + batch +
          ' backend=' + (_forceWasm ? 'wasm' : 'webgpu'));
        _separator = _makeSeparator(mod, progress, batch);
      } else {
        _separator.onProgress = progress;
      }
      return _separator.separate(mediaUrl, 'vocal');
    }

    var batch = _preferredBatch();
    if (batch <= 1) return attempt(1);
    return attempt(batch).catch(function (err) {
      console.warn('[vocal] batch=' + batch + ' 推理失败，退回 1:', err && err.message);
      _batchUnsupported = true;
      return attempt(1);
    });
  }

  function _remember(filePath, stems) {
    if (CACHE_MAX === 0) return;
    // Map 的插入顺序当 LRU：重复写入前先删，保证最近使用排在最后
    _cache.delete(filePath);
    _cache.set(filePath, stems);
    while (_cache.size > CACHE_MAX) {
      var oldest = _cache.keys().next().value;
      _cache.delete(oldest);
    }
  }

  function getCached(filePath) {
    if (!filePath) return null;
    return _cache.get(filePath) || null;
  }

  function clearCache() {
    _cache.clear();
  }

  function release() {
    // Invalidate in-flight and queued work immediately. Defer freeing the
    // runtime until active inference has left it, avoiding use-after-release.
    ++_seq;
    clearCache();
    var active = _running || Promise.resolve();
    var old = _separator;
    _separator = null;
    return active.catch(function () {}).then(function () {
      return old && typeof old.dispose === 'function' ? old.dispose() : undefined;
    });
  }

  function releaseRuntime() {
    var old = _separator;
    _separator = null;
    return old && typeof old.dispose === 'function' ? old.dispose() : Promise.resolve();
  }

  /**
   * 分离一首本地曲目。
   * @param {string} filePath 本地文件路径（当缓存键用）
   * @param {string} mediaUrl 可被 fetch 的完整 URL（媒体服务器的 /media/<id>）
   * @param {(url:string)=>Promise<AudioBuffer>} decode 用播放引擎的 AudioContext 解码
   * @param {(stage:string, fraction:number)=>void} onProgress
   * @returns {Promise<{vocals: AudioBuffer, instrumental: AudioBuffer}|null>} 切歌后返回 null
   */
  function separate(filePath, mediaUrl, decode, onProgress) {
    var cached = getCached(filePath);
    if (cached) return Promise.resolve(cached);

    var mySeq = ++_seq;

    function run() {
      // 排到队时已经切到别的歌：直接放弃，不浪费一次推理
      if (mySeq !== _seq) return Promise.resolve(null);

      var progress = function (stage, fraction) {
        if (mySeq !== _seq) return;
        if (onProgress) {
          // Library reports {stage, fraction}; normalize to the callback shape
          // AudioEngine consumes, while keeping compatibility with string calls.
          if (stage && typeof stage === 'object') onProgress(stage.stage, stage.fraction);
          else onProgress(stage, fraction);
        }
      };

      return _ensureLib().then(function (mod) {
        return _separateOnce(mod, mediaUrl, progress).catch(function (err) {
          // WebGPU 在部分机器上"能探测到但不能用"，这一种情况重试一次纯 wasm
          if (_forceWasm || !probe().gpu) throw err;
          _forceWasm = true;
          var failedSeparator = _separator;
          _separator = null;
          console.warn('[vocal] WebGPU 推理失败，改用 wasm 重试:', err && err.message);
          // 首次 WebGPU 会话可能已经分配了大量显存/工作区；重试前必须
          // 显式释放，不能只把 JavaScript 引用设为 null。
          var disposeFailed = failedSeparator && typeof failedSeparator.dispose === 'function'
            ? failedSeparator.dispose().catch(function (disposeErr) {
              console.warn('[vocal] WebGPU 失败会话释放失败:', disposeErr && disposeErr.message);
            }) : Promise.resolve();
          return disposeFailed.then(function () { return _ensureLib(); }).then(function (mod2) {
            return _separateOnce(mod2, mediaUrl, progress);
          });
        });
      }).then(function (urls) {
        // 排队期间又切了歌/发了新请求：放弃，不当作失败
        if (!urls) return null;
        if (urls.length < 2) throw new Error('分离结果不完整');
        if (mySeq !== _seq) return null;
        progress('writing-output', 1);
        return Promise.all([decode(urls[0]), decode(urls[1])]);
      }).then(function (buffers) {
        if (!buffers) return null;
        var stems = { vocals: buffers[0], instrumental: buffers[1] };
        _remember(filePath, stems);
        // 模型权重和 WebGPU/WASM 工作区只用于这一次离线分离。播放阶段
        // 只保留当前歌曲的 stem，立刻回收运行时，避免模型常驻数百 MB。
        return releaseRuntime().catch(function (e) {
          console.warn('[vocal] 分离运行时释放失败:', e && e.message);
        }).then(function () { return stems; });
      });
    }

    // 串行：不管上一个成功还是失败，都接着往下排
    var p = (_running || Promise.resolve()).then(run, run);
    _running = p.then(function () { }, function () { });
    return p;
  }

  window.VocalSeparator = {
    probe: probe,
    separate: separate,
    getCached: getCached,
    clearCache: clearCache,
    release: release,
  };
})();
