(function () {
  'use strict';

  function computeEqualPowerCurves(length, amplitude) {
    const amp = (typeof amplitude === 'number' && isFinite(amplitude) && amplitude >= 0)
      ? Math.min(1, amplitude)
      : 1;
    const fadeOut = new Float32Array(length);
    const fadeIn = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const progress = i / (length - 1);
      fadeOut[i] = Math.cos(progress * Math.PI / 2) * amp;
      fadeIn[i] = Math.sin(progress * Math.PI / 2) * amp;
    }
    return { fadeOut, fadeIn, amplitude: amp };
  }

  var WASH_NEUTRAL = { lowpass: 19500, highpass: 22, threshold: 0, ratio: 1.0, makeup: 1.0 };
  var WASH_OUT_DEEP = { lowpass: 1050, highpass: 190, threshold: -30, ratio: 4.5, makeup: 3.4 };
  var WASH_IN_START = { lowpass: 1500, highpass: 150, threshold: -24, ratio: 3.0, makeup: 3.1 };
  var MAX_PENDING_PCM_BYTES = 4 * 1024 * 1024;
  var MAX_PENDING_PCM_CHUNKS = 200;

  class AudioEngine {
    constructor() {

      this._ctx = null;

      this._initPromise = null;

      this._outputNode = null;

      this._nullSink = false;

      this._analyser = null;

      this._freqData = null;

      this._effectsInput = null;

      this._eqBands = null;

      this._eqBandGains = null;

      this._settingsCache = null;

      // ── 多声道空间化 ──────────────────────────────────────────────────
      // 只有多声道输入才会激活；立体声/单声道走原路径，一个字节都不多处理。
      this._spatialEnabled = false;
      this._spatialParams = {};
      this._spatialLive = [];               // 缓冲区路径上的空间化节点（要跟着 gain 一起释放）
      this._sourceFormat = {
        main: { channels: 2, layout: '' },
        next: { channels: 2, layout: '' },
      };
      this._spatialLastFormat = '';

      this._eqEnabled = false;

      this._bassBoost = null;

      this._bassEnabled = false;

      this._vbeEnabled = false;

      // 虚拟低音的 DSP 在原生引擎（carminium_audio.dll）里，渲染侧只负责把
      // 参数通过 IPC 送过去。这里保留一份镜像，用于音量/余量估算和重连后重发。
      this._vbeParams = {
        amount: 0.52,
        cutoff_hz: 120,
        harm_low_hz: 120,
        harm_high_hz: 400,
        attack_ms: 8,
        release_ms: 120,
        min_gain: 0.08,
        oversample: 2,
        adaptive: true,
        drive: 2.2,
      };

      this._compressor = null;

      this._compressorEnabled = false;

      this._vocalFilters = null;

      this._vocalEnabled = false;

      this._guitarFilters = null;

      this._guitarEnabled = false;

      this._normGain = null;

      this._normEnabled = false;

      this._normTargetLufs = -14;

      this._trackLoudness = null;

      this._normGainDb = 0;

      this._hearingProtectionEnabled = false;

      this._hearingProtectionFilter = null;

      this._safetyGainNode = null;

      // ── 播放/暂停的主音量包络 ────────────────────────────────────────
      // 挂在 limiter → 输出 worklet 之间的最后一级，只负责「按下去/放出来」这一下。
      // 源侧 gain 一律不碰：稳态仍由 _effectiveVolume() 决定，交叉淡变的自动化曲线
      // 也只跑在源侧，这里到顶永远是 1.0。
      this._fadeGain = null;
      this._fadeState = null;        // { from, to, t0, dur }
      this._fadeSuspendTimer = null;
      // 挂起的音频时钟目标时刻。窗口最小化/被遮挡时 DOMTimer 会被钳到 1Hz，
      // 所以真正的落地判定放在音频渲染回调里（_tickFadeSuspend），timer 只是前台兜底。
      this._fadeSuspendAt = null;
      this._FADE_OUT_SEC = 0.14;
      this._FADE_IN_SEC = 0.20;

      this._SAFETY_MAX_GAIN = 0.398;

      this._currentSource = null;

      this._currentGain = null;

      this._currentBuffer = null;
      this._currentFilePath = '';
      this._currentDurationMs = 0;
      this._seekOffsetMs = 0;

      this._currentStreamingNode = null;

      this._currentStreamingGain = null;

      this._streamingConsumedFrames = 0;

      this._currentStreamingEnded = false;

      this._pendingStreamingPcm = [];

      this._streamingBaselinePending = false;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;

      this._nextStreamingNode = null;

      this._nextStreamingGain = null;

      this._nextStreamingConsumedFrames = 0;

      this._nextStreamingEnded = false;

      this._pendingNextStreamingPcm = [];

      this._nextStreamingPrimed = false;

      this._nextIsStreaming = false;

      this._generation = 0;
      this._isPlaying = false;
      this._isPaused = false;

      this._sourceStartCtxTime = 0;

      this._crossfadeEnabled = false;
      this._radicalTransitions = false;
      this._crossfadeDurationMs = 5000;
      this._lastTransitionExecution = '';
      this._crossfadeTimer = null;

      this._crossfadeActive = false;

      this._currentWash = null;

      this._nextWash = null;

      // AutoMix 过渡并联的水洗湿声总线（不改变干声与 EQ 交接）。
      this._washSend = null;

      this._pendingBufferToStreamingCrossfade = false;

      this._crossfadePending = false;

      this._crossfadePendingSince = 0;

      this._tempoAdjustActive = 0;

      // 过渡前的变速预滚动：先让退出曲对齐下一首 BPM，再进入交叉淡化。
      this._tempoStretchedSource = null;

      this._tempoPreRollAdvanceMs = 0;

      this._tempoDiagLogged = false;

      this._userRate = 1.0;

      this._crossfadeOutNode = null;

      this._crossfadeInNode = null;

      this._crossfadeStartCtxTime = -1;

      this._crossfadeDurationSec = 0;

      this._gaplessScheduledSource = null;

      this._gaplessScheduledGain = null;

      this._gaplessScheduledEndTime = 0;

      this._transitionPlan = null;

      this._cachedCrossfadeCurves = null;

      this._expansionEffect = null;

      this._volume = 1.0;

      this._dllBufferLatencyMs = 0;

      this._xfadeAnchor = null;

      // ── 人声控制 ──────────────────────────────────────────────────────
      // 两种实现共用一条链路：中置提取是实时 DSP（永远可用），端侧模型分离结果
      // 覆盖上来后切到「伴奏 + 人声 stem」双源播放。模型不可用/资源不足时只保留中置提取。
      this._vocalControlEnabled = false;
      this._vocalVolume = 1;          // 0..1，1 = 原样
      this._vocalChain = null;        // 中置提取节点组（ctx 重建后要重新建）
      this._vocalStereo = true;       // 单声道素材不做中置提取（会把左右算错）
      this._vocalStems = null;        // { vocals, instrumental }（AudioBuffer）
      this._vocalAux = null;          // 模型人声轨的播放源 { source, gain }
      this._vocalTrackId = '';
      this._vocalStatus = { state: 'off', progress: 0 };
      this.onVocalStatus = null;

      this._tlInit();

      this._cache = new window.AudioBufferCache();

      this._pendingLoads = new Map();

      this.onOutput = null;
      this.onEnded = null;
      this.onPositionTick = null;
      this.onCrossfadeStart = null;
      this.onCrossfadeComplete = null;
      // 过渡被中止（seek / stop / 丢弃 next）时补发，避免上层只等到 complete 而卡在过渡态
      this.onCrossfadeCancel = null;
      this.onStreamEnded = null;
      this.onGaplessSwitch = null;

      this._positionTimer = null;

      // 加载（初始化/解码）还没落地时用户就点了播放/暂停：先记下来，
      // 等 playCurrent/playStreaming 完成后再落实，避免这次点击被吞掉。
      this._loadInFlight = false;
      this._resumeAfterLoad = false;
    }

    async _ensureInit() {
      if (this._initPromise) {
        await this._initPromise;
      } else if (!this._ctx) {
        await this.init();
      }
    }

    async init() {
      if (this._ctx) return;

      var ctxOpts = {
        sampleRate: 44100,
        latencyHint: 'playback',
      };

      if (this._nullSink) ctxOpts.sinkId = { type: 'none' };
      this._ctx = new AudioContext(ctxOpts);
      this._initPromise = (async () => {
        const workletBase = 'worklets/';
        // spatial_core 必须先进全局：两个 worklet 都直接引用 SpatialCore
        await this._ctx.audioWorklet.addModule('spatial_core.js');
        await Promise.all([
          this._ctx.audioWorklet.addModule(workletBase + 'output-capture-processor.js'),
          this._ctx.audioWorklet.addModule(workletBase + 'streaming-pcm-processor.js'),
          this._ctx.audioWorklet.addModule(workletBase + 'spatial-processor.js'),
        ]);

        this._outputNode = new AudioWorkletNode(this._ctx, 'output-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });

        this._effectsInput = this._ctx.createGain();

        this._eqBands = [];
        this._eqBandGains = new Array(16).fill(0);
        var eqFreqs = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000, 20000];
        for (var i = 0; i < eqFreqs.length; i++) {
          var filter = this._ctx.createBiquadFilter();
          if (i === 0) filter.type = 'lowshelf';
          else if (i === eqFreqs.length - 1) filter.type = 'highshelf';
          else filter.type = 'peaking';
          filter.frequency.value = eqFreqs[i];
          filter.Q.value = 1.0;
          filter.gain.value = 0;
          this._eqBands.push(filter);
        }

        this._bassBoost = this._ctx.createBiquadFilter();
        this._bassBoost.type = 'lowshelf';
        this._bassBoost.frequency.value = 80;
        this._bassBoost.gain.value = 0;

        this._vocalFilters = [];
        var vocalParams = [
          { type: 'peaking', freq: 300, Q: 1.0, gain: -3 },
          { type: 'peaking', freq: 3000, Q: 1.2, gain: 3 },
          { type: 'highshelf', freq: 8000, Q: 0.7, gain: 2 },
        ];
        for (var i = 0; i < vocalParams.length; i++) {
          var vf = this._ctx.createBiquadFilter();
          vf.type = vocalParams[i].type;
          vf.frequency.value = vocalParams[i].freq;
          vf.Q.value = vocalParams[i].Q;
          vf.gain.value = 0;
          this._vocalFilters.push(vf);
        }

        this._guitarFilters = [];
        var guitarParams = [
          { type: 'peaking', freq: 1500, Q: 1.2, gain: 3 },
          { type: 'peaking', freq: 4000, Q: 1.0, gain: 4 },
          { type: 'highshelf', freq: 6000, Q: 0.7, gain: 3 },
        ];
        for (var i = 0; i < guitarParams.length; i++) {
          var gf = this._ctx.createBiquadFilter();
          gf.type = guitarParams[i].type;
          gf.frequency.value = guitarParams[i].freq;
          gf.Q.value = guitarParams[i].Q;
          gf.gain.value = 0;
          this._guitarFilters.push(gf);
        }

        this._compressor = this._ctx.createDynamicsCompressor();
        this._compressor.threshold.value = 0;
        this._compressor.ratio.value = 1;
        this._compressor.attack.value = 0.003;
        this._compressor.release.value = 0.25;

        this._limiter = this._ctx.createDynamicsCompressor();
        this._limiter.threshold.value = -1;
        this._limiter.ratio.value = 20;
        this._limiter.attack.value = 0.001;
        this._limiter.release.value = 0.05;
        this._limiter.knee.value = 0;

        this._hearingProtectionFilter = this._ctx.createBiquadFilter();
        this._hearingProtectionFilter.type = 'highshelf';
        this._hearingProtectionFilter.frequency.value = 3500;
        this._hearingProtectionFilter.Q.value = 0.7;
        this._hearingProtectionFilter.gain.value = 0;

        this._safetyGainNode = this._ctx.createGain();
        this._safetyGainNode.gain.value = 1.0;

        this._fadeGain = this._ctx.createGain();
        this._fadeGain.gain.value = 1.0;
        this._fadeState = { from: 1, to: 1, t0: 0, dur: 0 };
        this._fadeSuspendAt = null;

        this._normGain = this._ctx.createGain();
        this._normGain.gain.value = this._normalizationLinear();
        // 人声控制插在总输入与归一化之间；关闭时是纯直通（dry=1 / wet=0）
        this._buildVocalChain();

        var prev = this._normGain;
        for (var i = 0; i < this._eqBands.length; i++) {
          prev.connect(this._eqBands[i]);
          prev = this._eqBands[i];
        }
        prev.connect(this._bassBoost);
        prev = this._bassBoost;
        for (var i = 0; i < this._vocalFilters.length; i++) {
          prev.connect(this._vocalFilters[i]);
          prev = this._vocalFilters[i];
        }
        for (var i = 0; i < this._guitarFilters.length; i++) {
          prev.connect(this._guitarFilters[i]);
          prev = this._guitarFilters[i];
        }
        prev.connect(this._compressor);
        this._compressor.connect(this._limiter);

        this._limiter.connect(this._hearingProtectionFilter);
        this._hearingProtectionFilter.connect(this._safetyGainNode);
        this._safetyGainNode.connect(this._fadeGain);
        this._fadeGain.connect(this._outputNode);

        this._outputNode.connect(this._ctx.destination);

        this._analyser = this._ctx.createAnalyser();
        this._analyser.fftSize = 512;
        this._analyser.smoothingTimeConstant = 0.2;
        this._freqData = new Uint8Array(this._analyser.frequencyBinCount);
        this._limiter.connect(this._analyser);

        var analyserSink = this._ctx.createGain();
        analyserSink.gain.value = 0;
        this._analyser.connect(analyserSink);
        analyserSink.connect(this._ctx.destination);

        this._outputNode.port.onmessage = (e) => {
          this._tickFadeSuspend();
          if (this.onOutput) this.onOutput(e.data);
        };

        if (this._settingsCache) {
          this.applyAudioSettings(this._settingsCache);
        }

        console.log('[AudioEngine] Initialized, sampleRate:', this._ctx.sampleRate);
        return { sampleRate: this._ctx.sampleRate, channels: 2 };
      })();

      return this._initPromise;
    }

    setNullSink(enabled) {
      this._nullSink = !!enabled;
    }

    // 0..100 的滑杆值 → 0..1（设置里统一是整数百分比）
    _ratio01(v) {
      var n = Number(v);
      if (!isFinite(n)) return 0;
      return Math.max(0, Math.min(1, n / 100));
    }

    releaseContext() {
      const old = this._ctx;
      const oldOutput = this._outputNode;

      this.stop();
      if (oldOutput && oldOutput.port) oldOutput.port.onmessage = null;
      this._detachGraph();

      if (!old) return Promise.resolve();
      let p;
      try { p = old.close(); } catch (e) { return Promise.resolve(); }
      if (!p || !p.then) return Promise.resolve();
      return Promise.race([
        p.catch(function () {  }),
        new Promise(function (r) { setTimeout(r, 2000); }),
      ]);
    }

    recreateContext() {
      return this.releaseContext().then(() => this.init());
    }

    _detachGraph() {
      this._ctx = null;
      this._initPromise = null;
      this._outputNode = null;
      this._analyser = null;
      this._freqData = null;
      this._effectsInput = null;
      this._normGain = null;
      this._eqBands = null;
      this._bassBoost = null;
      this._compressor = null;
      this._vocalFilters = null;
      this._guitarFilters = null;
      this._hearingProtectionFilter = null;
      this._safetyGainNode = null;
      this._fadeGain = null;
      this._fadeState = null;
      this._fadeSuspendAt = null;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      this._vocalChain = null;
      this._vocalAux = null;
      this._eqBandGains = new Array(16).fill(0);
    }

    // 主进程在解码前会告知真实声道数与布局；节点按这个数建，通道数变了就重建。
    setSourceFormat(role, channels, layout) {
      var key = role === 'next' ? 'next' : 'main';
      var ch = Math.max(1, Math.min(12, (channels | 0) || 2));
      var lay = layout || '';
      var prev = this._sourceFormat[key];
      if (prev.channels === ch && prev.layout === lay) return;
      this._sourceFormat[key] = { channels: ch, layout: lay };

      var node = key === 'main' ? this._currentStreamingNode : this._nextStreamingNode;
      // 布局也算格式的一部分：同为 6 声道但 5.1 / 5.1(side) 的角色表不同
      if (node && node.__format !== this._formatTag(key)) {
        if (key === 'main') {
          this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
          this._currentStreamingNode = null;
          this._currentStreamingGain = null;
        } else {
          this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
          this._nextStreamingNode = null;
          this._nextStreamingGain = null;
        }
      }
      if (key === 'main') {
        this._vocalStereo = ch >= 2;
        this._applyVocalRouting();
      }
      if (ch > 2) {
        var tag = key + ':' + ch + ':' + lay;
        if (tag !== this._spatialLastFormat) {
          this._spatialLastFormat = tag;
          console.log('[AudioEngine] multichannel source', key, ch + 'ch', lay || '(unknown layout)');
        }
      }
    }

    _formatTag(key) {
      var f = this._sourceFormat[key] || { channels: 2, layout: '' };
      return (f.channels || 2) + ':' + (f.layout || '');
    }

    _ensureCurrentStreamingNode() {
      if (this._currentStreamingNode && this._currentStreamingNode.__format !== this._formatTag('main')) {
        this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
        this._currentStreamingNode = null;
        this._currentStreamingGain = null;
      }
      if (this._currentStreamingNode) return;

      this._currentStreamingNode = this._createStreamingWorkletNode('current');
      this._currentStreamingGain = this._ctx.createGain();
      this._currentStreamingGain.gain.value = this._effectiveVolume();
      this._currentStreamingNode.connect(this._currentStreamingGain);
      this._currentStreamingGain.connect(this._effectsInput || this._outputNode);
    }

    _ensureNextStreamingNode(opts) {
      if (this._nextStreamingNode && this._nextStreamingNode.__format !== this._formatTag('next')) {
        this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
        this._nextStreamingNode = null;
        this._nextStreamingGain = null;
      }
      if (this._nextStreamingNode) return;
      opts = opts || {};

      this._nextStreamingNode = this._createStreamingWorkletNode('next');
      this._nextStreamingGain = this._ctx.createGain();
      this._nextStreamingGain.gain.value = 0;
      this._nextStreamingNode.connect(this._nextStreamingGain);
      this._nextStreamingGain.connect(this._effectsInput || this._outputNode);

      if (opts.paused) {
        try { this._nextStreamingNode.port.postMessage({ type: 'pause' }); } catch (_) {}
      }

      if (this._pendingNextStreamingPcm.length > 0) {
        this._nextStreamingNode.port.postMessage({ type: 'baseline' });
        for (var i = 0; i < this._pendingNextStreamingPcm.length; i++) {
          this._nextStreamingNode.port.postMessage(
            { type: 'pcm', samples: this._pendingNextStreamingPcm[i] },
            [this._pendingNextStreamingPcm[i]]
          );
        }
        this._pendingNextStreamingPcm = [];
        this._nextStreamingPrimed = true;
      }
    }

    _resumeNextStreamingWorklet() {
      if (this._nextStreamingNode) {
        try { this._nextStreamingNode.port.postMessage({ type: 'resume' }); } catch (_) {}

        try { this._nextStreamingNode.port.postMessage({ type: 'baseline' }); } catch (_) {}
        this._nextStreamingConsumedFrames = 0;
      }
    }

    _createStreamingWorkletNode(role) {
      var key = role === 'current' ? 'main' : 'next';
      var fmt = this._sourceFormat[key] || { channels: 2, layout: '' };
      var node = new AudioWorkletNode(this._ctx, 'streaming-pcm-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          channels: fmt.channels || 2,
          layout: fmt.layout || '',
          params: this._spatialParams,
          sampleRate: this._ctx.sampleRate,
        },
      });
      node.__channels = fmt.channels || 2;
      node.__format = this._formatTag(key);

      var self = this;
      node.port.onmessage = function (e) {
        var data = e.data;
        if (role === 'current') {
          if (data.type === 'ended') {
            self._currentStreamingEnded = true;

            if (node !== self._currentStreamingNode) return;

            if (!self._crossfadeActive && self.onStreamEnded) {
              self.onStreamEnded();
            }
          }
          if (data.type === 'position') {
            self._streamingConsumedFrames = data.consumedFrames;
          }

          if (data.type === 'flow_pause' || data.type === 'flow_resume') {
            if (window.__electronAPI) {
              window.__electronAPI.invoke('ffmpeg_flow_control', {
                channel: 'main', pause: data.type === 'flow_pause'
              });
            }
          }
        } else {
          if (data.type === 'ended') {
            self._nextStreamingEnded = true;
          }
          if (data.type === 'position') {
            self._nextStreamingConsumedFrames = data.consumedFrames;
          }

          if (data.type === 'flow_pause' || data.type === 'flow_resume') {
            if (window.__electronAPI) {
              window.__electronAPI.invoke('ffmpeg_flow_control', {
                channel: 'next', pause: data.type === 'flow_pause'
              });
            }
          }
        }
      };

      return node;
    }

    _disposeStreamingNode(node, gain) {
      if (node) {
        try { node.port.postMessage({ type: 'clear' }); } catch (_) {}

        try { node.port.onmessage = null; } catch (_) {}
        try { node.port.close(); } catch (_) {}
        try { node.disconnect(); } catch (_) {}
      }
      if (gain) {
        try { gain.disconnect(); } catch (_) {}
      }
    }

    async playCurrent(filePath, durationMs, seekOffsetMs, startPaused) {
      this._loadInFlight = true;
      this._resumeAfterLoad = false;
      await this._ensureInit();
      const savedPcm = this._pendingStreamingPcm;
      this.stop();
      this._pendingStreamingPcm = savedPcm;

      const gen = ++this._generation;
      this._currentFilePath = filePath;
      this._currentDurationMs = durationMs;
      this._seekOffsetMs = seekOffsetMs || 0;

      if (filePath.startsWith('http://') || filePath.startsWith('https://')) {
        this._loadInFlight = false;
        return;
      }

      const cached = this._cache.get(filePath);
      if (cached) {
        this._currentBuffer = cached;
        this._vocalStereo = cached.numberOfChannels >= 2;
        this._vocalStems = this._cachedStemsFor(filePath);
        this._applyVocalRouting();
        this._isPlaying = true;
        this._createAndStartSource(cached, seekOffsetMs || 0, gen, true);
        this._applyStartPaused(startPaused);

        this._scheduleGaplessSwitch();
        this._beginVocalSeparation();
        this._loadInFlight = false;
        return;
      }

      try {
        const audioBuffer = await this._loadAndDecode(
          filePath,
          () => this._generation === gen && this._currentFilePath === filePath
        );
        if (!audioBuffer || this._generation !== gen) return;

        this._currentBuffer = audioBuffer;
        this._vocalStereo = audioBuffer.numberOfChannels >= 2;
        this._vocalStems = this._cachedStemsFor(filePath);
        this._applyVocalRouting();
        this._cache.set(filePath, audioBuffer);
        this._isPlaying = true;
        this._createAndStartSource(audioBuffer, seekOffsetMs || 0, gen, true);
        this._applyStartPaused(startPaused);

        this._scheduleGaplessSwitch();
        this._beginVocalSeparation();
      } catch (e) {
        if (this._generation !== gen) return;
        console.error('[AudioEngine] playCurrent: load/decode failed:', filePath, e);
        this._isPlaying = false;
        if (this.onEnded) this.onEnded();
      } finally {
        this._loadInFlight = false;
      }
    }

    // startPaused 落地的唯一出口：加载期间用户点过播放，就以用户意图为准。
    _applyStartPaused(startPaused) {
      var paused = !!startPaused && !this._resumeAfterLoad;
      this._resumeAfterLoad = false;
      this._isPaused = paused;
      if (paused) {
        // 以暂停态起步：主增益先钉到 0，之后 resume() 才有 0→1 的淡入
        this._rampFade(0, 0);
        if (this._ctx) this._ctx.suspend();
      } else {
        this._startPositionTimer();
        this._resumeContext();
      }
    }

    async playStreaming(durationMs, seekOffsetMs, startPaused, format) {
      this._loadInFlight = true;
      this._resumeAfterLoad = false;
      await this._ensureInit();
      if (format && format.channels) {
        this.setSourceFormat('main', format.channels, format.layout);
      }
      const savedPcm = this._pendingStreamingPcm;
      this.stop();

      if (seekOffsetMs > 0) {
        this._pendingStreamingPcm = [];
      } else {
        this._pendingStreamingPcm = savedPcm;
      }
      const gen = ++this._generation;

      this._currentDurationMs = durationMs;
      this._seekOffsetMs = seekOffsetMs || 0;
      this._posHighWater = this._seekOffsetMs;

      this._ensureCurrentStreamingNode();
      this._currentStreamingNode.port.postMessage({ type: 'clear' });
      this._streamingConsumedFrames = 0;
      this._currentStreamingEnded = false;

      if (this._pendingStreamingPcm.length > 0) {

        this._currentStreamingNode.port.postMessage({ type: 'baseline' });
        this._streamingBaselinePending = false;
        for (var i = 0; i < this._pendingStreamingPcm.length; i++) {
          this._currentStreamingNode.port.postMessage(
            { type: 'pcm', samples: this._pendingStreamingPcm[i] },
            [this._pendingStreamingPcm[i]]
          );
        }
        this._pendingStreamingPcm = [];
      } else {

        this._streamingBaselinePending = true;
      }

      this._isPlaying = true;
      this._sourceStartCtxTime = this._ctx.currentTime;
      // 流式路径拿不到完整文件，端侧模型无从下手，只能中置提取
      this._vocalStems = null;
      this._vocalStereo = (this._sourceFormat.main.channels || 2) >= 2;
      this._applyVocalRouting();
      if (this._vocalControlEnabled) {
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
      }
      this._applyStartPaused(startPaused);
      this._loadInFlight = false;
    }

    // 建一个 N 声道进 / 立体声出的空间化节点（仅多声道缓冲用）
    _makeSpatialNode(channels, layout) {
      if (!this._ctx || !channels || channels <= 2) return null;
      try {
        var node = new AudioWorkletNode(this._ctx, 'spatial-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCountMode: 'max',
          processorOptions: {
            sampleRate: this._ctx.sampleRate,
            channels: channels,
            layout: layout || '',
            params: this._spatialParams,
          },
        });
        this._spatialLive.push(node);
        return node;
      } catch (e) {
        console.warn('[AudioEngine] spatial node create failed:', e && e.message);
        return null;
      }
    }

    // 把解码缓冲接到 deck 上；多声道时中间插空间化节点，立体声直连（零开销）
    _connectDeckSource(source, gain, buffer) {
      var nch = buffer ? buffer.numberOfChannels : 0;
      if (nch > 2 && nch <= 12) {
        var sp = this._makeSpatialNode(nch, this._sourceFormat.main.layout);
        if (sp) {
          source.connect(sp);
          sp.connect(gain);
          gain.__spatial = sp;
          return true;
        }
      }
      source.connect(gain);
      return false;
    }

    _createAndStartSource(buffer, offsetMs, generation, isMain) {
      // 模型分离就绪时主源放伴奏，人声另起一路 aux 单独控音量
      var stems = (isMain && this._vocalControlEnabled && this._vocalStems &&
        this._vocalStems.instrumental) ? this._vocalStems : null;
      var playBuffer = stems ? stems.instrumental : buffer;
      const source = new AudioBufferSourceNode(this._ctx, { buffer: playBuffer });
      const gain = this._ctx.createGain();
      gain.gain.value = this._effectiveVolume();

      this._connectDeckSource(source, gain, playBuffer);
      gain.connect(this._effectsInput || this._outputNode);

      const offsetSec = (offsetMs || 0) / 1000;
      source.start(0, offsetSec);

      if (this._userRate !== 1.0) {
        source.playbackRate.value = this._userRate;
      }

      if (isMain) {
        this._currentSource = source;
        this._currentGain = gain;
        this._sourceStartCtxTime = this._ctx.currentTime;

        this._tlSeed(this._sourceStartCtxTime, offsetMs || 0, this._userRate);
        this._xfadeAnchor = null;

        if (stems) this._startVocalAux(stems.vocals, offsetMs || 0);
      }

      source.onended = () => {
        if (this._generation !== generation) return;
        if (isMain) {
          if (this._currentSource !== source) return;

          if (this._crossfadeActive) return;

          if (this._gaplessScheduledSource) {
            this._promoteGaplessScheduled();
          } else {
            this._isPlaying = false;
            if (this.onEnded) this.onEnded();
          }
        }
      };

      return { source, gain };
    }

    setUserRate(rate) {
      rate = Math.max(0.5, Math.min(2.0, parseFloat(rate) || 1.0));
      if (this._ctx && this._currentSource && this._currentSource.playbackRate) {
        var now = this._ctx.currentTime;

        this._tlPushConst(now, rate);
        this._sourceStartCtxTime = now;
        if (this._currentBuffer) this._seekOffsetMs = this._tlPositionNow();

        var pr = this._currentSource.playbackRate;
        pr.cancelScheduledValues(now);
        pr.setValueAtTime(rate, now);

        if (this._vocalAux) this._vocalAux.source.playbackRate.value = rate;

        if (this.onPositionTick) this.onPositionTick(this.getCurrentPositionMs());
      }
      this._userRate = rate;
    }

    get userRate() { return this._userRate; }

    stop() {
      var wasCrossfading = this._crossfadeActive;
      this._fadeSuspendAt = null;      // 作废还没落地的 suspend
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      this._stopCrossfadeTimer();
      this._stopPositionTimer();
      this._stopExpansionEffect();

      this._disposeWash(this._currentWash, null);
      this._currentWash = null;
      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      this._disposeWashSend();

      this._safeStopSource(this._currentSource);
      this._safeStopSource(this._nextSource);
      this._safeDisconnect(this._currentGain);
      this._safeDisconnect(this._nextGain);

      this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
      this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);

      this._vbeInvoke('reset_vbe');

      this._stopVocalAux();
      this._vocalStems = null;

      this._pendingStreamingPcm = [];
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      this._currentSource = null;
      this._currentGain = null;
      this._currentBuffer = null;
      this._currentFilePath = '';
      this._currentDurationMs = 0;
      this._seekOffsetMs = 0;
      this._streamingConsumedFrames = 0;
      this._currentStreamingEnded = false;
      this._streamingBaselinePending = false;
      this._currentStreamingNode = null;
      this._currentStreamingGain = null;

      this._nextSource = null;
      this._nextGain = null;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;
      this._clearCrossfadeTracking();
      this._cancelGaplessSchedule();
      this._xfadeAnchor = null;
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();

      this._isPlaying = false;
      this._isPaused = false;

      this._tlInit();

      this._cache.shrinkTo(8 * 1024 * 1024);

      // 下一首从头开始时主增益必须是满的（暂停态残留的 0 会让人以为没声音）
      this._rampFade(1, 0);

      if (this._ctx && this._ctx.state === 'running') {
        this._ctx.suspend();
      }
    }

    pause() {
      if (this._isPlaying && !this._isPaused && this._ctx) {
        this._isPaused = true;
        this._stopPositionTimer();
        this._fadeOutAndSuspend();
        return;
      }
      // 还在加载（初始化/解码）时收到暂停：加载完成后再落实。
      if (this._loadInFlight) this._resumeAfterLoad = false;
    }

    // 主音量包络的当前值：按自己排的曲线算，不依赖 AudioParam.value 的读取语义。
    _fadeValueNow() {
      var st = this._fadeState;
      if (!st) return this._fadeGain ? this._fadeGain.gain.value : 1;
      if (!(st.dur > 0)) return st.to;
      var t = (this._ctx ? this._ctx.currentTime : st.t0 + st.dur) - st.t0;
      if (t >= st.dur) return st.to;
      if (t <= 0) return st.from;
      var p = t / st.dur;
      return st.from + (st.to - st.from) * (0.5 - 0.5 * Math.cos(Math.PI * p));
    }

    // 把主增益推到 target。两端斜率为 0 的余弦 S 形 —— 硬切线性淡变听感会「断」，
    // 而且 0 端点若有斜率，波形在非零处被截断就会咔哒。
    _rampFade(target, seconds) {
      if (!this._fadeGain || !this._ctx) return;
      var g = this._fadeGain.gain;
      var now = this._ctx.currentTime;
      var from = this._fadeValueNow();
      try {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
        else g.cancelScheduledValues(now);
      } catch (e) {  }

      if (!(seconds > 0) || Math.abs(from - target) < 1e-4) {
        try { g.setValueAtTime(target, now); } catch (e) { g.value = target; }
        this._fadeState = { from: target, to: target, t0: now, dur: 0 };
        return;
      }

      var steps = 16;
      for (var i = 1; i <= steps; i++) {
        var p = i / steps;
        var s = 0.5 - 0.5 * Math.cos(Math.PI * p);
        g.linearRampToValueAtTime(from + (target - from) * s, now + seconds * p);
      }
      this._fadeState = { from: from, to: target, t0: now, dur: seconds };
    }

    // 直接 suspend 是硬切（波形在非零处断掉＝咔哒），先走完 _FADE_OUT_SEC 再挂起。
    _fadeOutAndSuspend() {
      var ctx = this._ctx;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!this._fadeGain) {
        this._fadeSuspendAt = null;
        try { ctx.suspend(); } catch (e) {  }
        return;
      }
      this._rampFade(0, this._FADE_OUT_SEC);
      // 目标时刻按音频时钟记。真正落地靠 _tickFadeSuspend（音频渲染每 ~100ms 推一块 PCM
      // 驱动，最小化/被遮挡照常跑）；下面这个 timer 只在前台窗口里抢精确度。
      this._fadeSuspendAt = ctx.currentTime + this._FADE_OUT_SEC;
      var self = this;
      this._fadeSuspendTimer = setTimeout(function () {
        self._fadeSuspendTimer = null;
        self._applyFadeSuspend();
      }, this._FADE_OUT_SEC * 1000 + 24);
    }

    // 音频渲染回调驱动的落地判定：ctx.currentTime 在窗口藏起来时照常推进，
    // 而 DOMTimer 会被钳到 1Hz —— 这就是「按了暂停要等一秒才停」的根因。
    _tickFadeSuspend() {
      if (this._fadeSuspendAt === null) return;
      if (!this._ctx) return;
      // 一块 PCM 有 100ms 长，判定放在块尾，避免早挂起吃掉淡出的尾巴
      if (this._ctx.currentTime < this._fadeSuspendAt) return;
      this._applyFadeSuspend();
    }

    _applyFadeSuspend() {
      if (this._fadeSuspendAt === null) return;   // 已经落地过 / 被 resume-stop 撤单
      this._fadeSuspendAt = null;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!this._isPaused) return;
      var ctx = this._ctx;
      if (!ctx) return;
      if (ctx.state === 'running') {
        try { ctx.suspend(); } catch (e) {  }
      }
    }

    _fadeInAndResume() {
      var ctx = this._ctx;
      this._fadeSuspendAt = null;      // 撤掉还没落地的 suspend
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        try {
          var p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(function () {  });
        } catch (e) {  }
      }
      if (!this._fadeGain) return;
      // 曲线时刻按 currentTime 排，挂起期间 currentTime 是冻住的，所以先排后 resume 不会错位；
      // 淡出被打断时从当前值接上去，不会跳。
      this._rampFade(1, this._FADE_IN_SEC);
    }

    resume() {
      if (this._isPlaying && this._isPaused && this._ctx) {
        this._isPaused = false;
        this._startPositionTimer();
        this._fadeInAndResume();
        return;
      }
      if (this._loadInFlight) this._resumeAfterLoad = true;
    }

    async seek(positionMs) {
      await this._ensureInit();
      positionMs = Math.max(0, Number(positionMs) || 0);
      if (this._currentBuffer) {
        positionMs = Math.min(positionMs, this._currentBuffer.duration * 1000);
      }
      this._stopExpansionEffect();

      var liveDeck = (!this._currentBuffer && this._currentStreamingGain) ? this._currentStreamingGain : null;
      this._disposeWash(this._currentWash, liveDeck);
      this._currentWash = null;
      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      this._disposeWashSend();

      var wasCrossfading = this._crossfadeActive;
      this._stopCrossfadeTimer();
      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;
      this._clearCrossfadeTracking();
      this._cancelGaplessSchedule();
      this._xfadeAnchor = null;
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();

      this._safeStopSource(this._nextSource);
      this._safeDisconnect(this._nextGain);
      this._nextSource = null;
      this._nextGain = null;
      this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      if (!this._currentBuffer && this._currentStreamingNode) {
        this._currentStreamingNode.port.postMessage({ type: 'clear' });

        this._vbeInvoke('reset_vbe');
        this._seekOffsetMs = positionMs;
        this._posHighWater = positionMs;
        this._streamingConsumedFrames = 0;
        this._sourceStartCtxTime = this._ctx.currentTime;
        this._currentStreamingEnded = false;

        this._streamingBaselinePending = true;
        this._stopPositionTimer();
        return;
      }

      if (!this._currentBuffer) {
        return;
      }

      const wasPlaying = this._isPlaying && !this._isPaused;

      this._stopVocalAux();
      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);
      this._currentSource = null;
      this._currentGain = null;

      this._vbeInvoke('reset_vbe');

      this._seekOffsetMs = positionMs;
      const gen = ++this._generation;
      this._createAndStartSource(this._currentBuffer, positionMs, gen, true);

      // 立刻把新的时间基准推回主进程/UI，避免等待下一次 100ms 定时器
      // 时旧位置覆盖用户刚拖动的位置。
      if (this.onPositionTick) this.onPositionTick(Math.round(positionMs));

      if (wasPlaying) {
        this._resumeContext();
        this._startPositionTimer();
      }

      this._scheduleGaplessSwitch();
    }

    _effectiveVolume() {
      if (this._hearingProtectionEnabled) {
        return Math.min(this._volume, this._SAFETY_MAX_GAIN);
      }
      return this._volume;
    }

    setVolume(level) {
      this._volume = Math.max(0, Math.min(1, level));
      var effectiveVol = this._effectiveVolume();

      if (this._crossfadeActive) {
        this._rescaleActiveCrossfade(effectiveVol);
        this._cachedCrossfadeCurves = null;
        return;
      }
      if (this._currentGain) {
        this._currentGain.gain.value = effectiveVol;
      }
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.value = effectiveVol;
      }
      if (this._nextGain) {
        this._nextGain.gain.value = effectiveVol;
      }
      if (this._nextStreamingGain) {
        this._nextStreamingGain.gain.value = effectiveVol;
      }

      if (this._gaplessScheduledGain) {
        this._gaplessScheduledGain.gain.value = effectiveVol;
      }

      if (this._vocalAux) {
        this._vocalAux.gain.gain.value = this._vocalVolume * effectiveVol;
      }

      this._cachedCrossfadeCurves = null;
    }

    setNormalizationEnabled(enabled) {
      this._normEnabled = !!enabled;
      this._applyNormalizationGain(0.25);
    }

    setNormalizationTarget(lufs) {
      var v = Number(lufs);
      if (!isFinite(v) || v > -5 || v < -30) return;
      this._normTargetLufs = v;
      this._applyNormalizationGain(0.25);
    }

    setTrackLoudness(loudness) {
      if (loudness && isFinite(loudness.integratedLufs)) {
        this._trackLoudness = {
          i: Number(loudness.integratedLufs),
          peak: (typeof loudness.peakDb === 'number' && isFinite(loudness.peakDb))
            ? Number(loudness.peakDb)
            : null,
        };
      } else {
        this._trackLoudness = null;
      }

      this._applyNormalizationGain(0.45);
    }

    _normalizationLinear() {
      if (!this._normEnabled) return 1.0;
      var t = this._trackLoudness;
      if (!t || !isFinite(t.i)) return 1.0;

      var gainDb = this._normTargetLufs - t.i;
      if (t.peak !== null && isFinite(t.peak)) {
        gainDb = Math.min(gainDb, -1 - t.peak);
      }

      if (gainDb > 12) gainDb = 12;
      if (gainDb < -24) gainDb = -24;
      return Math.pow(10, gainDb / 20);
    }

    _applyNormalizationGain(rampSec) {
      var linear = this._normalizationLinear();
      this._normGainDb = linear > 0 ? 20 * Math.log(linear) / Math.LN10 : -Infinity;
      if (!this._normGain || !this._ctx) return linear;

      var g = this._normGain.gain;
      var now = this._ctx.currentTime;
      var ramp = (typeof rampSec === 'number' && rampSec > 0) ? rampSec : 0;
      try {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
        else g.cancelScheduledValues(now);
      } catch (e) {  }

      if (ramp <= 0) {
        g.value = linear;
      } else {

        g.setTargetAtTime(linear, now, ramp / 3);
      }
      return linear;
    }

    _rescaleActiveCrossfade(amplitude) {
      if (!this._ctx) return;
      var t0 = this._crossfadeStartCtxTime;
      var duration = this._crossfadeDurationSec;
      if (!(duration > 0) || !(t0 >= 0)) return;

      var now = this._ctx.currentTime;
      var elapsed = Math.max(0, Math.min(duration, now - t0));
      var progress = duration > 0 ? elapsed / duration : 1;
      var tail = Math.max(0.01, duration - elapsed);

      var full = computeEqualPowerCurves(
        Math.max(2, Math.round(duration * this._ctx.sampleRate)), amplitude
      );
      var outTail = this._subCurve(full.fadeOut, progress);
      var inTail = this._subCurve(full.fadeIn, progress);

      var outNode = this._crossfadeOutNode;
      var inNode = this._crossfadeInNode;
      try {
        if (outNode) {
          outNode.gain.cancelScheduledValues(now);
          outNode.gain.setValueCurveAtTime(outTail, now, tail);
        }
        if (inNode) {
          inNode.gain.cancelScheduledValues(now);
          inNode.gain.setValueCurveAtTime(inTail, now, tail);
        }
      } catch (e) {

        try {
          if (outNode) outNode.gain.value = amplitude;
          if (inNode) inNode.gain.value = amplitude;
        } catch (_) {}
      }
    }

    _subCurve(curve, fromProgress) {
      var n = curve.length;
      if (n < 2) return new Float32Array([curve[0] || 0, curve[0] || 0]);
      var p = Math.max(0, Math.min(1, fromProgress));
      var startIdx = Math.min(n - 2, Math.floor(p * (n - 1)));
      var out = new Float32Array(n - startIdx);
      for (var i = 0; i < out.length; i++) out[i] = curve[startIdx + i];
      return out;
    }

    async setNextInfo(filePath, durationMs, forceStreaming, nextStartOffsetMs) {
      if (this._nextFilePath && this._nextFilePath !== filePath) {
        this._transitionPlan = null;
        if (!this._crossfadeActive) this._cancelGaplessSchedule();
        this._lastTransitionExecution = '';
      }
      if (this._nextFilePath && this._nextFilePath !== filePath && !this._crossfadeActive) {
        // A failed/slow load for the new next track must not leave the old
        // decoded buffer (and its source) pinned indefinitely.
        this._safeStopSource(this._nextSource);
        this._safeDisconnect(this._nextGain);
        this._nextSource = null;
        this._nextGain = null;
        this._nextBuffer = null;
        this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
        this._nextStreamingNode = null;
        this._nextStreamingGain = null;
        this._pendingNextStreamingPcm = [];
        this._nextStreamingPrimed = false;
      }
      this._nextFilePath = filePath;
      this._nextDurationMs = durationMs;
      // 流媒体预滚必须从主进程解码器 seek，而不能在渲染侧丢弃已解码的 PCM：
      // 后者会让"入轨位置"与已建立的时间轴错开。此值由规划器/主进程确定。
      this._nextStartOffsetMs = Math.max(0, Number(nextStartOffsetMs) || 0);

      this._nextIsStreaming = forceStreaming ||
        filePath.startsWith('http://') || filePath.startsWith('https://');

      if (this._nextIsStreaming) {

        console.log('[AudioEngine] setNextInfo: streaming mode, skip buffer load:', filePath);

        if (this._ctx) {
          try {
            this._ensureNextStreamingNode({ paused: true });
          } catch (e) {
            console.warn('[AudioEngine] setNextInfo: early worklet create failed:', e.message);
          }
        }
        return;
      }

      const cached = this._cache.get(filePath);
      if (cached) {
        this._nextBuffer = cached;
        console.log('[AudioEngine] Next buffer from cache:', filePath);

        this._scheduleGaplessSwitch();

        this._checkCrossfadeTrigger();
        return;
      }

      var lastErr = null;
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          const buf = await this._loadAndDecode(
            filePath,
            () => this._nextFilePath === filePath
          );
          if (!buf || this._nextFilePath !== filePath) {
            console.log('[AudioEngine] Next file changed during load, discarding:', filePath);
            return;
          }
          this._nextBuffer = buf;

          this._cache.set(filePath, buf);
          console.log('[AudioEngine] Next buffer loaded (attempt ' + (attempt + 1) + '):', filePath,
            'duration=' + (buf ? buf.duration.toFixed(1) + 's' : 'null'));

          this._scheduleGaplessSwitch();

          this._checkCrossfadeTrigger();
          return;
        } catch (e) {
          lastErr = e;
          console.error('[AudioEngine] Next buffer load failed (attempt ' + (attempt + 1) + '):',
            filePath, e.message || e);
          if (attempt === 0) {

            await new Promise(function (r) { setTimeout(r, 2000); });

            if (this._nextFilePath !== filePath) {
              console.log('[AudioEngine] Next file changed during retry wait, aborting:', filePath);
              return;
            }
          }
        }
      }

      console.error('[AudioEngine] Next buffer load gave up after retries:', filePath,
        lastErr ? lastErr.message : 'unknown error');

      this._checkCrossfadeTrigger();
    }

    startCrossfade() {
      this._cancelGaplessSchedule();
      this._tempoPreRollAdvanceMs = 0;
      this._lastTransitionExecution = this._transitionPlan
        ? (this._transitionPlan.strategy || 'crossfade') : 'crossfade';
      this._startExpansionEffect();
      var currentIsBuffer = !!this._currentBuffer;
      var nextIsBuffer = !!this._nextBuffer;
      var nextIsStreaming = this._nextIsStreaming || this._nextStreamingNode != null;

      if (currentIsBuffer && nextIsBuffer && !nextIsStreaming) {
        this._startBufferCrossfade();
      } else if (currentIsBuffer && nextIsStreaming) {

        if (this._nextStreamingPrimed) {
          this._startBufferToStreamingCrossfade();
        } else {
          this._pendingBufferToStreamingCrossfade = true;
          console.log('[AudioEngine] Deferred crossfade: waiting for next streaming PCM');
          if (this.onCrossfadeStart) this.onCrossfadeStart();
        }
      } else if (!currentIsBuffer && nextIsStreaming) {
        this._startStreamingCrossfade();
      } else if (!currentIsBuffer && nextIsBuffer && !nextIsStreaming) {

        this._startStreamingToBufferCrossfade();
      } else {
        console.warn('[AudioEngine] startCrossfade: unsupported mode combination',
          'currentBuffer:', currentIsBuffer, 'nextBuffer:', nextIsBuffer,
          'nextStreaming:', nextIsStreaming);
      }
    }

    _startStreamingToBufferCrossfade() {
      if (!this._nextBuffer) {
        console.warn('[AudioEngine] _startStreamingToBufferCrossfade: no next buffer');
        return;
      }

      const cfMs = this._getEffectiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;

      const now = this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentStreamingGain, now, cfSec);
      var curves = this._getCrossfadeCurves(cfFrames);
      var fadeOut = curves.fadeOut;
      var fadeIn = curves.fadeIn;
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.setValueCurveAtTime(fadeOut, now, cfSec);
      }

      var nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      var nextGain = this._ctx.createGain();
      nextGain.gain.value = 0;
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);

      if (!this._attachIncomingDeck(nextGain, now, cfSec)) {
        nextGain.connect(this._effectsInput || this._outputNode);
      }

      var nextOffsetSec = 0;
      if (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0) {
        nextOffsetSec = Math.min(
          this._transitionPlan.nextStartOffsetMs / 1000,
          this._nextBuffer.duration - 0.1
        );
      }

      var tempoAdjust = this._getTempoAdjust();
      if (tempoAdjust !== 1.0) {
        nextSrc.playbackRate.value = this._userRate * tempoAdjust;
        this._tempoAdjustActive = tempoAdjust;
        console.log('[AudioEngine] Tempo adjust (crossfade):', tempoAdjust.toFixed(4),
          '(cur=' + (this._transitionPlan ? this._transitionPlan.bpmCurrent : '?') +
          ' next=' + (this._transitionPlan ? this._transitionPlan.bpmNext : '?') + ')');
      } else {
        this._tempoAdjustActive = 0;
      }

      nextSrc.start(0, nextOffsetSec);
      nextGain.gain.setValueCurveAtTime(fadeIn, now, cfSec);

      this._xfadeAnchor = {
        ctxTime: now,
        baseMs: Math.round(nextOffsetSec * 1000),
        rate: (tempoAdjust !== 1.0) ? this._userRate * tempoAdjust : this._userRate,
        streaming: false,
      };

      this._nextSource = nextSrc;
      this._nextGain = nextGain;
      this._trackCrossfade(this._currentStreamingGain, nextGain, now, cfSec);

      console.log('[AudioEngine] Streaming→Buffer crossfade start:', cfMs, 'ms');
      if (this.onCrossfadeStart) this.onCrossfadeStart();

      this._crossfadeTimer = setTimeout(() => {
        this._finishTransition();
      }, cfMs + 50);
    }

    /* 只做加速式对齐：任何需要减速的倍率都改成"目标 BPM 的二倍"（ratio / 2），
     * 并把加速上限限制在 1.8×，避免为了对齐把退出曲拉成 2 倍以上。 */
    _preferSpeedUpRatio(ratio) {
      ratio = Number(ratio);
      if (!(ratio > 0) || !isFinite(ratio)) return 0;
      if (ratio > 1) ratio /= 2;
      if (ratio < 1 / 1.8) ratio = 1 / 1.8;
      return ratio;
    }

    /* 决定退出曲尾段要对齐到哪个倍率。
     * 优先用规划器批准的变速计划；如果本次策略本身不变速（结构淡化、安全淡化、
     * 人声避让等），只要两曲 BPM 配对可信、差异又在质量上限内，也把尾段对齐，
     * 避免出现"明明 BPM 不同却完全不调"的情况。 */
    _resolvePitchMatchRatio() {
      var plan = this._transitionPlan;
      if (!plan || plan.seamless || plan.gaplessFallback) return 0;

      var planned = plan.tempoProcessor === 'soundtouch-wsola' &&
        plan.pitchPreservingRequested === true;
      var ratio = this._preferSpeedUpRatio(plan.bpmTempoAdjust);
      if (planned && ratio > 0) {
        var plannedCeiling = Number(plan.stretchQualityCeiling);
        if (!(plannedCeiling > 0)) plannedCeiling = 0.45;
        var plannedDiff = Math.abs(ratio - 1);
        if (plannedDiff < 1e-4 || plannedDiff > plannedCeiling + 1e-6) return 0;
        return ratio;
      }

      if (!plan.bpmMatchKnown) return 0;
      var confA = Number(plan.bpmConfidenceCurrent);
      var confB = Number(plan.bpmConfidenceNext);
      if (isFinite(confA) && isFinite(confB) && Math.min(confA, confB) < 0.30) return 0;

      var ceiling = Number(plan.stretchQualityCeiling);
      if (!(ceiling > 0)) ceiling = 0.45;
      ratio = this._preferSpeedUpRatio(plan.bpmMatchRatio);
      if (!(ratio > 0) || !isFinite(ratio)) return 0;
      var diff = Math.abs(ratio - 1);
      if (diff < 0.01 || diff > ceiling + 1e-6) return 0;
      return ratio;
    }

    /* 在交叉淡化开始前先把退出曲变速：等真正进入淡化时，它已经和下一首同速，
     * 而不是等到淡化那几秒里才开始"赶"。默认提前 4 小节（3–12 秒）。
     * 变速后内容位置会领先时间轴，所以把淡化触发点按比例提前/延后，
     * 保证进入淡化时退出曲刚好落在规划好的退出拍上，节拍相位不丢。 */
    _maybeStartTempoPreRoll(remainingMs, triggerMs) {
      if (this._vocalControlEnabled) return;
      if (!this._currentBuffer || !this._currentSource || !this._currentGain) return;
      if (this._tempoStretchedSource === this._currentSource) return;
      if (remainingMs <= triggerMs + 250) {
        if (!this._tempoDiagLogged) {
          this._tempoDiagLogged = true;
          console.warn('[AudioEngine] Tempo pre-roll not started: too late, ratio=' +
            (this._resolvePitchMatchRatio() || 0) + ', nextReady=' +
            this._isNextReady(true, !!this._nextIsStreaming));
        }
        return;
      }
      // 下一首还没准备好时不要提前改动当前曲速度，否则可能白改一整段。
      if (!this._isNextReady(true, !!this._nextIsStreaming)) return;

      var ratio = this._resolvePitchMatchRatio();
      if (!ratio) return;

      var plan = this._transitionPlan;
      var bpm = plan ? Number(plan.bpmCurrent) : 0;
      var barMs = bpm > 0 ? (60000 / bpm) * 4 : 2000;
      var preMs = Math.max(3000, Math.min(12000, barMs * 4));
      if (remainingMs > triggerMs + preMs) return;

      var elapsedMs = Math.max(0, remainingMs - triggerMs);
      var cfSec = this._getEffectiveCrossfadeMs() / 1000;
      if (!(cfSec > 0)) return;
      // 变慢时内容会落后时间轴；确保调整后的触发点仍大于 0，避免淡化永远不触发。
      var delayMs = elapsedMs * (ratio - 1);
      if (delayMs > Math.max(0, triggerMs - 800)) return;

      var now = this._ctx.currentTime;
      // 需要覆盖的"输出时长"是从现在到淡化结束：预滚动段 + 淡化段。
      // _tryPitchMatchedOutgoingTail 会再乘 tempo 换算成源长度。
      var coverSec = elapsedMs / 1000 + cfSec;
      if (!this._tryPitchMatchedOutgoingTail(ratio, coverSec, now)) {
        if (!this._tempoDiagLogged) {
          this._tempoDiagLogged = true;
          console.warn('[AudioEngine] Tempo pre-roll stretch failed: ratio=' + ratio.toFixed(4));
        }
        return;
      }

      // 内容领先时间轴 elapsed*(s-1) 秒；换成时间轴上的提前量就是 elapsed*(1-ratio)。
      this._tempoPreRollAdvanceMs = elapsedMs * (1 - ratio);
      console.log('[AudioEngine] Tempo pre-roll: ratio=' + ratio.toFixed(4) +
        ' pre=' + Math.round(elapsedMs) + 'ms' +
        ' advance=' + Math.round(this._tempoPreRollAdvanceMs) + 'ms');
    }

    /* 把退出曲从当前位置到淡化结束的区间做不变调变速（WSOLA）。
     * ratio = bpmCurrent / bpmNext，把退出曲整体提速 1/ratio 即可对齐。
     * 既用于淡化开始时的兜底，也用于淡化前的预滚动；只替换退出 deck 的播放源，
     * 干声增益曲线、EQ 交接和水洗总线都不动。 */
    _tryPitchMatchedOutgoingTail(ratio, cfSec, now) {
      var plan = this._transitionPlan;
      var buf = this._currentBuffer;
      var gain = this._currentGain;
      if (!buf || !gain || !(ratio > 0) || !isFinite(ratio)) return false;
      // 人声分离时主 deck 放的是伴奏 stem，这里不做拉伸，避免混入未处理的完整混音。
      if (this._vocalStems && this._vocalStems.instrumental) return false;
      var stretch = (typeof window !== 'undefined') ? window.AutoMixTimeStretch : null;
      if (!stretch || typeof stretch.stretchInterleaved !== 'function') return false;

      var tempo = 1 / ratio;
      tempo = Math.max(1, Math.min(1.8, tempo));
      if (!(Math.abs(tempo - 1) > 1e-4)) return false;

      var channels = buf.numberOfChannels;
      // 多声道走空间化 worklet，替换源会丢节点引用；这里只处理立体声。
      if (!(channels > 0) || channels > 2) return false;

      var ctx = this._ctx;
      var sr = ctx.sampleRate;
      var userRate = (this._userRate > 0) ? this._userRate : 1;
      var startSec = Math.max(0, this._tlPositionNow() / 1000);
      // 需要覆盖整个淡化时长：输出时长 = 源时长 / tempo，再按用户倍速播放。
      var srcSec = Math.min(buf.duration - startSec - 0.05,
        cfSec * userRate * tempo + 0.35);
      if (!(srcSec >= 0.25)) return false;

      var startFrame = Math.floor(startSec * sr);
      var frames = Math.max(1, Math.floor(srcSec * sr));
      var interleaved = new Float32Array(frames * channels);
      for (var c = 0; c < channels; c++) {
        var data = buf.getChannelData(c);
        var avail = Math.max(0, Math.min(frames, data.length - startFrame));
        for (var i = 0; i < avail; i++) interleaved[i * channels + c] = data[startFrame + i];
      }

      var stretched;
      try {
        stretched = stretch.stretchInterleaved(interleaved, channels, tempo);
      } catch (e) {
        console.warn('[AudioEngine] WSOLA tail stretch failed:', e && e.message);
        return false;
      }
      var outFrames = Math.floor(stretched.length / channels);
      if (!(outFrames > 0)) return false;

      var tail = ctx.createBuffer(channels, outFrames, sr);
      for (var ch = 0; ch < channels; ch++) {
        var dst = tail.getChannelData(ch);
        for (var k = 0; k < outFrames; k++) dst[k] = stretched[k * channels + ch];
      }

      var src = new AudioBufferSourceNode(ctx, { buffer: tail });
      src.playbackRate.value = userRate;
      var self = this;
      var newFade = ctx.createGain();
      newFade.gain.setValueAtTime(0.0001, now);
      newFade.gain.linearRampToValueAtTime(1, now + 0.03);
      this._connectDeckSource(src, newFade, tail);
      try { newFade.connect(gain); } catch (_) {}

      var old = this._currentSource;
      this._tempoStretchedSource = src;
      this._currentSource = src;
      if (old) {
        // The old source is intentionally replaced; drop its track-ended
        // closure so it cannot retain the previous AudioBuffer.
        try { old.onended = null; } catch (_) {}
        // 30ms 微交叉淡化，避免 WSOLA 拼接点在安静段落出现咔哒声。
        try {
          var oldFade = ctx.createGain();
          oldFade.gain.setValueAtTime(1, now);
          oldFade.gain.linearRampToValueAtTime(0.0001, now + 0.03);
          old.disconnect();
          old.connect(oldFade);
          oldFade.connect(gain);
          old.stop(now + 0.04);
          setTimeout(function () { self._safeDisconnect(oldFade); }, 250);
        } catch (_) {
          try { old.stop(now); } catch (__) {}
        }
      }
      src.start(now, 0);

      // 拉伸段覆盖的是退出曲剩余内容；替换主源后必须保留自然结束处理，
      // 否则淡化被取消时这首歌播完不会自动切下一首。
      var gen = this._generation;
      src.onended = () => {
        if (this._generation !== gen) return;
        if (this._currentSource !== src) return;
        if (this._crossfadeActive) return;
        if (this._gaplessScheduledSource) {
          this._promoteGaplessScheduled();
        } else {
          this._isPlaying = false;
          if (this.onEnded) this.onEnded();
        }
      };

      console.log('[AudioEngine] Pitch-matched outgoing tail: tempo=×' + tempo.toFixed(4),
        'src=' + Math.round(srcSec * 1000) + 'ms out=' + Math.round(outFrames / sr * 1000) + 'ms',
        'cover=' + Math.round(cfSec * 1000) + 'ms',
        'bpm=' + (plan ? plan.bpmCurrent : '?') + '→' + (plan ? plan.bpmNext : '?'),
        'strategy=' + (plan ? plan.strategy : '?'));
      return true;
    }

    _startBufferCrossfade() {
      if (!this._currentSource || !this._currentGain || !this._nextBuffer) {
        console.warn('[AudioEngine] _startBufferCrossfade: missing source or buffer');
        return;
      }

      const cfMs = this._getEffectiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;

      const now = this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentGain, now, cfSec);

      var curves = this._getCrossfadeCurves(cfFrames);
      var fadeOut = curves.fadeOut;
      var fadeIn = curves.fadeIn;

      const nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      const nextGain = this._ctx.createGain();
      nextGain.gain.value = 0;
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);

      if (!this._attachIncomingDeck(nextGain, now, cfSec)) {
        nextGain.connect(this._effectsInput || this._outputNode);
      }

      var nextOffsetSec = 0;
      if (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0) {
        nextOffsetSec = Math.min(
          this._transitionPlan.nextStartOffsetMs / 1000,
          this._nextBuffer.duration - 0.1
        );
      }

      var rawAdjust = this._transitionPlan ? this._transitionPlan.bpmTempoAdjust : 0;
      var incomingRate = this._userRate;
      // AutoMix tempo plans are pitch-preserving. Until the worker/native
      // processor is attached to this deck, never silently fall back to
      // AudioBufferSourceNode.playbackRate: that is resampling and audibly
      // shifts vocals/instruments. A neutral-rate blend is the safe fallback.
      var pitchProcessorRequested = this._transitionPlan &&
        this._transitionPlan.tempoProcessor === 'soundtouch-wsola' &&
        this._transitionPlan.pitchPreservingRequested === true;
      if (typeof rawAdjust === 'number' && isFinite(rawAdjust) && rawAdjust > 0 &&
          rawAdjust !== 1.0 && !pitchProcessorRequested) {

        var clamped = Math.max(0.80, Math.min(1.25, rawAdjust));
        var half = Math.sqrt(clamped);
        nextSrc.playbackRate.value = this._userRate * half;
        this._tempoAdjustActive = half;
        incomingRate = this._userRate * half;
        if (this._currentSource && this._currentSource.playbackRate) {
          var pr = this._currentSource.playbackRate;
          pr.cancelScheduledValues(now);
          pr.setValueAtTime(this._userRate, now);
          pr.linearRampToValueAtTime(this._userRate / half, now + cfSec * 0.85);

          this._tlPushRamp(now, this._userRate, this._userRate / half, cfSec * 0.85);
        }
        console.log('[AudioEngine] Tempo converge (crossfade): cur ×' + (1 / half).toFixed(4) +
          ' ↔ next ×' + half.toFixed(4) +
          ' (cur=' + (this._transitionPlan ? this._transitionPlan.bpmCurrent : '?') +
          ' next=' + (this._transitionPlan ? this._transitionPlan.bpmNext : '?') + ' bpm)');
      } else {
        // 不变调变速：只拉伸退出曲尾段，进入曲保持原速。
        var matchRatio = this._resolvePitchMatchRatio();
        console.log('[AudioEngine] Tempo match at fade: ratio=' + (matchRatio || 0) +
          ', preRolled=' + (this._tempoStretchedSource === this._currentSource) +
          ', buffer=' + !!this._currentBuffer);
        if (matchRatio && this._tempoStretchedSource !== this._currentSource &&
          !this._tryPitchMatchedOutgoingTail(matchRatio, cfSec, now)) {
          console.warn('[AudioEngine] Pitch-preserving stretch unavailable; keeping neutral deck rate');
        }
        if (this._userRate !== 1.0) nextSrc.playbackRate.value = this._userRate;
        this._tempoAdjustActive = 0;
      }

      nextSrc.start(0, nextOffsetSec);

      this._xfadeAnchor = {
        ctxTime: now,
        baseMs: Math.round(nextOffsetSec * 1000),
        rate: incomingRate,
        streaming: false,
      };

      this._nextSource = nextSrc;
      this._nextGain = nextGain;

      this._currentGain.gain.setValueCurveAtTime(fadeOut, now, cfSec);
      nextGain.gain.setValueCurveAtTime(fadeIn, now, cfSec);
      this._trackCrossfade(this._currentGain, nextGain, now, cfSec);

      console.log('[AudioEngine] Buffer crossfade start:', cfMs, 'ms');
      if (this.onCrossfadeStart) this.onCrossfadeStart();

      this._crossfadeTimer = setTimeout(() => {
        this._finishTransition();
      }, cfMs + 50);
    }

    _startStreamingCrossfade() {
      if (!this._currentStreamingNode) {
        console.warn('[AudioEngine] _startStreamingCrossfade: no current streaming node');
        return;
      }

      this._ensureNextStreamingNode();
      if (!this._nextStreamingNode) {
        console.warn('[AudioEngine] _startStreamingCrossfade: cannot create next streaming node');
        return;
      }

      const cfMs = this._getEffectiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;

      this._resumeNextStreamingWorklet();

      var curves = this._getCrossfadeCurves(cfFrames);
      var fadeOut = curves.fadeOut;
      var fadeIn = curves.fadeIn;

      const now = this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentStreamingGain, now, cfSec);
      this._attachIncomingDeck(this._nextStreamingGain, now, cfSec);
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.setValueCurveAtTime(fadeOut, now, cfSec);
      }

      this._nextStreamingGain.gain.setValueCurveAtTime(fadeIn, now, cfSec);
      this._trackCrossfade(this._currentStreamingGain, this._nextStreamingGain, now, cfSec);

      this._xfadeAnchor = {
        ctxTime: now,
        baseMs: this._nextStartOffsetMs || 0,
        rate: 1,
        streaming: true,
      };

      console.log('[AudioEngine] Streaming crossfade start:', cfMs, 'ms',
        'entry=' + (this._nextStartOffsetMs || 0) + 'ms');
      if (this.onCrossfadeStart) this.onCrossfadeStart();

      this._crossfadeTimer = setTimeout(() => {
        this._finishTransition();
      }, cfMs + 50);
    }

    _startBufferToStreamingCrossfade() {
      this._pendingBufferToStreamingCrossfade = false;

      this._ensureNextStreamingNode();

      const cfMs = this._getEffectiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) {
        this._finishTransition();
        return;
      }

      this._crossfadeActive = true;

      this._resumeNextStreamingWorklet();

      var curves = this._getCrossfadeCurves(cfFrames);
      var fadeOut = curves.fadeOut;
      var fadeIn = curves.fadeIn;

      const now = this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentGain, now, cfSec);
      this._attachIncomingDeck(this._nextStreamingGain, now, cfSec);
      // 下一首是流式时不能改它的速度，但退出曲仍是本地 buffer，可以照常拉伸。
      var matchRatio = this._resolvePitchMatchRatio();
      console.log('[AudioEngine] Tempo match at fade: ratio=' + (matchRatio || 0) +
        ', preRolled=' + (this._tempoStretchedSource === this._currentSource) +
        ', buffer=' + !!this._currentBuffer);
      if (matchRatio && this._tempoStretchedSource !== this._currentSource) {
        this._tryPitchMatchedOutgoingTail(matchRatio, cfSec, now);
      }

      if (this._currentGain) {
        this._currentGain.gain.setValueCurveAtTime(fadeOut, now, cfSec);
      }

      if (this._nextStreamingGain) {
        this._nextStreamingGain.gain.value = 0;
        this._nextStreamingGain.gain.setValueCurveAtTime(fadeIn, now, cfSec);
      }
      this._trackCrossfade(this._currentGain, this._nextStreamingGain, now, cfSec);

      this._xfadeAnchor = {
        ctxTime: now,
        baseMs: this._nextStartOffsetMs || 0,
        rate: 1,
        streaming: true,
      };

      console.log('[AudioEngine] Buffer→Streaming crossfade start:', cfMs, 'ms',
        'entry=' + (this._nextStartOffsetMs || 0) + 'ms');
      if (this.onCrossfadeStart) this.onCrossfadeStart();

      this._crossfadeTimer = setTimeout(() => {
        this._finishTransition();
      }, cfMs + 50);
    }

    /* ---------- EQ 交换链（AutoMix） ----------
     * 比 wash 更可控的过渡手法：A 逐步收掉低频、B 从中高频进入，在中点完成"低音交接"。
     * 不使用压缩器（wash 的压缩器会在过渡里改变动态，听感像"被压扁"）。
     */
    _createEqSwapChain(role, deckGain, eq) {
      var input = this._ctx.createGain();
      var filter = this._ctx.createBiquadFilter();
      filter.type = role === 'out' ? 'highpass' : 'lowpass';
      filter.Q.value = 0.707;
      filter.frequency.value = role === 'out' ? 22 : 19500;

      // 低频交接是独立于 filter 的第二条控制：仅靠 highpass/lowpass 无法
      // 表达"A 的低频先让出、B 的低频后进入"的非对称时序。
      var bass = this._ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 180;
      bass.gain.value = 0;
      input.connect(filter);
      filter.connect(bass);
      return {
        kind: 'eq',
        role: role,
        deckGain: deckGain || null,
        input: input,
        filter: filter,
        bass: bass,
        output: bass,
        nodes: [input, filter, bass],
        restoreTimer: null,
      };
    }

    _engageOutgoingEq(deckGain, t0, cfSec, eq) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._currentWash, deckGain);
      var chain = this._createEqSwapChain('out', deckGain, eq);
      try {
        deckGain.disconnect();
        deckGain.connect(chain.input);
        chain.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(chain, null);
        return null;
      }
      var target = Math.max(60, Math.min(900, eq.aHighpassHz || 220));
      var endAt = eq.aCurve && eq.aCurve.endAt != null ? eq.aCurve.endAt : 0.9;
      var t1 = t0 + Math.max(0.25, cfSec * Math.max(0.15, Math.min(0.95, endAt)));
      chain.filter.frequency.setValueAtTime(22, t0);
      chain.filter.frequency.exponentialRampToValueAtTime(eq.bassSwap ? Math.min(target, 90) : target, t1);
      if (eq.bassSwap) {
        chain.bass.gain.setValueAtTime(0, t0);
        chain.bass.gain.linearRampToValueAtTime(-14, t1);
      }
      this._currentWash = chain;
      return chain;
    }

    _routeIncomingEq(deckGain, t0, cfSec, eq) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._nextWash, null);
      var chain = this._createEqSwapChain('in', deckGain, eq);
      try {
        deckGain.disconnect();
        deckGain.connect(chain.input);
        chain.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(chain, null);
        return null;
      }
      var start = Math.max(300, Math.min(12000, eq.bLowpassHz || 4200));
      var settleSec = Math.max(1.2, Math.min(4.0, cfSec * 0.6));
      var startAt = eq.bCurve && eq.bCurve.startAt != null ? eq.bCurve.startAt : 0;
      var tIn = t0 + cfSec * Math.max(0, Math.min(0.9, startAt));
      var t1 = t0 + cfSec;
      chain.filter.frequency.setValueAtTime(start, t0);
      chain.filter.frequency.setValueAtTime(start, tIn);
      chain.filter.frequency.exponentialRampToValueAtTime(19500, t1 + settleSec);
      if (eq.bassSwap) {
        chain.bass.gain.setValueAtTime(-14, t0);
        chain.bass.gain.setValueAtTime(-14, tIn);
        chain.bass.gain.linearRampToValueAtTime(0, t1 + settleSec * 0.5);
      }

      var self = this;
      chain.restoreTimer = setTimeout(function () {
        chain.restoreTimer = null;
        var live = chain.deckGain &&
          (chain.deckGain === self._currentGain || chain.deckGain === self._currentStreamingGain);
        self._disposeWash(chain, live ? chain.deckGain : null);
        if (self._currentWash === chain) self._currentWash = null;
        if (self._nextWash === chain) self._nextWash = null;
      }, Math.ceil((cfSec + settleSec + 0.3) * 1000));
      this._nextWash = chain;
      return chain;
    }

    _planEq() {
      var plan = this._transitionPlan;
      if (!plan || !plan.eq || !plan.eq.enabled) return null;
      if (plan.strategy === 'hard-cut' || plan.strategy === 'fixed-crossfade') return null;
      return plan.eq;
    }

    _attachOutgoingDeck(deckGain, t0, cfSec) {
      var eq = this._planEq();
      var chain = null;
      if (eq) chain = this._engageOutgoingEq(deckGain, t0, cfSec, eq);
      // v2+ 规划器明确给出 eq:null（普通淡化/结构过渡/安全淡化）时必须走
      // deck gain 自身曲线，不能回退到旧 wash，否则声明与听感不一致。
      else if (!this._isModelPlan()) chain = this._engageOutgoingWash(deckGain, t0, cfSec);
      // AutoMix 计划在干声之外再并联一层水洗湿声；旧 wash 链本身已带滤波/压缩，不重复叠加。
      if (this._isModelPlan()) this._startWashSend(deckGain, t0, cfSec);
      return chain;
    }

    _attachIncomingDeck(deckGain, t0, cfSec) {
      var eq = this._planEq();
      if (eq) return this._routeIncomingEq(deckGain, t0, cfSec, eq);
      if (this._isModelPlan()) return null;
      return this._routeIncomingWash(deckGain, t0, cfSec);
    }

    _isModelPlan() {
      var plan = this._transitionPlan;
      return !!(plan && Number(plan.v) >= 2);
    }

    /* ---------- 过渡水洗（AutoMix 并联湿声） ----------
     * 接在出轨 deck gain 之后并联一路湿声总线，干声与 EQ 交接完全不受影响：
     * 带通 → 短卷积混响 + 短延迟回声 → 轻压缩，在交叉淡化中段推起、结束时收掉。
     * 听感上是一层被“冲淡”的尾音，而不是把整段声音压扁。
     */
    _startWashSend(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;
      if (!(cfSec >= 0.8)) return null;
      this._disposeWashSend();

      var ctx = this._ctx;
      var send = ctx.createGain();
      send.gain.value = 1;

      var highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 220;
      highpass.Q.value = 0.7;

      var lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 5800;
      lowpass.Q.value = 0.6;

      var convolver = ctx.createConvolver();
      convolver.buffer = this._makeExpansionImpulse(
        Math.max(0.9, Math.min(1.8, cfSec * 0.5)), ctx.sampleRate);

      var delay = ctx.createDelay(1.0);
      delay.delayTime.value = Math.max(0.14, Math.min(0.4, cfSec * 0.09));
      var feedback = ctx.createGain();
      feedback.gain.value = 0.22;

      var wet = ctx.createGain();
      wet.gain.value = 0.0001;
      var echo = ctx.createGain();
      echo.gain.value = 0.0001;

      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 12;
      comp.ratio.value = 2.5;
      comp.attack.value = 0.012;
      comp.release.value = 0.28;

      var nodes = [send, highpass, lowpass, convolver, delay, feedback, wet, echo, comp];
      try {
        deckGain.connect(send);
        send.connect(highpass);
        highpass.connect(lowpass);
        lowpass.connect(convolver);
        convolver.connect(wet);
        lowpass.connect(delay);
        delay.connect(echo);
        echo.connect(wet);
        delay.connect(feedback);
        feedback.connect(delay);
        wet.connect(comp);
        comp.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        for (var i = 0; i < nodes.length; i++) this._safeDisconnect(nodes[i]);
        return null;
      }

      // 长过渡按比例收敛湿声量，避免十几秒的尾音糊成一片。
      var peak = this._radicalTransitions ? 0.42 : 0.32;
      if (cfSec > 10) peak *= 10 / cfSec;
      var riseEnd = t0 + cfSec * 0.62;
      var tailEnd = t0 + cfSec + 0.35;
      // 湿声自己再扫一遍频段：越接近结束越收窄，听感像被水流冲淡。
      lowpass.frequency.setValueAtTime(9000, t0);
      lowpass.frequency.exponentialRampToValueAtTime(2200, tailEnd);
      highpass.frequency.setValueAtTime(140, t0);
      highpass.frequency.exponentialRampToValueAtTime(380, tailEnd);
      wet.gain.setValueAtTime(0.0001, t0);
      wet.gain.exponentialRampToValueAtTime(peak, riseEnd);
      wet.gain.exponentialRampToValueAtTime(0.0001, tailEnd);
      echo.gain.setValueAtTime(0.0001, t0);
      echo.gain.exponentialRampToValueAtTime(peak * 0.5, riseEnd);
      echo.gain.exponentialRampToValueAtTime(0.0001, tailEnd);

      var self = this;
      var handle = {
        nodes: nodes,
        timer: setTimeout(function () {
          self._disposeWashSendHandle(handle);
        }, Math.ceil((cfSec + 2.0) * 1000)),
      };
      this._washSend = handle;
      console.log('[AudioEngine] Transition wash send engaged:', Math.round(cfSec * 1000) + 'ms',
        'peak=' + peak.toFixed(2));
      return handle;
    }

    _disposeWashSend() {
      var handle = this._washSend;
      if (!handle) return;
      this._washSend = null;
      this._disposeWashSendHandle(handle);
    }

    _disposeWashSendHandle(handle) {
      if (!handle) return;
      if (handle.timer) {
        clearTimeout(handle.timer);
        handle.timer = null;
      }
      for (var i = 0; i < handle.nodes.length; i++) this._safeDisconnect(handle.nodes[i]);
      if (this._washSend === handle) this._washSend = null;
    }

    _createWashChain(role, deckGain) {
      var input = this._ctx.createGain();
      var highpass = this._ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.Q.value = 0.6;
      highpass.frequency.value = WASH_NEUTRAL.highpass;
      var lowpass = this._ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.Q.value = 0.55;
      lowpass.frequency.value = WASH_NEUTRAL.lowpass;
      var comp = this._ctx.createDynamicsCompressor();
      comp.knee.value = role === 'out' ? 14 : 10;

      comp.attack.value = role === 'out' ? 0.004 : 0.008;
      comp.release.value = role === 'out' ? 0.35 : 0.28;
      comp.threshold.value = WASH_NEUTRAL.threshold;
      comp.ratio.value = WASH_NEUTRAL.ratio;
      var makeup = this._ctx.createGain();
      makeup.gain.value = WASH_NEUTRAL.makeup;
      input.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(comp);
      comp.connect(makeup);
      return {
        role: role,
        deckGain: deckGain || null,
        input: input,
        highpass: highpass,
        lowpass: lowpass,
        comp: comp,
        makeup: makeup,
        output: makeup,
        restoreTimer: null,
      };
    }

    _engageOutgoingWash(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;

      this._disposeWash(this._currentWash, deckGain);
      var wash = this._createWashChain('out', deckGain);
      try {
        deckGain.disconnect();
        deckGain.connect(wash.input);
        wash.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(wash, null);
        return null;
      }
      var deepenSec = Math.max(0.35, cfSec * 0.7);
      wash.lowpass.frequency.setValueAtTime(WASH_NEUTRAL.lowpass, t0);
      wash.lowpass.frequency.exponentialRampToValueAtTime(WASH_OUT_DEEP.lowpass, t0 + deepenSec);
      wash.highpass.frequency.setValueAtTime(WASH_NEUTRAL.highpass, t0);
      wash.highpass.frequency.exponentialRampToValueAtTime(WASH_OUT_DEEP.highpass, t0 + deepenSec);
      wash.comp.threshold.setValueAtTime(WASH_NEUTRAL.threshold, t0);
      wash.comp.threshold.linearRampToValueAtTime(WASH_OUT_DEEP.threshold, t0 + deepenSec);
      wash.comp.ratio.setValueAtTime(WASH_NEUTRAL.ratio, t0);
      wash.comp.ratio.linearRampToValueAtTime(WASH_OUT_DEEP.ratio, t0 + deepenSec);
      wash.makeup.gain.setValueAtTime(WASH_NEUTRAL.makeup, t0);
      wash.makeup.gain.linearRampToValueAtTime(WASH_OUT_DEEP.makeup, t0 + deepenSec);
      this._currentWash = wash;
      return wash;
    }

    _routeIncomingWash(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._nextWash, null);
      var wash = this._createWashChain('in', deckGain);
      try {

        deckGain.disconnect();
        deckGain.connect(wash.input);
        wash.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(wash, null);
        return null;
      }

      wash.lowpass.frequency.setValueAtTime(WASH_IN_START.lowpass, t0);
      wash.highpass.frequency.setValueAtTime(WASH_IN_START.highpass, t0);
      wash.comp.threshold.setValueAtTime(WASH_IN_START.threshold, t0);
      wash.comp.ratio.setValueAtTime(WASH_IN_START.ratio, t0);
      wash.makeup.gain.setValueAtTime(WASH_IN_START.makeup, t0);

      var settleSec = Math.max(2.2, Math.min(5.0, cfSec * 0.75));
      var t1 = t0 + cfSec;
      wash.lowpass.frequency.setValueAtTime(WASH_IN_START.lowpass, t1);
      wash.lowpass.frequency.exponentialRampToValueAtTime(WASH_NEUTRAL.lowpass, t1 + settleSec);
      wash.highpass.frequency.setValueAtTime(WASH_IN_START.highpass, t1);
      wash.highpass.frequency.exponentialRampToValueAtTime(WASH_NEUTRAL.highpass, t1 + settleSec);
      wash.comp.threshold.setValueAtTime(WASH_IN_START.threshold, t1);
      wash.comp.threshold.linearRampToValueAtTime(WASH_NEUTRAL.threshold, t1 + settleSec);
      wash.comp.ratio.setValueAtTime(WASH_IN_START.ratio, t1);
      wash.comp.ratio.linearRampToValueAtTime(WASH_NEUTRAL.ratio, t1 + settleSec);
      wash.makeup.gain.setValueAtTime(WASH_IN_START.makeup, t1);
      wash.makeup.gain.linearRampToValueAtTime(WASH_NEUTRAL.makeup, t1 + settleSec);

      var self = this;
      wash.restoreTimer = setTimeout(function () {
        wash.restoreTimer = null;
        var live = wash.deckGain &&
          (wash.deckGain === self._currentGain || wash.deckGain === self._currentStreamingGain);
        self._disposeWash(wash, live ? wash.deckGain : null);
        if (self._currentWash === wash) self._currentWash = null;
        if (self._nextWash === wash) self._nextWash = null;
      }, Math.ceil((cfSec + settleSec + 0.3) * 1000));
      this._nextWash = wash;
      return wash;
    }

    _disposeWash(wash, liveDeckGain) {
      if (!wash) return;
      if (wash.restoreTimer) {
        clearTimeout(wash.restoreTimer);
        wash.restoreTimer = null;
      }
      if (liveDeckGain) {
        try { liveDeckGain.disconnect(); } catch (_) {}
        try { liveDeckGain.connect(this._effectsInput || this._outputNode); } catch (_) {}
      }
      var nodes = wash.nodes || [wash.input, wash.highpass, wash.lowpass, wash.comp, wash.makeup];
      for (var i = 0; i < nodes.length; i++) this._safeDisconnect(nodes[i]);
    }

    _finishTransition() {
      this._stopExpansionEffect();
      this._crossfadeActive = false;
      this._crossfadeTimer = null;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;

      this._clearCrossfadeTracking();

      this._disposeWash(this._currentWash, null);
      this._currentWash = this._nextWash;
      this._nextWash = null;

      var hadNextStreaming = !!this._nextStreamingNode;
      var hadNextBuffer = !!this._nextSource || !!this._nextBuffer;

      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);
      this._currentSource = null;
      this._currentGain = null;
      this._currentBuffer = null;
      this._tempoStretchedSource = null;

      if (this._currentStreamingNode) {
        this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
        this._currentStreamingNode = null;
        this._currentStreamingGain = null;
      }

      if (hadNextStreaming) {
        this._promoteNextStreamingToCurrent();
      } else if (hadNextBuffer) {

        this._currentSource = this._nextSource;
        this._currentGain = this._nextGain;
        this._currentBuffer = this._nextBuffer;

        this._sourceStartCtxTime = (this._xfadeAnchor && this._xfadeAnchor.ctxTime != null)
          ? this._xfadeAnchor.ctxTime
          : this._ctx.currentTime;

        if (this._currentGain) {
          try {
            this._currentGain.gain.cancelScheduledValues(this._ctx.currentTime);
          } catch (_) {}
          this._currentGain.gain.value = this._effectiveVolume();
        }
      }

      var cfMs = this._getEffectiveCrossfadeMs();
      var nextOffset = (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0)
        ? this._transitionPlan.nextStartOffsetMs : 0;
      var tempoAdj = this._tempoAdjustActive;
      var anchor = this._xfadeAnchor;
      this._xfadeAnchor = null;

      if (hadNextStreaming) {

        this._seekOffsetMs = anchor ? anchor.baseMs : nextOffset;
        this._tlSeed(this._ctx.currentTime, this._seekOffsetMs, 1);
      } else if (hadNextBuffer) {

        var anchorT, anchorBase, anchorRate;
        if (anchor) {
          anchorT = anchor.ctxTime;
          anchorBase = anchor.baseMs;
          anchorRate = anchor.rate > 0 ? anchor.rate : this._userRate;
        } else {

          anchorRate = this._userRate;
          anchorBase = nextOffset + Math.round(cfMs * anchorRate);
          anchorT = this._ctx.currentTime;
        }
        this._seekOffsetMs = anchorBase;
        this._tlSeed(anchorT, anchorBase, anchorRate);
      } else {

        this._seekOffsetMs = cfMs;
      }

      this._currentDurationMs = this._nextDurationMs;
      this._currentFilePath = this._nextFilePath;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      var transitionPlan = this._transitionPlan;
      var tempoRampMs = transitionPlan && transitionPlan.tempoRampMs > 0
        ? transitionPlan.tempoRampMs : 3000;

      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;

      if (tempoAdj > 0 && tempoAdj !== 1.0 && this._currentSource && this._currentSource.playbackRate) {
        var rampSec = Math.max(1.8, Math.min(4.0, tempoRampMs / 1000));
        var pr = this._currentSource.playbackRate;
        var rampStart = this._ctx.currentTime;
        pr.cancelScheduledValues(rampStart);
        pr.setValueAtTime(this._userRate * tempoAdj, rampStart);
        pr.linearRampToValueAtTime(this._userRate, rampStart + rampSec);
        if (hadNextBuffer) {
          this._tlPushRamp(rampStart, this._userRate * tempoAdj, this._userRate, rampSec);
        }
        console.log('[AudioEngine] Tempo ramp-back:', tempoAdj.toFixed(4), '→ user rate over', rampSec, 's');
      }
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;

      console.log('[AudioEngine] Crossfade complete, seekOffset:', this._seekOffsetMs,
        'pos:', Math.round(this.getCurrentPositionMs()));
      if (this.onCrossfadeComplete) this.onCrossfadeComplete(this.getCurrentPositionMs());
    }

    _promoteNextStreamingToCurrent() {
      this._currentStreamingNode = this._nextStreamingNode;
      this._currentStreamingGain = this._nextStreamingGain;
      // 节点连同它自己的声道数一起交接，格式记录必须跟着走，否则下一次
      // set_source_format 会拿错的通道数去判断要不要重建节点。
      this._sourceFormat.main = this._sourceFormat.next;
      this._streamingConsumedFrames = this._nextStreamingConsumedFrames;
      this._currentStreamingEnded = this._nextStreamingEnded;
      this._sourceStartCtxTime = this._ctx.currentTime;

      if (this._currentStreamingNode) {
        try { this._currentStreamingNode.port.postMessage({ type: 'resume' }); } catch (_) {}
      }

      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.cancelScheduledValues(this._ctx.currentTime);
        this._currentStreamingGain.gain.value = this._effectiveVolume();
      }

      var self = this;
      var node = this._currentStreamingNode;
      this._currentStreamingNode.port.onmessage = function (e) {
        var data = e.data;
        if (data.type === 'ended') {
          self._currentStreamingEnded = true;

          if (node !== self._currentStreamingNode) return;
          if (!self._crossfadeActive && self.onStreamEnded) {
            self.onStreamEnded();
          }
        }
        if (data.type === 'position') {
          self._streamingConsumedFrames = data.consumedFrames;
        }

        if (data.type === 'flow_pause' || data.type === 'flow_resume') {
          if (window.__electronAPI) {
            window.__electronAPI.invoke('ffmpeg_flow_control', {
              channel: 'main', pause: data.type === 'flow_pause'
            });
          }
        }
      };

      console.log('[AudioEngine] Promoted next streaming → current, consumedFrames:',
        this._streamingConsumedFrames);
    }

    _autoGaplessEligible() {
      var plan = this._transitionPlan;
      // 人声控制开着时不预排下一首：预排源直接连总输入，会绕过人声 stem 图
      if (this._vocalControlEnabled) return false;
      return !!(plan && (plan.seamless || plan.gaplessFallback) && this._crossfadeEnabled &&
        this._currentBuffer && this._nextBuffer && !this._nextIsStreaming &&
        Math.abs((this._userRate || 1) - 1) < 1e-6 &&
        !this._crossfadeActive && !this._pendingBufferToStreamingCrossfade &&
        this._isPlaying && !this._isPaused);
    }

    _scheduleGaplessSwitch() {
      if (!this._autoGaplessEligible()) return;
      if (this._gaplessScheduledSource) return;

      var posMs = this._tlPositionNow();
      var gRate = (this._userRate > 0) ? this._userRate : 1;
      var remainingSec = (this._currentBuffer.duration * 1000 - posMs) / (1000 * gRate);
      if (remainingSec <= 0.1) return;

      var endTime = this._ctx.currentTime + remainingSec;
      if (endTime <= this._ctx.currentTime + 0.05) return;

      var nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      var nextGain = this._ctx.createGain();
      nextGain.gain.value = this._effectiveVolume();
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);
      nextGain.connect(this._effectsInput || this._outputNode);

      nextSrc.start(endTime, 0);

      this._gaplessScheduledSource = nextSrc;
      this._gaplessScheduledGain = nextGain;
      this._gaplessScheduledEndTime = endTime;
      this._lastTransitionExecution =
        (this._transitionPlan && this._transitionPlan.seamless) ? 'seamless' : 'gapless';

      console.log('[AudioEngine] AutoMix ' +
        (this._transitionPlan.seamless ? 'seamless' : 'gapless') + ' scheduled: next starts in',
        Math.round((endTime - this._ctx.currentTime) * 1000) + 'ms');
    }

    _cancelGaplessSchedule() {
      if (this._gaplessScheduledSource) {
        this._safeStopSource(this._gaplessScheduledSource);
        this._gaplessScheduledSource = null;
      }
      if (this._gaplessScheduledGain) {
        this._safeDisconnect(this._gaplessScheduledGain);
        this._gaplessScheduledGain = null;
      }
      this._gaplessScheduledEndTime = 0;
    }

    _promoteGaplessScheduled() {
      if (!this._gaplessScheduledSource) return;

      if (this._currentSource) {
        this._safeStopSource(this._currentSource);
      }
      if (this._currentGain) {
        this._safeDisconnect(this._currentGain);
      }

      this._currentSource = this._gaplessScheduledSource;
      this._currentGain = this._gaplessScheduledGain;
      this._currentBuffer = this._nextBuffer;
      this._sourceStartCtxTime = this._gaplessScheduledEndTime;
      this._seekOffsetMs = 0;

      this._tlSeed(this._gaplessScheduledEndTime, 0, this._userRate);

      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;

      var source = this._currentSource;
      var gen = this._generation;
      var self = this;

      this._gaplessScheduledSource = null;
      this._gaplessScheduledGain = null;
      this._gaplessScheduledEndTime = 0;
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      source.onended = function () {
        if (self._generation !== gen) return;
        if (self._currentSource !== source) return;
        if (self._gaplessScheduledSource) {
          self._promoteGaplessScheduled();
        } else {
          self._isPlaying = false;
          if (self.onEnded) self.onEnded();
        }
      };

      console.log('[AudioEngine] AutoMix gapless switch (pre-scheduled buffer)');

      var cb = this.onGaplessSwitch;
      if (cb) {
        setTimeout(function () { cb(); }, 0);
      }
    }

    switchToNext() {
      var nextIsBuffer = !!this._nextBuffer && !this._nextIsStreaming;
      var nextIsStreaming = this._nextIsStreaming || this._nextStreamingNode != null;

      if (nextIsBuffer) {
        return this._switchToNextBuffer();
      } else if (nextIsStreaming) {
        return this._switchToNextStreaming();
      }
      return false;
    }

    _switchToNextBuffer() {
      if (!this._nextBuffer) return false;

      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);

      const gen = ++this._generation;
      this._currentBuffer = this._nextBuffer;
      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;
      this._seekOffsetMs = 0;

      this._createAndStartSource(this._currentBuffer, 0, gen, true);

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      console.log('[AudioEngine] AutoMix direct switch (buffer)');
      if (this.onGaplessSwitch) this.onGaplessSwitch();
      return true;
    }

    _switchToNextStreaming() {
      if (!this._nextStreamingNode) {

        console.warn('[AudioEngine] AutoMix direct switch (streaming): next node not ready');
        return false;
      }

      this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
      this._currentStreamingNode = null;
      this._currentStreamingGain = null;
      this._currentBuffer = null;

      this._promoteNextStreamingToCurrent();

      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;
      this._seekOffsetMs = this._nextStartOffsetMs || 0;

      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      console.log('[AudioEngine] AutoMix direct switch (streaming)');
      if (this.onGaplessSwitch) this.onGaplessSwitch();
      return true;
    }

    /* ================= 播放时间轴（进度的唯一真相源） =================
     * 位置 = 锚点位置 + ∫播放速率 dt（对 AudioContext 渲染时钟积分）。
     *
     * 🔴 两条铁律（违反就会让"前端进度慢于实际播放"，且是整首歌永久的偏移）：
     * 1. 锚点时刻必须是**排定的音频时钟时刻**，绝不能用 setTimeout 的触发时刻。
     *    定时器只会晚不会早——交叉淡变期间渲染线程正忙于 wash 链/动画/歌词，
     *    晚 50~500ms 是常态；拿触发时刻当锚点＝整首歌进度永久往后推那么多。
     * 2. playbackRate 变化必须**积分**。过渡的 tempo 收敛/回正是斜坡，
     *    用"已过时间 × 当前速率"会在减速阶段算出"进度倒退 + 永久落后"。
     */
    _tlInit() {
      this._tlCursor = 0;
      this._tlPos = 0;
      this._posHighWater = 0;
      this._tlSegs = [{ t0: 0, t1: Infinity, r0: 1, r1: 1 }];
    }

    _tlSeed(ctxTime, posMs, rate) {
      rate = (rate > 0 && isFinite(rate)) ? rate : 1;
      this._tlCursor = ctxTime;
      this._tlPos = posMs;
      this._posHighWater = posMs;
      this._tlSegs = [{ t0: ctxTime, t1: Infinity, r0: rate, r1: rate }];
    }

    _tlRateIn(seg, t) {
      if (!(seg.t1 > seg.t0)) return seg.r1;
      var f = (t - seg.t0) / (seg.t1 - seg.t0);
      if (f < 0) f = 0; else if (f > 1) f = 1;
      return seg.r0 + (seg.r1 - seg.r0) * f;
    }

    _tlFlush(now) {
      if (now <= this._tlCursor) return;
      var t = this._tlCursor;
      var guard = 0;
      while (t < now - 1e-6 && guard++ < 64) {
        var seg = this._tlSegs[0];
        if (!seg) {
          seg = { t0: t, t1: Infinity, r0: 1, r1: 1 };
          this._tlSegs.push(seg);
        }
        var t1 = Math.min(now, seg.t1);
        var rA = this._tlRateIn(seg, t);
        var rB = this._tlRateIn(seg, t1);

        this._tlPos += (t1 - t) * (rA + rB) * 500;
        t = t1;
        if (t1 >= seg.t1) this._tlSegs.shift();
        else break;
      }
      this._tlCursor = now;
    }

    _tlPushConst(ctxTime, rate) {
      this._tlFlush(ctxTime);
      this._tlSegs.length = 0;
      var r = (rate > 0 && isFinite(rate)) ? rate : 1;
      this._tlSegs.push({ t0: ctxTime, t1: Infinity, r0: r, r1: r });
    }

    _tlPushRamp(ctxTime, fromRate, toRate, durSec) {
      if (!(durSec > 0.01)) {
        this._tlPushConst(ctxTime, toRate);
        return;
      }
      this._tlFlush(ctxTime);
      var last = this._tlSegs[this._tlSegs.length - 1];
      if (last && last.t1 > ctxTime) last.t1 = ctxTime;
      var end = ctxTime + durSec;
      this._tlSegs.push({ t0: ctxTime, t1: end, r0: fromRate, r1: toRate });
      this._tlSegs.push({ t0: end, t1: Infinity, r0: toRate, r1: toRate });
    }

    _tlPositionNow() {
      this._tlFlush(this._ctx ? this._ctx.currentTime : 0);
      return this._tlPos;
    }

    _currentLatencyMs() {
      var total = this._dllBufferLatencyMs + 100;
      if (this._ctx && this._ctx.outputLatency) {
        total += Math.round(this._ctx.outputLatency * 1000);
      } else if (this._ctx && this._ctx.baseLatency) {
        total += Math.round(this._ctx.baseLatency * 1000);
      }
      // 上限保护：设备被暂停/独占失败时 outputLatency 会飙到秒级，
      // 全量扣掉会让 UI 进度"冻住"，并且让 AutoMix 的触发点被无限推迟
      // （getCurrentPositionMs 是所有触发判断的唯一输入）。
      if (total > 800) {
        if (!this._latencyClampWarned) {
          this._latencyClampWarned = true;
          console.warn('[AudioEngine] latency compensation clamped:', total, 'ms → 800ms');
        }
        total = 800;
      }
      return Math.max(0, total);
    }

    getCurrentPositionMs() {
      if (!this._isPlaying) return this._seekOffsetMs;

      var latency = this._currentLatencyMs();
      var pos = -1;

      if (!this._currentBuffer && this._currentStreamingNode) {
        var elapsedMs = (this._streamingConsumedFrames / this._ctx.sampleRate) * 1000;
        pos = this._seekOffsetMs + elapsedMs - latency;
      } else if (this._ctx) {
        pos = this._tlPositionNow() - latency;
      } else {
        return this._seekOffsetMs;
      }

      if (!(pos >= 0)) pos = 0;

      if (pos > this._posHighWater || pos < this._posHighWater - 400) {
        this._posHighWater = pos;
      }
      return this._posHighWater;
    }

    getPlaybackSnapshot() {
      return {
        positionMs: Math.round(this.getCurrentPositionMs()),
        durationMs: this._currentDurationMs || 0,
        rate: this._userRate,
        playing: this._isPlaying,
        paused: this._isPaused,
        crossfading: this._crossfadeActive,
        sourceKind: this._currentBuffer ? 'buffer'
          : (this._currentStreamingNode ? 'streaming' : 'none'),
        latencyMs: Math.round(this._currentLatencyMs()),
        streamingConsumedFrames: this._streamingConsumedFrames,
        anchoredAt: this._tlCursor,
        planStrategy: this._transitionPlan ? this._transitionPlan.strategy : '',
        executionMode: this._lastTransitionExecution || '',
        planExitMs: this._transitionPlan ? this._transitionPlan.exitMs : -1,
        planRatio: this._transitionPlan ? this._transitionPlan.ratio : 1,
      };
    }

    setDllBufferLatency(ms) {
      this._dllBufferLatencyMs = ms || 0;
    }

    // 信号进输出链路 → 听众耳朵的实际延迟（进度条/歌词已经按它扣过）。
    // 视觉律动要对齐"听到的声音"时也用它（now_playing 的 _beatCompensationMs）。
    getOutputLatencyMs() {
      try { return this._currentLatencyMs(); } catch (e) { return 0; }
    }

    setCrossfadeEnabled(enabled) {
      this._crossfadeEnabled = !!enabled;
      if (!this._crossfadeEnabled) {
        this._cancelGaplessSchedule();
        this._transitionPlan = null;
        this._lastTransitionExecution = '';
      } else if (this._autoGaplessEligible()) {
        this._scheduleGaplessSwitch();
      }
    }
    setRadicalTransitionsEnabled(enabled) { this._radicalTransitions = !!enabled; }
    setCrossfadeDuration(ms) { this._crossfadeDurationMs = ms; this._cachedCrossfadeCurves = null; }
    setEqEnabled(enabled) {
      this._eqEnabled = !!enabled;
      if (!this._eqBands) return;
      for (var i = 0; i < this._eqBands.length; i++) {
        this._eqBands[i].gain.value = enabled ? (this._eqBandGains[i] || 0) : 0;
      }
      this._updateEffectsGain();
    }

    setEqBand(index, gainDb) {
      if (!this._eqBands || index < 0 || index >= this._eqBands.length) return;
      this._eqBandGains[index] = gainDb;
      if (this._eqEnabled) {
        this._eqBands[index].gain.value = gainDb;
      }
      this._updateEffectsGain();
    }

    applyAudioSettings(settings) {
      this._settingsCache = settings;
      if (!this._eqBands) return;

      var bands = settings.eq_bands;
      if (Array.isArray(bands)) {
        for (var i = 0; i < bands.length && i < this._eqBandGains.length; i++) {
          this._eqBandGains[i] = bands[i] || 0;
        }
      }

      this._eqEnabled = !!settings.eq_enabled;
      for (var i = 0; i < this._eqBands.length; i++) {
        this._eqBands[i].gain.value = this._eqEnabled ? (this._eqBandGains[i] || 0) : 0;
      }

      this._bassEnabled = !!settings.dynamic_bass;
      if (this._bassBoost) this._bassBoost.gain.value = this._bassEnabled ? 6 : 0;

      this._compressorEnabled = !!settings.compressor_enabled;
      if (this._compressor) {
        if (this._compressorEnabled) {
          this._compressor.threshold.value = -10;
          this._compressor.ratio.value = 4;
        } else {
          this._compressor.threshold.value = 0;
          this._compressor.ratio.value = 1;
        }
      }

      this._vocalEnabled = !!settings.vocal_enhance;
      this._applyVocalFilters();

      this._guitarEnabled = !!settings.guitar_friendly;
      this._applyGuitarFilters();

      // 多声道空间化：只有空间化开关 + 各滑杆，全部推给正在跑的空间化节点
      var sp = this._spatialParams;
      sp.enabled = !!settings.spatial_audio;
      this._spatialEnabled = sp.enabled;
      if (settings.spatial_intensity !== undefined)
        sp.intensity = this._ratio01(settings.spatial_intensity);
      if (settings.spatial_externalization !== undefined)
        sp.externalization = this._ratio01(settings.spatial_externalization);
      if (settings.spatial_width !== undefined) {
        var w = Number(settings.spatial_width);
        if (isFinite(w)) sp.width = Math.max(0.5, Math.min(1.5, w / 100));
      }
      if (settings.spatial_depth !== undefined)
        sp.depth = this._ratio01(settings.spatial_depth);
      if (settings.spatial_room !== undefined)
        sp.room = this._ratio01(settings.spatial_room);
      if (settings.spatial_reflections !== undefined)
        sp.reflections = this._ratio01(settings.spatial_reflections);
      if (settings.spatial_tail !== undefined)
        sp.tail = this._ratio01(settings.spatial_tail);
      this._pushSpatialParams();

      this._vbeEnabled = !!settings.vbe_enabled;
      // vbe_amount 是新参数（0..100 百分比）；老配置里只有 vbe_harm（0..1），继续兼容。
      if (settings.vbe_amount !== undefined) {
        var amt = Number(settings.vbe_amount);
        if (isFinite(amt)) this._vbeParams.amount = Math.max(0, Math.min(1, amt / 100));
      } else if (settings.vbe_harm !== undefined) {
        this._vbeParams.amount = Math.max(0, Math.min(1, Number(settings.vbe_harm)));
      }
      if (settings.vbe_cutoff !== undefined) this._vbeParams.cutoff_hz = Number(settings.vbe_cutoff);
      if (settings.vbe_harm_low !== undefined) this._vbeParams.harm_low_hz = Number(settings.vbe_harm_low);
      if (settings.vbe_harm_high !== undefined) this._vbeParams.harm_high_hz = Number(settings.vbe_harm_high);
      if (settings.vbe_attack !== undefined) this._vbeParams.attack_ms = Number(settings.vbe_attack);
      if (settings.vbe_release !== undefined) this._vbeParams.release_ms = Number(settings.vbe_release);
      if (settings.vbe_min_gain !== undefined) this._vbeParams.min_gain = Number(settings.vbe_min_gain);
      if (settings.vbe_oversample !== undefined) this._vbeParams.oversample = Number(settings.vbe_oversample);
      if (settings.vbe_adaptive !== undefined) this._vbeParams.adaptive = !!settings.vbe_adaptive;
      if (settings.vbe_drive !== undefined) this._vbeParams.drive = Number(settings.vbe_drive);
      this._sendVbeParams();

      this._normEnabled = !!settings.volume_normalization;
      if (settings.volume_normalization_target !== undefined) {
        var lufs = Number(settings.volume_normalization_target);
        if (isFinite(lufs) && lufs <= -5 && lufs >= -30) this._normTargetLufs = lufs;
      }
      this._applyNormalizationGain(0);

      this._hearingProtectionEnabled = !!settings.hearing_protection;
      this._applyHearingProtection();

      // 人声控制：音量先落，再决定开关（开启时会顺带触发分离/中置提取）
      if (settings.vocal_volume !== undefined) {
        this._vocalVolume = this._ratio01(settings.vocal_volume);
      }
      if (settings.vocal_control !== undefined) {
        this.setVocalControl(!!settings.vocal_control);
      }
      this._applyVocalRouting();

      this._updateEffectsGain();
      console.log('[AudioEngine] Audio effects applied: eq=' + this._eqEnabled +
        ', bass=' + this._bassEnabled + ', comp=' + this._compressorEnabled +
        ', vocal=' + this._vocalEnabled + ', guitar=' + this._guitarEnabled +
        ', vbe=' + this._vbeEnabled +
        ', norm=' + this._normEnabled + '(' + this._normGainDb.toFixed(1) + 'dB)' +
        ', hearingProtection=' + this._hearingProtectionEnabled);
    }

    _vbeInvoke(method, arg) {
      try {
        if (window.__electronAPI && typeof window.__electronAPI.invoke === 'function') {
          var p = window.__electronAPI.invoke(method, arg);
          if (p && p.catch) p.catch(function () {});
        }
      } catch (e) { }
    }

    _sendVbeParams() {
      this._vbeInvoke('set_vbe_params', Object.assign({}, this._vbeParams));
      this._vbeInvoke('set_vbe_enabled', this._vbeEnabled);
    }

    setVirtualBass(enabled) {
      this._vbeEnabled = !!enabled;
      this._sendVbeParams();
      this._updateEffectsGain();
    }

    setVbeParam(name, value) {
      if (!this._vbeParams.hasOwnProperty(name)) return;
      this._vbeParams[name] = value;
      this._vbeInvoke('set_vbe_params', { [name]: value });
      this._updateEffectsGain();
    }

    setDynamicBass(enabled) {
      this._bassEnabled = !!enabled;
      if (!this._bassBoost) return;
      this._bassBoost.gain.value = enabled ? 6 : 0;
      this._updateEffectsGain();
    }

    setVocalEnhance(enabled) {
      this._vocalEnabled = !!enabled;
      this._applyVocalFilters();
      this._updateEffectsGain();
    }

    _applyVocalFilters() {
      if (!this._vocalFilters) return;
      var gains = [-3, 3, 2];
      for (var i = 0; i < this._vocalFilters.length; i++) {
        this._vocalFilters[i].gain.value = this._vocalEnabled ? gains[i] : 0;
      }
    }

    // ── 人声控制 ──────────────────────────────────────────────────────
    // 中置提取：mid=(L+R)/2, side=(L-R)/2, outL=mid·v+side, outR=mid·v−side。
    // v=1 时与原信号逐样本一致，所以关闭/中置为 100 都可以直接走湿路而不产生染色。

    _buildVocalChain() {
      if (!this._ctx || !this._effectsInput || !this._normGain) return;
      var ctx = this._ctx;
      // 显式单声道：只有 1 声道输入才会按算术相加，避免被上混成左右两路后又被平均
      function mono(node) {
        node.channelCount = 1;
        node.channelCountMode = 'explicit';
        return node;
      }

      var input = ctx.createGain();
      var dry = ctx.createGain();
      var wet = ctx.createGain();
      var split = ctx.createChannelSplitter(2);
      var midSum = mono(ctx.createGain());
      var sideSum = mono(ctx.createGain());
      var sideR = mono(ctx.createGain());
      var midVol = mono(ctx.createGain());
      var sideNeg = mono(ctx.createGain());
      var merger = ctx.createChannelMerger(2);
      // Web Audio 的 ChannelMerger 对未连接的输出槽会补静音；而默认
      // channelCountMode=max 会让单声道 Gain 在连到 merger 前合并 L/R，
      // 造成输出只剩左声道。所有矩阵节点都固定为单声道显式处理。
      var monoNodes = [midSum, sideSum, sideR, midVol, sideNeg];
      for (var i = 0; i < monoNodes.length; i++) mono(monoNodes[i]);
      midSum.gain.value = 0.5;
      sideSum.gain.value = 0.5;
      sideR.gain.value = -1;
      sideNeg.gain.value = -1;
      midVol.gain.value = this._vocalVolume;

      split.connect(midSum, 0);
      split.connect(midSum, 1);
      split.connect(sideSum, 0);
      // Side = (L-R)/2. Build it as a sum of the left and inverted right
      // inputs; then add/subtract Side around the shared Mid for L/R output.
      split.connect(sideR, 1);
      sideR.connect(sideSum);
      midSum.connect(midVol);
      midVol.connect(merger, 0, 0);
      midVol.connect(merger, 0, 1);
      sideSum.connect(merger, 0, 0);
      sideSum.connect(sideNeg);
      sideNeg.connect(merger, 0, 1);

      input.connect(dry);
      input.connect(split);
      dry.connect(this._normGain);
      merger.connect(wet);
      wet.connect(this._normGain);
      this._effectsInput.connect(input);

      this._vocalChain = { input: input, dry: dry, wet: wet, midVol: midVol };
      this._applyVocalRouting();
    }

    _applyVocalRouting() {
      var c = this._vocalChain;
      if (!c) return;
      // 只有「开着人声控制 + 立体声 + 还没拿到模型 stem」才走中置提取；
      // 有了 stem 就直通主链路（伴奏走主源，人声走 aux 源）
      var centers = this._vocalControlEnabled && !this._vocalStems && this._vocalStereo;
      c.dry.gain.value = centers ? 0 : 1;
      c.wet.gain.value = centers ? 1 : 0;
      c.midVol.gain.value = this._vocalVolume;
      if (this._vocalAux) {
        this._vocalAux.gain.gain.value = this._vocalVolume * this._effectiveVolume();
      }
    }

    _setVocalStatus(state, progress) {
      this._vocalStatus = { state: state, progress: progress || 0 };
      if (this.onVocalStatus) {
        try { this.onVocalStatus(this._vocalStatus); } catch (e) { }
      }
    }

    setVocalVolume(v) {
      var n = Number(v);
      this._vocalVolume = Math.max(0, Math.min(1, isFinite(n) ? n : 1));
      this._applyVocalRouting();
    }

    // 菜单首次打开时拿一次当前状态（onVocalStatus 只在变化时推）
    getVocalStatus() {
      return { state: this._vocalStatus.state, progress: this._vocalStatus.progress };
    }

    setVocalControl(enabled) {
      enabled = !!enabled;
      if (this._vocalControlEnabled === enabled) return;
      this._vocalControlEnabled = enabled;
      if (!enabled) {
        // 正在放 stem 时关掉：主源放的是伴奏，必须重建回原曲，否则人声就没了
        var hadStems = !!this._vocalStems;
        this._vocalStems = null;
        this._stopVocalAux();
        this._applyVocalRouting();
        this._setVocalStatus('off');
        var separator = window.VocalSeparator;
        if (separator && typeof separator.release === 'function') {
          separator.release().catch(function (e) {
            console.warn('[AudioEngine] 人声分离资源释放失败:', e && e.message);
          });
        }
        if (hadStems) this._refreshCurrentSource();
        return;
      }
      this._applyVocalRouting();
      // 之前可能已经排好了无缝衔接，那个源会绕过人声图，先撤掉
      this._cancelGaplessSchedule();
      this._beginVocalSeparation();
    }

    // 当前曲目 id（分离用媒体服务器的 /media/<id> 取原始文件）
    setVocalTrack(trackId) {
      this._vocalTrackId = trackId || '';
    }

    // 已经是分离过的曲目就直接复用，省掉一次几十秒的推理
    _cachedStemsFor(filePath) {
      if (!this._vocalControlEnabled || !this._vocalTrackId) return null;
      var VS = window.VocalSeparator;
      return (VS && VS.getCached(filePath)) || null;
    }

    _beginVocalSeparation() {
      if (!this._vocalControlEnabled) return;
      var filePath = this._currentFilePath;
      var trackId = this._vocalTrackId;
      var VS = window.VocalSeparator;
      if (!filePath || !trackId || filePath.indexOf('http') === 0 || !this._vocalStereo) {
        this._vocalStems = null;
        this._applyVocalRouting();
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
        return;
      }
      // 资源不够（无 WebGPU 且 CPU/内存偏低）直接中置提取，不下载 30MB 模型
      if (!VS || !VS.probe().ok) {
        this._setVocalStatus('center');
        return;
      }
      var cached = VS.getCached(filePath);
      if (cached) {
        var changed = this._vocalStems !== cached;
        this._vocalStems = cached;
        this._applyVocalRouting();
        this._setVocalStatus('model');
        // playCurrent 已经提前挂好缓存时就不用再重建，避免无谓的断点
        if (changed) this._refreshCurrentSource();
        return;
      }

      var self = this;
      this._setVocalStatus('loading-model', 0);
      var url = (window.__coverBase || '') + '/media/' + encodeURIComponent(trackId);
      VS.separate(filePath, url, function (u) { return self._decodeVocalUrl(u); },
        function (stage, fraction) {
          if (!self._vocalControlEnabled) return;
          if (self._currentFilePath !== filePath) return;
          if (stage === 'loading-model') self._setVocalStatus('loading-model', fraction || 0);
          else self._setVocalStatus('separating', fraction || 0);
        }
      ).then(function (stems) {
        if (!stems) return;
        if (!self._vocalControlEnabled) return;
        if (self._currentFilePath !== filePath) return;
        // 分离器通过 WAV 往返，解码后可能与本地原文件相差少量采样帧。
        // 主源和人声 aux 一旦时长/采样率不一致就会逐渐跑偏，因此在接管
        // 播放前统一到原始 AudioBuffer 的精确时间轴。
        self._vocalStems = self._alignVocalStems(stems);
        self._applyVocalRouting();
        self._setVocalStatus('model');
        self._refreshCurrentSource();
      }).catch(function (e) {
        console.warn('[AudioEngine] 人声分离失败，回退中置提取:', e && e.message);
        if (self._currentFilePath !== filePath) return;
        self._vocalStems = null;
        self._applyVocalRouting();
        if (self._vocalControlEnabled) self._setVocalStatus('unavailable');
      });
    }

    _decodeVocalUrl(url) {
      var self = this;
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error('读取分离结果失败: ' + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        return self._ctx.decodeAudioData(buf);
      }).finally(function () {
        // 分离器的 WAV Blob 在解码为 AudioBuffer 后不再需要；保留它会让
        // 一首歌额外占用两份完整的 PCM 数据。
        if (typeof url === 'string' && url.indexOf('blob:') === 0) {
          try { URL.revokeObjectURL(url); } catch (_) { }
        }
      });
    }

    _alignVocalStems(stems) {
      if (!stems || !this._currentBuffer || !this._ctx) return stems;
      var reference = this._currentBuffer;
      function align(buffer) {
        if (!buffer) return buffer;
        var sameShape = buffer.sampleRate === reference.sampleRate &&
          buffer.length === reference.length &&
          buffer.numberOfChannels === reference.numberOfChannels;
        if (sameShape) return buffer;

        var channels = reference.numberOfChannels;
        var out = this._ctx.createBuffer(channels, reference.length, reference.sampleRate);
        var ratio = buffer.length / reference.length;
        for (var ch = 0; ch < channels; ch++) {
          var src = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1));
          var dst = out.getChannelData(ch);
          for (var i = 0; i < dst.length; i++) {
            var at = i * ratio;
            var lo = Math.floor(at);
            var hi = Math.min(lo + 1, src.length - 1);
            var frac = at - lo;
            dst[i] = lo < src.length ? src[lo] + (src[hi] - src[lo]) * frac : 0;
          }
        }
        return out;
      }
      return { vocals: align.call(this, stems.vocals), instrumental: align.call(this, stems.instrumental) };
    }

    // 分离完成 / 关闭人声控制后，从当前位置按新状态重建主源（seek 内部会重放；
    // 暂停态也能重建，seek 不会自动恢复播放）
    _refreshCurrentSource() {
      if (!this._currentBuffer) return;
      // getCurrentPositionMs() 供 UI 使用，会扣输出延迟；重建播放源必须使用
      // 未补偿的真实时间轴，否则每次接管都会把声音再往前拉一段。
      var position = this._ctx ? this._tlPositionNow() : this._seekOffsetMs;
      var p = this.seek(position);
      if (p && p.catch) p.catch(function () { });
    }

    _startVocalAux(buffer, offsetMs) {
      this._stopVocalAux();
      if (!buffer || !this._ctx) return;
      var src = new AudioBufferSourceNode(this._ctx, { buffer: buffer });
      var gain = this._ctx.createGain();
      gain.gain.value = this._vocalVolume * this._effectiveVolume();
      src.connect(gain);
      gain.connect(this._effectsInput || this._normGain);
      src.start(0, (offsetMs || 0) / 1000);
      if (this._userRate !== 1.0) src.playbackRate.value = this._userRate;
      this._vocalAux = { source: src, gain: gain };
    }

    _stopVocalAux() {
      if (!this._vocalAux) return;
      this._safeStopSource(this._vocalAux.source);
      this._safeDisconnect(this._vocalAux.gain);
      this._vocalAux = null;
    }

    setGuitarFriendly(enabled) {
      this._guitarEnabled = !!enabled;
      this._applyGuitarFilters();
      this._updateEffectsGain();
    }

    _applyGuitarFilters() {
      if (!this._guitarFilters) return;
      var gains = [3, 4, 3];
      for (var i = 0; i < this._guitarFilters.length; i++) {
        this._guitarFilters[i].gain.value = this._guitarEnabled ? gains[i] : 0;
      }
    }

    setCompressorEnabled(enabled) {
      this._compressorEnabled = !!enabled;
      if (!this._compressor) return;
      if (enabled) {

        this._compressor.threshold.value = -10;
        this._compressor.ratio.value = 4;
      } else {
        this._compressor.threshold.value = 0;
        this._compressor.ratio.value = 1;
      }
    }

    setHearingProtection(enabled) {
      this._hearingProtectionEnabled = !!enabled;
      this._applyHearingProtection();

      this.setVolume(this._volume);
      this._updateEffectsGain();
    }

    _applyHearingProtection() {
      if (this._hearingProtectionFilter) {

        this._hearingProtectionFilter.gain.value = this._hearingProtectionEnabled ? -6 : 0;
      }

      if (this._safetyGainNode) {
        this._safetyGainNode.gain.value = 1.0;

      }
    }

    _updateEffectsGain() {
      if (!this._effectsInput) return;
      var maxBoost = 0;

      if (this._eqEnabled && this._eqBandGains) {
        for (var i = 0; i < this._eqBandGains.length; i++) {
          if (this._eqBandGains[i] > maxBoost) maxBoost = this._eqBandGains[i];
        }
      }

      if (this._bassEnabled) {
        maxBoost += 6;
      }

      if (this._vocalEnabled) {
        maxBoost += 3;
      }

      if (this._guitarEnabled) {
        maxBoost += 4;
      }

      if (this._vbeEnabled) {
        // 新实现只叠加谐波、自带安全限制器，按湿声量留一点余量即可，
        // 不能再套旧版那套 14dB 级别的大幅预衰减。
        maxBoost += Math.min(6, 6 * (this._vbeParams.amount || 0.52));
      }

      var gainLin = Math.pow(10, -maxBoost / 20);

      this._effectsInput.gain.value = Math.max(gainLin, 0.1);
    }

    setTransitionPlan(plan) {
      this._transitionPlan = plan || null;
      if (!plan) this._tempoPreRollAdvanceMs = 0;
      this._tempoDiagLogged = false;
      // 旧计划可能已经排好无缝衔接；计划变化时一律先撤销，再按新计划决定。
      this._cancelGaplessSchedule();
      this._lastTransitionExecution = '';
      if (this._autoGaplessEligible()) this._scheduleGaplessSwitch();

      var cfMs = this._getEffectiveCrossfadeMs();
      if (cfMs > 0 && this._ctx) {
        var cfFrames = Math.round((cfMs / 1000) * this._ctx.sampleRate);
        if (cfFrames > 0) {
          this._cachedCrossfadeCurves = computeEqualPowerCurves(cfFrames, this._effectiveVolume());
        }
      }
      if (plan) {
        console.log('[AudioEngine] Transition plan set: start=' + plan.transitionStartMs +
          'ms, duration=' + plan.crossfadeDurationMs + 'ms, nextOffset=' + plan.nextStartOffsetMs +
          'ms, source=' + plan.source + ', confidence=' + plan.confidence +
          ', bpmMatch=' + (plan.bpmMatchKnown ? plan.bpmMatchRatio : 'n/a') +
          ', tempoAdjust=' + plan.bpmTempoAdjust +
          ', curves precomputed=' + (this._cachedCrossfadeCurves ? cfMs + 'ms' : 'no'));
      } else {
        console.log('[AudioEngine] Transition plan cleared (fallback to fixed duration), curves precomputed=' + (this._cachedCrossfadeCurves ? cfMs + 'ms' : 'no'));
      }
    }

    _startExpansionEffect() {
      this._stopExpansionEffect();
      var plan = this._transitionPlan;
      var fx = plan && plan.expansionEffect;
      if (!fx || !fx.enabled || !this._ctx || !this._currentBuffer) return;

      var sr = this._ctx.sampleRate;
      var now = this._ctx.currentTime;
      var fragmentSec = Math.max(0.03, fx.fragmentDurationMs / 1000);
      var spacingSec = Math.max(fragmentSec, fx.spacingMs / 1000);
      var fragmentOffset = Math.max(0, Math.min(
        this._currentBuffer.duration - fragmentSec,
        fx.fragmentOffsetMs / 1000
      ));
      if (!isFinite(fragmentOffset) || fragmentOffset < 0) return;

      var repeatBus = this._ctx.createGain();
      repeatBus.gain.value = 0.72;
      var air = this._ctx.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 7000;
      air.gain.value = 0;

      var convolver = this._ctx.createConvolver();
      convolver.buffer = this._makeExpansionImpulse(Math.min(1.8, 0.65 + fx.reverbWet * 2.2), sr);
      var reverbGain = this._ctx.createGain();
      reverbGain.gain.value = 0;

      var delay = this._ctx.createDelay(2.0);
      delay.delayTime.value = Math.min(0.8, Math.max(0.06, spacingSec * 0.75));
      var feedback = this._ctx.createGain();
      feedback.gain.value = 0.18;
      var delayGain = this._ctx.createGain();
      delayGain.gain.value = 0;

      repeatBus.connect(air);
      air.connect(this._effectsInput || this._outputNode);
      air.connect(convolver);
      convolver.connect(reverbGain);
      reverbGain.connect(this._effectsInput || this._outputNode);
      air.connect(delay);
      delay.connect(delayGain);
      delayGain.connect(this._effectsInput || this._outputNode);
      delay.connect(feedback);
      feedback.connect(delay);

      var totalSec = Math.max(spacingSec, (fx.durationMs || spacingSec * fx.repeatCount) / 1000);
      var peakSec = totalSec * 0.58;
      var endSec = totalSec;
      air.gain.setValueAtTime(0, now);
      air.gain.linearRampToValueAtTime(fx.airGainDb, now + peakSec);
      air.gain.linearRampToValueAtTime(0, now + endSec);
      reverbGain.gain.setValueAtTime(0, now);
      reverbGain.gain.linearRampToValueAtTime(fx.reverbWet, now + peakSec);
      reverbGain.gain.linearRampToValueAtTime(0, now + endSec);
      delayGain.gain.setValueAtTime(0, now);
      delayGain.gain.linearRampToValueAtTime(fx.delayWet, now + peakSec);
      delayGain.gain.linearRampToValueAtTime(0, now + endSec);

      var sources = [];
      var nodes = [repeatBus, air, convolver, reverbGain, delay, feedback, delayGain];
      var count = Math.max(1, Math.min(10, Math.round(fx.repeatCount || 4)));
      var rateRise = Math.max(0, Math.min(0.9, fx.rateRise || 0));
      var lastRate = 1;
      for (var i = 0; i < count; i++) {
        var when = now + i * spacingSec;
        if (when >= now + endSec) break;
        var source = new AudioBufferSourceNode(this._ctx, { buffer: this._currentBuffer });
        var gain = this._ctx.createGain();
        var pan = this._ctx.createStereoPanner();
        var progress = count <= 1 ? 1 : i / (count - 1);

        var rate = 1 + progress * rateRise;
        lastRate = rate;
        source.playbackRate.value = rate;

        var hitSec = fragmentSec / rate;

        var envelope = fx.intensity * (0.55 + 0.45 * progress);
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(envelope, when + Math.min(0.02, hitSec * 0.15));
        gain.gain.linearRampToValueAtTime(envelope * 0.85, when + hitSec * 0.6);
        gain.gain.linearRampToValueAtTime(0, when + hitSec);

        pan.pan.value = (i % 2 === 0 ? -1 : 1) * Math.min(0.7, fx.width || 0.2);
        source.connect(gain);
        gain.connect(pan);
        pan.connect(repeatBus);
        source.start(when, fragmentOffset, fragmentSec);
        sources.push(source);
        nodes.push(gain, pan);
      }

      if (fx.spinback && sources.length) {
        var spinDur = Math.max(0.15, fragmentSec * 0.7);
        var spinWhen = now + count * spacingSec;
        if (spinWhen + spinDur <= now + endSec + 0.25) {
          var revBuf = this._makeReversedFragment(this._currentBuffer, fragmentOffset, fragmentSec, sr);
          var spin = new AudioBufferSourceNode(this._ctx, { buffer: revBuf });
          var spinGain = this._ctx.createGain();
          var spinPan = this._ctx.createStereoPanner();
          var spinPeak = fx.intensity * 1.35;
          spin.playbackRate.setValueAtTime(Math.max(1, lastRate * 0.9), spinWhen);
          spin.playbackRate.exponentialRampToValueAtTime(2.6, spinWhen + spinDur);
          spinGain.gain.setValueAtTime(0, spinWhen);
          spinGain.gain.linearRampToValueAtTime(spinPeak, spinWhen + 0.02);
          spinGain.gain.setValueAtTime(spinPeak, spinWhen + spinDur * 0.55);
          spinGain.gain.linearRampToValueAtTime(0, spinWhen + spinDur);
          spinPan.pan.setValueAtTime(-0.2, spinWhen);
          spinPan.pan.linearRampToValueAtTime(0.25, spinWhen + spinDur);
          spin.connect(spinGain);
          spinGain.connect(spinPan);
          spinPan.connect(repeatBus);
          spin.start(spinWhen, 0, fragmentSec);
          sources.push(spin);
          nodes.push(spinGain, spinPan);
        }
      }

      if (!sources.length) {
        nodes.forEach((n) => this._safeDisconnect(n));
        return;
      }
      var self = this;
      var cleanupTimer = setTimeout(function () { self._stopExpansionEffect(); }, Math.ceil((endSec + 1.0) * 1000));
      this._expansionEffect = { sources: sources, nodes: nodes, cleanupTimer: cleanupTimer };
      console.log('[AudioEngine] Expansion effect scheduled:', fx.reason,
        'repeats=' + count, 'spacing=' + fx.spacingMs + 'ms', 'rateRise=' + rateRise,
        'spinback=' + !!fx.spinback, 'duration=' + fx.durationMs + 'ms');
    }

    _makeReversedFragment(buffer, offsetSec, lengthSec, sampleRate) {
      var length = Math.max(1, Math.min(buffer.length, Math.round(lengthSec * sampleRate)));
      var start = Math.max(0, Math.min(buffer.length - length, Math.round(offsetSec * sampleRate)));
      var rev = this._ctx.createBuffer(buffer.numberOfChannels, length, sampleRate);
      for (var ch = 0; ch < buffer.numberOfChannels; ch++) {
        var src = buffer.getChannelData(ch);
        var dst = rev.getChannelData(ch);
        for (var i = 0; i < length; i++) {
          dst[i] = src[start + length - 1 - i];
        }
      }
      return rev;
    }

    _makeExpansionImpulse(seconds, sampleRate) {
      var length = Math.max(1, Math.floor(seconds * sampleRate));
      var impulse = this._ctx.createBuffer(2, length, sampleRate);
      for (var ch = 0; ch < 2; ch++) {
        var data = impulse.getChannelData(ch);
        for (var i = 0; i < length; i++) {
          var decay = Math.pow(1 - i / length, 2.4);
          data[i] = (Math.random() * 2 - 1) * decay * (ch === 0 ? 0.72 : 0.66);
        }
      }
      return impulse;
    }

    _stopExpansionEffect() {
      var fx = this._expansionEffect;
      if (!fx) return;
      if (fx.cleanupTimer) clearTimeout(fx.cleanupTimer);
      for (var i = 0; i < fx.sources.length; i++) {
        try { fx.sources[i].stop(); } catch (_) {}
        this._safeDisconnect(fx.sources[i]);
      }
      for (var j = 0; j < fx.nodes.length; j++) this._safeDisconnect(fx.nodes[j]);
      this._expansionEffect = null;
    }

    _getEffectiveCrossfadeMs() {
      if (this._transitionPlan && this._transitionPlan.crossfadeDurationMs > 0) {
        return this._transitionPlan.crossfadeDurationMs;
      }
      return this._crossfadeDurationMs;
    }

    _getCrossfadeCurves(cfFrames) {
      var amp = this._effectiveVolume();
      var cached = this._cachedCrossfadeCurves;
      if (cached && cached.fadeOut.length === cfFrames &&
          Math.abs((cached.amplitude === undefined ? 1 : cached.amplitude) - amp) < 1e-6) {
        return cached;
      }

      this._cachedCrossfadeCurves = computeEqualPowerCurves(cfFrames, amp);
      return this._cachedCrossfadeCurves;
    }

    _trackCrossfade(outNode, inNode, t0, cfSec) {
      this._crossfadeOutNode = outNode || null;
      this._crossfadeInNode = inNode || null;
      this._crossfadeStartCtxTime = (typeof t0 === 'number' && isFinite(t0)) ? t0 : -1;
      this._crossfadeDurationSec = (typeof cfSec === 'number' && isFinite(cfSec) && cfSec > 0) ? cfSec : 0;
    }

    _clearCrossfadeTracking() {
      this._crossfadeOutNode = null;
      this._crossfadeInNode = null;
      this._crossfadeStartCtxTime = -1;
      this._crossfadeDurationSec = 0;
    }

    _getTempoAdjust() {
      if (!this._transitionPlan) return 1.0;
      var adjust = this._transitionPlan.bpmTempoAdjust;
      if (typeof adjust !== 'number' || !isFinite(adjust) || adjust <= 0) return 1.0;

      // 只允许"维持原速或加速"，不做任何减速式对齐。
      if (adjust <= 1) return 1.0;
      if (adjust > 1.15) adjust = 1.15;
      return adjust;
    }

    clearNextState() {
      this._stopExpansionEffect();

      this._tempoPreRollAdvanceMs = 0;

      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      if (this._crossfadeActive) {
        this._disposeWash(this._currentWash, this._currentGain || this._currentStreamingGain);
        this._currentWash = null;
      }

      this._safeStopSource(this._nextSource);
      this._safeDisconnect(this._nextGain);
      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      var wasCrossfading = this._crossfadeActive;
      this._stopCrossfadeTimer();
      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._cancelGaplessSchedule();
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();
    }

    _queuePendingPcm(list, ab) {
      var bytes = typeof list.__pcmBytes === 'number' ? list.__pcmBytes : 0;
      if (typeof list.__pcmBytes !== 'number') {
        for (var i = 0; i < list.length; i++) bytes += list[i].byteLength || 0;
      }
      list.push(ab);
      bytes += ab.byteLength;
      while (list.length > 0 &&
             (list.length > MAX_PENDING_PCM_CHUNKS || bytes > MAX_PENDING_PCM_BYTES)) {
        var old = list.shift();
        bytes -= old.byteLength || 0;
      }
      list.__pcmBytes = Math.max(0, bytes);
    }

    pushStreamingPcm(float32Array) {

      var ab;
      if (float32Array.byteOffset === 0 && float32Array.buffer &&
          float32Array.buffer.byteLength === float32Array.byteLength) {
        ab = float32Array.buffer;
      } else {
        ab = new ArrayBuffer(float32Array.byteLength);
        new Float32Array(ab).set(float32Array);
      }

      if (!this._currentStreamingNode) {

        this._queuePendingPcm(this._pendingStreamingPcm, ab);
        return;
      }

      if (this._streamingBaselinePending) {
        this._currentStreamingNode.port.postMessage({ type: 'baseline' });
        this._streamingBaselinePending = false;
      }
      this._currentStreamingNode.port.postMessage({ type: 'pcm', samples: ab }, [ab]);

      if (!this._positionTimer && this._isPlaying && !this._isPaused) {
        this._startPositionTimer();
      }
    }

    setStreamingFinished() {
      if (!this._currentStreamingNode) return;
      this._currentStreamingNode.port.postMessage({ type: 'end' });
    }

    pushMainPcm(float32Array) {
      this.pushStreamingPcm(float32Array);
    }

    pushNextPcm(float32Array) {

      var ab;
      if (float32Array.byteOffset === 0 && float32Array.buffer &&
          float32Array.buffer.byteLength === float32Array.byteLength) {
        ab = float32Array.buffer;
      } else {
        ab = new ArrayBuffer(float32Array.byteLength);
        new Float32Array(ab).set(float32Array);
      }

      if (!this._nextStreamingNode) {

        this._queuePendingPcm(this._pendingNextStreamingPcm, ab);
      } else {

        this._nextStreamingNode.port.postMessage({ type: 'pcm', samples: ab }, [ab]);
        this._nextStreamingPrimed = true;
      }

      if (this._pendingBufferToStreamingCrossfade) {
        var self = this;
        Promise.resolve().then(function () {
          if (self._pendingBufferToStreamingCrossfade) {
            self._startBufferToStreamingCrossfade();
          }
        });
      }

      if (this._crossfadePending) {
        this._checkCrossfadeTrigger();
      }
    }

    setMainFfmpegFinished(finished) {
      if (finished) this.setStreamingFinished();
    }

    setNextFfmpegFinished(finished) {
      if (finished) {
        this._nextStreamingEnded = true;
        if (this._nextStreamingNode) {
          this._nextStreamingNode.port.postMessage({ type: 'end' });
        }
      }
    }

    getCachedBuffer(filePath) {
      return this._cache.get(filePath);
    }

    setCachedBuffer(filePath, buffer) {
      this._cache.set(filePath, buffer);
    }

    _loadFile(filePath) {

      const existing = this._pendingLoads.get(filePath);
      if (existing) {
        return existing.promise;
      }

      let resolveRef, rejectRef;
      const promise = new Promise((resolve, reject) => {
        resolveRef = resolve;
        rejectRef = reject;
      });

      const timer = setTimeout(() => {
        const entry = this._pendingLoads.get(filePath);
        if (entry) {
          this._pendingLoads.delete(filePath);
          rejectRef(new Error('File load timeout: ' + filePath));
        }
      }, 30000);

      this._pendingLoads.set(filePath, {
        promise: promise,
        resolve: resolveRef,
        reject: rejectRef,
        timer: timer,
      });

      if (window.__electronAPI && window.__electronAPI.requestDecodeAudioFile) {
        window.__electronAPI.requestDecodeAudioFile(filePath);
      } else {
        clearTimeout(timer);
        this._pendingLoads.delete(filePath);
        rejectRef(new Error('requestDecodeAudioFile not available'));
      }

      return promise;
    }

    async _loadAndDecode(filePath, isCurrent) {
      let arrayBuffer = await this._loadFile(filePath);
      if (isCurrent && !isCurrent()) return null;

      // decodeAudioData 会直接 detach 传入的 ArrayBuffer，这里不再 slice 复制一份整文件。
      // 当前曲目与下一首同时命中同一文件时会共用同一份 IPC 数据，
      // 后拿到的那份已被 detach，必须重新取一次。
      if (arrayBuffer.byteLength === 0) {
        arrayBuffer = await this._loadFile(filePath);
        if (isCurrent && !isCurrent()) return null;
      }

      const audioBuffer = await this._ctx.decodeAudioData(arrayBuffer);
      return audioBuffer;
    }

    onFileLoaded(filePath, arrayBuffer) {
      const pending = this._pendingLoads.get(filePath);
      if (!pending) return;
      this._pendingLoads.delete(filePath);
      clearTimeout(pending.timer);
      pending.resolve(arrayBuffer);
    }

    onFileLoadError(filePath, error) {
      const pending = this._pendingLoads.get(filePath);
      if (!pending) return;
      this._pendingLoads.delete(filePath);
      clearTimeout(pending.timer);
      pending.reject(new Error(error));
    }

    _resumeContext() {
      if (this._ctx && this._ctx.state === 'suspended') {
        this._ctx.resume();
      }
    }

    _startPositionTimer() {
      this._stopPositionTimer();
      var self = this;
      this._positionTimer = setInterval(function () {
        if (self.onPositionTick) {
          self.onPositionTick(self.getCurrentPositionMs());
        }

        if (self._isPaused) return;
        if (self._crossfadeActive) return;
        if (self._pendingBufferToStreamingCrossfade) return;

        var durMs = self._currentDurationMs;
        if (durMs <= 0) return;

        var posMs = self.getCurrentPositionMs();
        var remainingMs = durMs - posMs;
        if (remainingMs <= 0) return;

        if (self._crossfadeEnabled) {
          self._checkCrossfadeTrigger();
        }

      }, 100);
    }

    _isNextReady(isBufferMode, isStreamingMode) {
      if (isBufferMode && this._nextBuffer && !this._nextIsStreaming) {
        return true;
      }
      if (isBufferMode && this._nextIsStreaming) {

        return this._nextStreamingPrimed || this._pendingNextStreamingPcm.length > 0;
      }
      if (isStreamingMode && this._nextIsStreaming) {

        return this._nextStreamingPrimed || this._pendingNextStreamingPcm.length > 0;
      }
      if (isStreamingMode && this._nextBuffer && !this._nextIsStreaming) {

        return true;
      }
      return false;
    }

    _checkCrossfadeTrigger() {
      if (!this._crossfadeEnabled) return;
      if (this._crossfadeActive) return;
      if (this._pendingBufferToStreamingCrossfade) return;
      if (this._isPaused) return;
      // 人声控制开：交叉淡化里的 incoming deck 会按原曲播放，人声音量管不到它
      if (this._vocalControlEnabled) return;

      var plan = this._transitionPlan;
      // 条件式无缝：计划明确没有可执行重叠时，在自然结束点排程。
      // seamless 是「专辑连续曲，刻意不重叠」：即使下一首是流式、当前无法
      // 预排，也绝不能回落到交叉淡化，否则会抹掉原文件做好的过渡。
      if (plan && (plan.seamless || plan.gaplessFallback)) {
        if (this._autoGaplessEligible()) this._scheduleGaplessSwitch();
        if (plan.seamless) return;
        if (this._gaplessScheduledSource) return;
      }

      var durMs = this._currentDurationMs;
      if (durMs <= 0) return;

      var posMs = this.getCurrentPositionMs();
      var remainingMs = durMs - posMs;
      if (remainingMs <= 0) return;

      var triggerMs;
      if (plan && plan.transitionStartMs >= 0) {
        triggerMs = durMs - plan.transitionStartMs;
      } else {
        triggerMs = this._crossfadeDurationMs;
      }

      if (triggerMs <= 0) return;

      // 淡化前先做变速预滚动，让退出曲提前对齐下一首 BPM。
      this._maybeStartTempoPreRoll(remainingMs, triggerMs);

      var fireRemainingMs = triggerMs + 250 + (this._tempoPreRollAdvanceMs || 0);
      if (remainingMs > fireRemainingMs) return;

      var isBufferMode = !!this._currentBuffer;
      var isStreamingMode = !isBufferMode && !!this._currentStreamingNode;
      var nextReady = this._isNextReady(isBufferMode, isStreamingMode);

      if (nextReady) {
        this._crossfadePending = false;
        this._crossfadePendingSince = 0;
        console.log('[AudioEngine] Crossfade trigger: remaining=' +
          Math.round(remainingMs) + 'ms, mode=' +
          (isBufferMode ? 'buffer' : 'streaming') +
          (plan ? ', plan=' + plan.source : ', fallback'));
        this.startCrossfade();
      } else {

        if (!this._crossfadePending) {
          this._crossfadePending = true;
          this._crossfadePendingSince = Date.now();

          var diag = 'nextBuffer=' + (!!this._nextBuffer) +
            ', nextIsStreaming=' + this._nextIsStreaming +
            ', nextStreamingNode=' + (!!this._nextStreamingNode) +
            ', pendingPcm=' + this._pendingNextStreamingPcm.length +
            ', nextFilePath=' + (this._nextFilePath || '(empty)');
          console.log('[AudioEngine] Crossfade PENDING: next not ready, remaining=' +
            Math.round(remainingMs) + 'ms (will trigger when next becomes ready) [' + diag + ']');
        } else if (this._crossfadePendingSince > 0) {

          var pendingElapsed = Date.now() - this._crossfadePendingSince;
          if (pendingElapsed > 20000) {
            console.warn('[AudioEngine] Crossfade PENDING TIMEOUT: gave up after ' +
              pendingElapsed + 'ms, remaining=' + Math.round(remainingMs) +
              'ms — falling back to normal track end');
            this._crossfadePending = false;
            this._crossfadePendingSince = 0;

            this._transitionPlan = null;
            this._cachedCrossfadeCurves = null;
          }
        }
      }
    }

    _stopPositionTimer() {
      if (this._positionTimer) {
        clearInterval(this._positionTimer);
        this._positionTimer = null;
      }
    }

    _stopCrossfadeTimer() {
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }
    }

    _safeStopSource(source) {
      if (!source) return;
      try { source.stop(); } catch (_) {}
      try { source.onended = null; } catch (_) {}
      try { source.disconnect(); } catch (_) {}
    }

    _safeDisconnect(node) {
      if (!node) return;
      var sp = node.__spatial;
      if (sp) {
        node.__spatial = null;
        var idx = this._spatialLive.indexOf(sp);
        if (idx >= 0) this._spatialLive.splice(idx, 1);
        try { sp.port.postMessage({ type: 'reset' }); } catch (_) {}
        try { sp.disconnect(); } catch (_) {}
      }
      try { node.disconnect(); } catch (_) {}
    }

    // ── 空间化控制 ────────────────────────────────────────────────────────
    setSpatialAudio(enabled) {
      this._spatialEnabled = !!enabled;
      this._spatialParams.enabled = this._spatialEnabled;
      this._pushSpatialParams();
    }

    setSpatialParams(patch) {
      if (!patch) return;
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) {
          this._spatialParams[k] = patch[k];
        }
      }
      this._pushSpatialParams();
    }

    _pushSpatialParams() {
      var msg = { type: 'params', params: this._spatialParams };
      var nodes = [this._currentStreamingNode, this._nextStreamingNode];
      for (var i = 0; i < this._spatialLive.length; i++) nodes.push(this._spatialLive[i]);
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (n && n.port) {
          try { n.port.postMessage(msg); } catch (_) {}
        }
      }
    }

    // 三段能量的原始平均（0..1，**不做饱和**）——由消费方决定怎么放大。
    // 之前这里直接乘 2.5/3.0 并 clamp：低频只要有一点量就顶死在 1.0，
    // 下游再拿去做可视化就永远是常数（背景"看着不动"的真正原因）。
    getBeatData() {
      if (!this._analyser || !this._freqData) return null;
      this._analyser.getByteFrequencyData(this._freqData);

      var data = this._freqData;
      var n = data.length;

      var bassSum = 0, midSum = 0, trebleSum = 0;
      var bassCount = 9, midCount = 38, trebleCount = 82;

      for (var i = 0; i < bassCount && i < n; i++) bassSum += data[i];
      for (var i = bassCount; i < bassCount + midCount && i < n; i++) midSum += data[i];
      for (var i = bassCount + midCount; i < bassCount + midCount + trebleCount && i < n; i++) trebleSum += data[i];

      var bass = bassSum / (255 * bassCount);
      var mid = midSum / (255 * midCount);
      var treble = trebleSum / (255 * trebleCount);

      return { bass: bass, mid: mid, treble: treble, level: (bass + mid + treble) / 3 };
    }
  }

  window.AudioEngine = AudioEngine;
})();
