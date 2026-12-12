(function () {
  'use strict';

  var api = window.__electronAPI;
  var docEl = document.documentElement;

  // 与主窗 _playTrackFly 完全同一套：淡出 170ms 上飘，淡入 430ms 从下方飞回。
  var FLY_OUT_EASE = 'cubic-bezier(0.3, 0, 0.8, 0.15)';
  var FLY_IN_EASE = 'cubic-bezier(0.3, 1.25, 0.44, 1)';
  var FLY_OUT_MS = 170;
  var FLY_IN_MS = 430;
  var FLY_SUB_DELAY_MS = 60;

  var root = document.getElementById('dl-root');
  var rowMain = document.getElementById('dl-row-main');
  var rowSub = document.getElementById('dl-row-sub');
  var mainText = document.getElementById('dl-main-text');
  var subText = document.getElementById('dl-sub-text');
  var scrollMain = rowMain.querySelector('.dl-scroll');
  var scrollSub = rowSub.querySelector('.dl-scroll');
  var dock = document.getElementById('dl-dock');
  var transport = document.getElementById('dl-transport');
  var playBtn = document.getElementById('dl-play-btn');
  var fsSlider = document.getElementById('dl-font-slider');
  var alignGroup = document.getElementById('dl-align-group');

  var config = {
    fontSize: 40,
    lyricsFontFamily: '',
    uiFontFamily: '',
    jpFontFamily: '',
    jpClass: false,
    align: 'left',
    doubleLine: true,
    showTranslation: true,
    wordByWord: true,
    opacity: 100,
    locked: false,
    isDark: true,
    labels: {},
  };

  var items = [];
  var itemsSig = '';
  var trackId = '';
  var firstState = true;

  var clock = { position: 0, at: performance.now(), playing: false };

  // 每个词在 stack 内的位置只测一次（内容/字号变化后重测）：
  // 逐帧读 offsetLeft 会强制布局，40px 字号的长句开销很可观。
  var words = null;
  var spans = [];
  var wordX = [];
  var wordW = [];

  var overflowMain = 0;
  var overflowSub = 0;

  var rafId = 0;
  var measureRaf = 0;
  var flyToken = 0;

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function nowMs() {
    return clock.position + (clock.playing ? performance.now() - clock.at : 0);
  }

  // 主窗把自己的内联 --md-* 令牌整份推过来：写进 :root 就拿到同一套取色。
  // palette 为 null＝主窗回到了 CSS 基线（没有封面上色），这里要把自己设过的
  // 变量撤掉，否则会一直停在上一张封面的颜色上。
  var paletteKeys = [];
  function applyPalette(palette) {
    var vars = palette && palette.vars ? palette.vars : null;
    if (!vars) {
      for (var k = 0; k < paletteKeys.length; k++) {
        docEl.style.removeProperty(paletteKeys[k]);
      }
      paletteKeys = [];
      return;
    }
    for (var name in vars) {
      if (!Object.prototype.hasOwnProperty.call(vars, name)) continue;
      var value = vars[name];
      if (!value) continue;
      if (paletteKeys.indexOf(name) < 0) paletteKeys.push(name);
      docEl.style.setProperty(name, value);
    }
  }

  function applyConfig() {
    docEl.dataset.theme = config.isDark ? 'dark' : 'light';
    root.dataset.align = config.align;
    root.dataset.locked = config.locked ? 'true' : 'false';
    root.style.setProperty('--dl-opacity', String(Math.max(0.05, config.opacity / 100)));

    // 界面字体：与主窗 _applyUiFont 同一机制——有值就原样写到 html 级
    // --ui-font（不拼接回退栈，主窗也是裸值），空值就撤掉内联声明，
    // 让 :root 里那条默认栈接管。两条路径都必须与 style.css 逐字一致。
    if (config.uiFontFamily) {
      docEl.style.setProperty('--ui-font', config.uiFontFamily);
    } else {
      docEl.style.removeProperty('--ui-font');
    }

    // 字号变量挂在 root：主行与副行（0.56em）都在同一棵子树里取值。
    root.style.setProperty('--dl-fs', config.fontSize + 'px');

    syncFontSlider();

    var labels = config.labels || {};
    setTitle(dock.querySelector('[data-cmd="lock"]'), config.locked ? labels.unlock : labels.lock);
    setTitle(dock.querySelector('[data-cmd="settings"]'), labels.settings);
    setTitle(dock.querySelector('[data-cmd="close"]'), labels.close);
    setTitle(transport.querySelector('[data-cmd="prev"]'), labels.prev);
    setTitle(transport.querySelector('[data-cmd="next"]'), labels.next);
    // 播放键的文案由状态决定，换语言时要跟着重算。
    syncPlaying(clock.playing);
    if (fsSlider && labels.fontSize) fsSlider.setAttribute('aria-label', labels.fontSize);
    if (alignGroup) {
      setTitle(alignGroup.querySelector('[data-value="left"]'), labels.alignLeft);
      setTitle(alignGroup.querySelector('[data-value="center"]'), labels.alignCenter);
      setTitle(alignGroup.querySelector('[data-value="right"]'), labels.alignRight);
    }

    scheduleMeasure();
  }

  function setTitle(el, text) {
    if (!el) return;
    if (text) el.title = text;
    else el.removeAttribute('title');
  }

  // M3 slider 的轨道填充靠 --slider-val（与项目 .settings-slider 同一套算法）。
  function syncFontSlider() {
    if (!fsSlider) return;
    var min = Number(fsSlider.min) || 24;
    var max = Number(fsSlider.max) || 72;
    var val = config.fontSize;
    if (String(fsSlider.value) !== String(val)) fsSlider.value = String(val);
    var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    fsSlider.style.setProperty('--slider-val', pct.toFixed(2) + '%');
  }

  // 播放键＝双图标切换（.dl-icon-play / .dl-icon-pause），状态只在主进程回推里拿：
  // 不做本地乐观翻转——player 没起播（无曲目/被拒）时乐观态会一直错着没人纠正。
  var lastPlaying = null;
  function syncPlaying(playing) {
    if (!playBtn) return;
    var on = !!playing;
    if (on !== lastPlaying) {
      lastPlaying = on;
      root.dataset.playing = on ? 'true' : 'false';
    }
    var label = on ? config.labels.pause : config.labels.play;
    if (label !== playBtn.__label) {
      playBtn.__label = label;
      setTitle(playBtn, label);
    }
  }

  function syncAlignGroup() {
    if (!alignGroup) return;
    var btns = alignGroup.querySelectorAll('.dl-seg');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-value') === config.align;
      btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function isJpText(text) {
    return /[\u3040-\u309F\u30A0-\u30FF]/.test(text || '');
  }

  // 照抄主窗 `.np-lyrics.jp .np-lyrics-line` 那条 CSS 兜底栈。
  var JP_STACK = '"Yu Gothic UI", "Yu Gothic", "Hiragino Kaku Gothic ProN", "Meiryo", "MS PGothic", sans-serif';

  // 字体解析顺序严格等于主窗「inline _applyLineFont + .np-lyrics.jp 类」的合成结果：
  //   ① 该行含かな且有 lyrics_jp_font → 用它
  //   ② 否则有 lyrics_font → 用它（主窗也是裸值，不拼回退栈）
  //   ③ 否则若整首是日语且开着独立字体 → Yu Gothic 栈（主窗由 CSS 类给出）
  //   ④ 都没有 → ''，继承 --ui-font（＝主窗 font-family: inherit 的同一结果）
  function fontForText(text) {
    if (isJpText(text) && config.jpFontFamily) return config.jpFontFamily;
    if (config.lyricsFontFamily) return config.lyricsFontFamily;
    if (config.jpClass) return JP_STACK;
    return '';
  }

  function styleForText(el, text) {
    if (el) el.style.fontFamily = fontForText(text);
  }

  function itemKey(item) {
    return item.role + ':' + (item.kind || '') + ':' + (item.start || 0) + ':' +
      (item.text || '') + ':' + (item.words ? item.words.length : 0);
  }

  // 只有原歌词带词级时间戳才逐字；没有就是整句纯色（主窗无词行也是这样，
  // 不做整行进度填充——那是任务栏歌词的做法）。
  function buildMain(item) {
    mainText.innerHTML = '';
    words = null;
    spans = [];
    wordX = [];
    wordW = [];

    if (config.wordByWord && item.words && item.words.length) {
      var frag = document.createDocumentFragment();
      for (var i = 0; i < item.words.length; i++) {
        var span = document.createElement('span');
        span.className = 'dl-word';
        span.textContent = item.words[i].text || '';
        frag.appendChild(span);
        spans.push(span);
      }
      mainText.appendChild(frag);
      words = item.words;
      return;
    }

    mainText.textContent = item.text || '';
  }

  function cancelRowAnims() {
    rowMain.getAnimations().forEach(function (a) { a.cancel(); });
    rowSub.getAnimations().forEach(function (a) { a.cancel(); });
  }

  // 换句/换曲都走主窗切歌信息那套飞入：旧内容上飘淡出 → 落内容 → 新内容从下方飞回。
  function flySwap(apply) {
    var token = ++flyToken;
    var outRows = [rowMain];
    if (!rowSub.hidden && subText.textContent) outRows.push(rowSub);

    cancelRowAnims();
    var outs = outRows.map(function (el) {
      return el.animate([
        { transform: 'translateY(0)', opacity: 1 },
        { transform: 'translateY(-32%)', opacity: 0 }
      ], { duration: FLY_OUT_MS, easing: FLY_OUT_EASE, fill: 'forwards' });
    });

    var finish = function () {
      // 被更新的一次换句接管：收掉这段淡出，否则 forwards 会把行永久停在 opacity 0。
      if (token !== flyToken) {
        outs.forEach(function (a) { try { a.cancel(); } catch { } });
        return;
      }
      outs.forEach(function (a) { try { a.cancel(); } catch { } });
      apply();

      cancelRowAnims();
      rowMain.animate([
        { transform: 'translateY(46%)', opacity: 0 },
        { transform: 'translateY(0)', opacity: 1 }
      ], { duration: FLY_IN_MS, easing: FLY_IN_EASE, fill: 'backwards' });
      if (!rowSub.hidden && subText.textContent) {
        rowSub.animate([
          { transform: 'translateY(46%)', opacity: 0 },
          { transform: 'translateY(0)', opacity: 1 }
        ], { duration: FLY_IN_MS, delay: FLY_SUB_DELAY_MS, easing: FLY_IN_EASE, fill: 'backwards' });
      }
    };

    Promise.all(outs.map(function (a) {
      return a.finished.catch(function () { });
    })).then(finish);
  }

  function renderItems(next, instant) {
    var sig = '';
    for (var i = 0; i < next.length; i++) sig += itemKey(next[i]) + '|';
    sig += config.wordByWord ? 'w' : 'p';

    if (sig === itemsSig) {
      items = next;
      return;
    }
    itemsSig = sig;
    items = next;

    var primary = null;
    var secondary = null;
    for (var n = 0; n < next.length; n++) {
      if (next[n].role === 'primary') primary = next[n];
      else if (next[n].role === 'secondary') secondary = next[n];
    }

    var apply = function () {
      if (primary) {
        var text = primary.text || '';
        styleForText(mainText, text);
        buildMain(primary);
      } else {
        mainText.textContent = '';
        words = null;
        spans = [];
        wordX = [];
        wordW = [];
      }

      if (secondary && config.doubleLine) {
        var subStr = secondary.text || '';
        var subKind = secondary.kind || 'translation';
        rowSub.hidden = false;
        rowSub.dataset.kind = subKind;
        subText.textContent = subStr;
        if (subKind === 'translation') {
          // 主窗：翻译行继承所在行的字体；只有 `.np-lyrics.jp` 时被强制回 --ui-font。
          subText.style.fontFamily = config.jpClass
            ? ''
            : fontForText(primary ? (primary.text || '') : subStr);
        } else {
          // 「下一句」本身是一行歌词，按它自己的文字判字体。
          styleForText(subText, subStr);
        }
      } else {
        rowSub.hidden = true;
        rowSub.removeAttribute('data-kind');
        subText.textContent = '';
      }

      scheduleMeasure();
      scheduleTick();
    };

    var animate = !instant && !reducedMotion() && !document.hidden;
    if (animate) flySwap(apply);
    else apply();
  }

  function scheduleMeasure() {
    if (measureRaf) return;
    measureRaf = requestAnimationFrame(measure);
  }

  function measure() {
    measureRaf = 0;

    overflowMain = Math.max(0, mainText.scrollWidth - scrollMain.clientWidth);
    overflowSub = rowSub.hidden
      ? 0
      : Math.max(0, subText.scrollWidth - scrollSub.clientWidth);

    // 溢出的那一行切左对齐（居中对齐会把首尾各裁半个字），改完要重测位置。
    var wasOverflow = scrollMain.classList.contains('is-overflow');
    if (wasOverflow !== (overflowMain > 1)) {
      scrollMain.classList.toggle('is-overflow', overflowMain > 1);
      overflowMain = Math.max(0, mainText.scrollWidth - scrollMain.clientWidth);
    }
    if (scrollSub.classList.contains('is-overflow') !== (overflowSub > 1)) {
      scrollSub.classList.toggle('is-overflow', overflowSub > 1);
      overflowSub = rowSub.hidden ? 0 : Math.max(0, subText.scrollWidth - scrollSub.clientWidth);
    }

    for (var i = 0; i < spans.length; i++) {
      wordX[i] = spans[i].offsetLeft;
      wordW[i] = spans[i].offsetWidth;
    }
    scheduleTick();
  }

  function wordProgress(word, item, ms) {
    var start = Number(word.start) || 0;
    var end = Number(word.end) || 0;
    if (!(end > start)) end = item.end > start ? item.end : start + 1;
    if (ms <= start) return 0;
    if (ms >= end) return 1;
    return (ms - start) / (end - start);
  }

  // 溢出时让正在唱的词停在可视区偏左：按时间线性滚动会和实际唱到的位置脱节。
  function scrollOffsetFor(ms, item) {
    if (overflowMain <= 0) return 0;
    var vw = scrollMain.clientWidth;

    if (words && words.length && wordX.length === words.length) {
      var idx = -1;
      for (var i = 0; i < words.length; i++) {
        if (ms >= (Number(words[i].start) || 0)) idx = i;
        else break;
      }
      if (idx < 0) return 0;
      // 当前词还完整体现在可视区右侧之内就不动：句首刚开口时滚几十像素
      // 会把第一个字裁掉半边，读者连起点都看不到。
      if (wordX[idx] + wordW[idx] <= vw * 0.78) return 0;
      var target = wordX[idx] + wordW[idx] / 2 - vw * 0.42;
      if (target <= 0) return 0;
      return -Math.min(overflowMain, target);
    }

    if (!(item.end > item.start)) return 0;
    var p = (ms - item.start) / (item.end - item.start);
    p = p < 0 ? 0 : (p > 1 ? 1 : p);
    return -overflowMain * p;
  }

  function needsTick() {
    if (!clock.playing) return false;
    if (words && words.length) return true;
    return overflowMain > 1 || overflowSub > 1;
  }

  function scheduleTick() {
    if (rafId || !needsTick()) return;
    rafId = requestAnimationFrame(tick);
  }

  function tick() {
    rafId = 0;
    if (!needsTick()) return;

    var primary = null;
    for (var n = 0; n < items.length; n++) {
      if (items[n].role === 'primary') { primary = items[n]; break; }
    }
    if (!primary) { rafId = 0; return; }

    var ms = nowMs();

    if (words && words.length) {
      for (var i = 0; i < words.length; i++) {
        var span = spans[i];
        if (!span) continue;
        var pct = (wordProgress(words[i], primary, ms) * 100).toFixed(1) + '%';
        if (span.__p !== pct) {
          span.__p = pct;
          span.style.setProperty('--p', pct);
        }
      }
    }

    if (overflowMain > 0) {
      var offset = scrollOffsetFor(ms, primary);
      var rounded = Math.round(offset * 10) / 10;
      if (mainText.__offset !== rounded) {
        mainText.__offset = rounded;
        mainText.style.transform = 'translateX(' + rounded + 'px)';
      }
    } else if (mainText.__offset) {
      mainText.__offset = 0;
      mainText.style.transform = '';
    }

    // 副行不逐字高亮，只跟着主行节奏缓慢平移。
    if (overflowSub > 0 && primary.end > primary.start) {
      var sp = (ms - primary.start) / (primary.end - primary.start);
      sp = sp < 0 ? 0 : (sp > 1 ? 1 : sp);
      var subOffset = Math.round(-overflowSub * sp * 10) / 10;
      if (subText.__offset !== subOffset) {
        subText.__offset = subOffset;
        subText.style.transform = 'translateX(' + subOffset + 'px)';
      }
    } else if (subText.__offset) {
      subText.__offset = 0;
      subText.style.transform = '';
    }

    if (needsTick()) rafId = requestAnimationFrame(tick);
  }

  function applyState(msg) {
    if (!msg) return;

    if ('palette' in msg) applyPalette(msg.palette);

    var c = msg.config || {};
    var prevFs = config.fontSize;
    var prevAlign = config.align;
    var prevLight = config.isDark;
    var prevDouble = config.doubleLine;
    var prevOpacity = config.opacity;
    var prevLocked = config.locked;
    var prevFont = config.lyricsFontFamily;
    var prevUiFont = config.uiFontFamily;
    var prevJpFont = config.jpFontFamily;
    var prevJpClass = config.jpClass;
    var prevWordByWord = config.wordByWord;

    if (c.fontSize) config.fontSize = Number(c.fontSize) || config.fontSize;
    if (c.lyricsFontFamily !== undefined) config.lyricsFontFamily = String(c.lyricsFontFamily || '');
    if (c.uiFontFamily !== undefined) config.uiFontFamily = String(c.uiFontFamily || '');
    if (c.jpFontFamily !== undefined) config.jpFontFamily = String(c.jpFontFamily || '');
    if (c.jpClass !== undefined) config.jpClass = !!c.jpClass;
    if (c.align) config.align = c.align;
    if (c.doubleLine !== undefined) config.doubleLine = !!c.doubleLine;
    if (c.showTranslation !== undefined) config.showTranslation = !!c.showTranslation;
    if (c.wordByWord !== undefined) config.wordByWord = !!c.wordByWord;
    if (c.opacity !== undefined) config.opacity = Number(c.opacity) || 100;
    if (c.locked !== undefined) config.locked = !!c.locked;
    if (c.isDark !== undefined) config.isDark = !!c.isDark;
    if (c.labels) config.labels = c.labels;

    var newTrackId = msg.track ? String(msg.track.id || '') : '';
    clock.position = Number(msg.position) || 0;
    clock.at = performance.now();
    clock.playing = !!msg.playing;

    if (prevLocked !== config.locked && config.locked) {
      root.classList.remove('is-hovered');
    }

    if (
      prevFs !== config.fontSize || prevAlign !== config.align ||
      prevLight !== config.isDark || prevDouble !== config.doubleLine ||
      prevOpacity !== config.opacity || prevLocked !== config.locked ||
      prevFont !== config.lyricsFontFamily || prevUiFont !== config.uiFontFamily ||
      prevJpFont !== config.jpFontFamily || prevJpClass !== config.jpClass ||
      prevWordByWord !== config.wordByWord || newTrackId !== trackId
    ) {
      if (prevWordByWord !== config.wordByWord || prevFont !== config.lyricsFontFamily ||
          prevUiFont !== config.uiFontFamily || prevJpFont !== config.jpFontFamily ||
          prevJpClass !== config.jpClass) {
        // 字体/模式变了要重建内容（逐字 span 与样式都依赖它）。
        itemsSig = '';
      }
      trackId = newTrackId;
      applyConfig();
    }

    syncPlaying(clock.playing);
    syncAlignGroup();
    renderItems(msg.items || [], firstState);
    firstState = false;
    scheduleTick();
    scheduleMeasure();
  }

  function applyPosition(msg) {
    clock.position = Number(msg.position) || 0;
    clock.at = performance.now();
    clock.playing = !!msg.playing;
    syncPlaying(clock.playing);
    scheduleTick();
  }

  function send(cmd) {
    if (api && typeof api.desktopLyricsCommand === 'function') {
      api.desktopLyricsCommand(cmd);
    }
  }

  dock.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('.dl-btn') : null;
    if (!btn) return;
    e.stopPropagation();
    send(btn.getAttribute('data-cmd'));
  });

  // 字号 Slider：拖动就发命令（写盘由主进程合并），窗口高度跟着变。
  if (fsSlider) {
    fsSlider.addEventListener('input', function () {
      var val = parseInt(fsSlider.value, 10) || config.fontSize;
      var min = Number(fsSlider.min) || 24;
      var max = Number(fsSlider.max) || 72;
      fsSlider.style.setProperty('--slider-val', (((val - min) / (max - min)) * 100).toFixed(2) + '%');
      config.fontSize = val;
      root.style.setProperty('--dl-fs', val + 'px');
      send('font_size:' + val);
    });
    // 拖动时不要触发窗口拖动
    fsSlider.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    fsSlider.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  }

  // 对齐 Button Group
  if (alignGroup) {
    alignGroup.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.dl-seg') : null;
      if (!btn) return;
      e.stopPropagation();
      var val = btn.getAttribute('data-value');
      if (!val || val === config.align) return;
      config.align = val;
      // 本地立刻生效（主进程回推的 state 里 config.align 与本地相同，不会再触发 applyConfig）。
      root.dataset.align = val;
      syncAlignGroup();
      send('align:' + val);
    });
    alignGroup.addEventListener('mousedown', function (e) { e.stopPropagation(); });
  }

  // 工具条上的 mousedown 不能触发窗口拖动（no-drag 已声明，这里再兜一层）。
  dock.addEventListener('mousedown', function (e) { e.stopPropagation(); });

  window.addEventListener('resize', scheduleMeasure);

  if (api && typeof api.onDesktopLyrics === 'function') {
    api.onDesktopLyrics(function (msg) {
      if (!msg) return;
      if (msg.type === 'position') applyPosition(msg);
      else if (msg.type === 'hover') {
        if (config.locked) return;
        root.classList.toggle('is-hovered', !!msg.inside);
      } else applyState(msg);
    });
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleMeasure);
  }

  applyConfig();
})();
