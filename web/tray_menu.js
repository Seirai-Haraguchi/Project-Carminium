(function () {
  'use strict';

  var api = window.__trayAPI;
  var shell = document.getElementById('tray-shell');
  if (!api || !shell) return;

  // 托盘菜单是独立窗口，拿不到主界面的 i18n 表（它依赖 App），
  // 这里的十几条文案就地维护，语言由主进程随状态一起下发。
  var I18N = {
    'zh-CN': {
      empty: '尚未播放任何曲目',
      emptySub: '回到主界面挑一首开始',
      prev: '上一首',
      next: '下一首',
      play: '播放',
      pause: '暂停',
      like: '喜欢这首',
      liked: '取消喜欢',
      show: '显示主界面',
      settings: '设置',
      quit: '退出 Carminium',
      unknownArtist: '未知艺人',
    },
    'zh-TW': {
      empty: '尚未播放任何曲目',
      emptySub: '回到主介面挑一首開始',
      prev: '上一首',
      next: '下一首',
      play: '播放',
      pause: '暫停',
      like: '喜歡這首',
      liked: '取消喜歡',
      show: '顯示主介面',
      settings: '設定',
      quit: '結束 Carminium',
      unknownArtist: '未知演出者',
    },
    ja: {
      empty: '再生中の曲はありません',
      emptySub: 'メイン画面から曲を選んでください',
      prev: '前の曲',
      next: '次の曲',
      play: '再生',
      pause: '一時停止',
      like: 'お気に入り',
      liked: 'お気に入りを解除',
      show: 'メイン画面を表示',
      settings: '設定',
      quit: 'Carminium を終了',
      unknownArtist: '不明なアーティスト',
    },
    en: {
      empty: 'Nothing playing',
      emptySub: 'Pick a track from the main window',
      prev: 'Previous',
      next: 'Next',
      play: 'Play',
      pause: 'Pause',
      like: 'Like this track',
      liked: 'Remove like',
      show: 'Show main window',
      settings: 'Settings',
      quit: 'Quit Carminium',
      unknownArtist: 'Unknown artist',
    },
    ru: {
      empty: 'Ничего не воспроизводится',
      emptySub: 'Выберите трек в основном окне',
      prev: 'Предыдущий',
      next: 'Следующий',
      play: 'Воспроизвести',
      pause: 'Пауза',
      like: 'Нравится',
      liked: 'Убрать отметку',
      show: 'Открыть окно',
      settings: 'Настройки',
      quit: 'Выйти из Carminium',
      unknownArtist: 'Неизвестный исполнитель',
    },
  };

  var JP_UI_FAMILY = 'Carminium JP UI';
  var JP_UI_DEFAULT_STACK = ['Yu Gothic UI', 'Yu Gothic', 'Hiragino Kaku Gothic ProN', 'Meiryo', 'MS PGothic'];
  var JP_UI_UNICODE_RANGE = 'U+3040-309F, U+30A0-30FF, U+31F0-31FF, U+FF66-FF9D';

  var state = null;
  var lang = 'zh-CN';
  var lastTrackKey = '';
  var pendingMeasure = 0;

  var grpNp = null;
  var grpActions = null;
  var grpQuit = null;
  var headerEl = null;
  var progressEl = null;
  var ctrl = null;       // { like, likeIcon, prev, play, playIcon, next }
  var actions = {};      // show / settings / quit → { row, label }

  // ── 小工具 ───────────────────────────────────────────────────────────

  function t(key) {
    var dict = I18N[lang] || I18N['zh-CN'];
    return dict[key] || I18N['zh-CN'][key] || key;
  }

  function el(tag, cls, html) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hueColor(seed) {
    var h = 0;
    var s = String(seed || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return 'hsl(' + h + ', 42%, 52%)';
  }

  // ── 字体：跟随主程序的界面字体设置 ───────────────────────────────────
  // 托盘窗口是独立 origin，主界面写在 <html> 上的 --ui-font 传不过来，
  // 主进程把设置一起下发，这里照 web/pages/utils.js 的口径重放一遍。

  var jpStyleEl = null;

  function splitFontFamilies(list) {
    return String(list || '')
      .split(',')
      .map(function (f) { return f.trim().replace(/^['"]+|['"]+$/g, '').trim(); })
      .filter(Boolean);
  }

  function applyFonts(next) {
    var root = document.documentElement;
    var ui = (next.uiFont || '').trim();
    if (ui) root.style.setProperty('--ui-font', ui);
    else root.style.removeProperty('--ui-font');

    if (!jpStyleEl) {
      jpStyleEl = document.createElement('style');
      jpStyleEl.id = 'jp-ui-font-face';
      (document.head || root).appendChild(jpStyleEl);
    }
    var enabled = !!next.jpFont;
    root.classList.toggle('jp-ui-font', enabled);
    if (!enabled) {
      jpStyleEl.textContent = '';
      return;
    }
    var families = splitFontFamilies(next.jpFontList);
    if (!families.length) families = JP_UI_DEFAULT_STACK;
    var src = families.map(function (f) {
      return "local('" + f.replace(/[\\']/g, '') + "')";
    }).join(', ');
    jpStyleEl.textContent =
      '@font-face { font-family: "' + JP_UI_FAMILY + '"; font-style: normal;' +
      ' font-weight: 100 900; src: ' + src + ';' +
      ' unicode-range: ' + JP_UI_UNICODE_RANGE + '; }';
  }

  // ── 结构 ─────────────────────────────────────────────────────────────

  function buildGroups() {
    shell.innerHTML = '';
    grpNp = el('div', 'md-seglist');
    grpActions = el('div', 'md-seglist');
    grpQuit = el('div', 'md-seglist');
    shell.appendChild(grpNp);
    shell.appendChild(grpActions);
    shell.appendChild(grpQuit);
    buildActions();
    buildQuit();
  }

  // 播放控件挂在曲目卡里（和迷你播放器同一块版面：封面信息 → 进度 → 控件），
  // 直接复用迷你播放器的按钮（.mini-btn / .mini-btn-play / .mini-btn-like）：
  // 圆形次级键 + 胶囊主键，无文字标签，与程序内的播放控件完全同形。
  function buildTransport() {
    var row = el('div', 'tray-transport');
    row.setAttribute('role', 'group');

    var like = el('button', 'mini-btn mini-btn-like');
    like.type = 'button';
    like.dataset.action = 'like';
    like.innerHTML = '<span class="material-symbols-rounded">favorite</span>';
    like.addEventListener('click', function () { run('like'); });

    var prev = el('button', 'mini-btn');
    prev.type = 'button';
    prev.dataset.action = 'prev';
    prev.innerHTML = '<span class="material-symbols-rounded">skip_previous</span>';
    prev.addEventListener('click', function () { run('prev'); });

    var play = el('button', 'mini-btn-play');
    play.type = 'button';
    play.dataset.action = 'toggle';
    play.innerHTML = '<span class="material-symbols-rounded">play_arrow</span>';
    play.addEventListener('click', function () { run('toggle'); });

    var next = el('button', 'mini-btn');
    next.type = 'button';
    next.dataset.action = 'next';
    next.innerHTML = '<span class="material-symbols-rounded">skip_next</span>';
    next.addEventListener('click', function () { run('next'); });

    row.appendChild(like);
    row.appendChild(prev);
    row.appendChild(play);
    row.appendChild(next);

    ctrl = {
      like: like,
      likeIcon: like.querySelector('.material-symbols-rounded'),
      prev: prev,
      play: play,
      playIcon: play.querySelector('.material-symbols-rounded'),
      next: next,
    };
    labelTransport();
    return row;
  }

  // 进度区照「正在播放」页那一套做：.np-progress-wrap > .np-progress-bar（波形填充 +
  // 细轨道 + 右端 stop 点）+ .np-time-row（左已播 / 右剩余）。
  // 波形平滑、播放时的横向流动都跟着主程序走，只是这里不可拖动（没有 thumb）。
  function buildProgress() {
    var wrap = el('div', 'np-progress-wrap tray-progress-wrap');
    wrap.innerHTML =
      '<div class="np-progress-bar tray-progress" role="progressbar">' +
        '<div class="np-progress-track"><div class="np-progress-fill"></div></div>' +
      '</div>' +
      '<div class="np-time-row">' +
        '<span data-role="cur">0:00</span>' +
        '<span class="np-time-mid"></span>' +
        '<span data-role="rem">-0:00</span>' +
      '</div>';
    wrap._bar = wrap.querySelector('.np-progress-bar');
    wrap._fill = wrap.querySelector('.np-progress-fill');
    wrap._cur = wrap.querySelector('[data-role="cur"]');
    wrap._rem = wrap.querySelector('[data-role="rem"]');
    progressEl = wrap;
    return wrap;
  }

  function labelTransport() {
    if (!ctrl) return;
    ctrl.prev.title = t('prev');
    ctrl.prev.setAttribute('aria-label', t('prev'));
    ctrl.next.title = t('next');
    ctrl.next.setAttribute('aria-label', t('next'));
    ctrl.play.title = state && state.playing ? t('pause') : t('play');
    ctrl.play.setAttribute('aria-label', ctrl.play.title);
    ctrl.like.title = state && state.liked ? t('liked') : t('like');
    ctrl.like.setAttribute('aria-label', ctrl.like.title);
  }

  function makeRow(action, icon, label, opts) {
    opts = opts || {};
    var row = el('div', 'context-menu-item' + (opts.danger ? ' danger' : ''));
    row.setAttribute('role', 'menuitem');
    row.tabIndex = 0;
    row.dataset.action = action;
    row.innerHTML =
      '<span class="material-symbols-rounded">' + icon + '</span>' +
      '<span class="context-menu-text"></span>';
    row.querySelector('.context-menu-text').textContent = label;
    row.addEventListener('click', function () { run(action); });
    row.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(action); }
    });
    return row;
  }

  function buildActions() {
    actions = {};
    grpActions.innerHTML = '';

    var show = makeRow('show', 'open_in_full', t('show'));
    actions.show = { row: show, label: show.querySelector('.context-menu-text') };
    grpActions.appendChild(show);

    var settings = makeRow('settings', 'settings', t('settings'));
    actions.settings = { row: settings, label: settings.querySelector('.context-menu-text') };
    grpActions.appendChild(settings);
  }

  function buildQuit() {
    grpQuit.innerHTML = '';
    var quit = makeRow('quit', 'power_settings_new', t('quit'), { danger: true });
    actions.quit = { row: quit, label: quit.querySelector('.context-menu-text') };
    grpQuit.appendChild(quit);
  }

  function renderCard(track) {
    grpNp.innerHTML = '';
    ctrl = null;
    progressEl = null;

    headerEl = el('div', 'tray-np');
    headerEl.setAttribute('role', 'menuitem');
    headerEl.tabIndex = 0;

    if (!track) {
      headerEl.classList.add('is-empty');
      headerEl.innerHTML =
        '<div class="tray-np-top">' +
          '<div class="tray-cover-empty"><span class="material-symbols-rounded">music_note</span></div>' +
          '<div class="context-menu-info">' +
            '<div class="context-menu-title" data-role="title"></div>' +
            '<div class="context-menu-artist" data-role="artist"></div>' +
          '</div>' +
        '</div>';
      headerEl.querySelector('[data-role="title"]').textContent = t('empty');
      headerEl.querySelector('[data-role="artist"]').textContent = t('emptySub');
      grpNp.appendChild(headerEl);
      return;
    }

    var cover = track.cover
      ? '<img src="' + esc(track.cover) + '" alt="">'
      : '<div class="cm-cover-placeholder" style="background:' + hueColor(track.title) + '">' +
          esc((track.title || '?').trim().charAt(0).toUpperCase()) + '</div>';

    var top = el('div', 'tray-np-top');
    top.innerHTML =
      cover +
      '<div class="context-menu-info">' +
        '<div class="context-menu-title" data-role="title"></div>' +
        '<div class="tray-np-meta">' +
          '<span class="tray-np-artist" data-role="artist"></span>' +
        '</div>' +
      '</div>';

    top.querySelector('[data-role="title"]').textContent = track.title || '';
    top.querySelector('[data-role="artist"]').textContent = track.artist || t('unknownArtist');

    headerEl.appendChild(top);
    headerEl.appendChild(buildProgress());
    headerEl.appendChild(buildTransport());

    // 点卡片空白＝回主界面；控件区的点击不冒泡上来（否则一点播放就弹窗口）
    headerEl.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('.tray-transport')) return;
      run('show');
    });
    headerEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target && e.target.closest && e.target.closest('.tray-transport')) return;
        e.preventDefault();
        run('show');
      }
    });
    grpNp.appendChild(headerEl);
  }

  // ── 状态同步 ─────────────────────────────────────────────────────────

  function applyState(next) {
    if (!next) return;
    state = next;
    lang = next.language || 'zh-CN';

    document.documentElement.setAttribute('data-theme', next.theme === 'light' ? 'light' : 'dark');

    var palette = next.palette || null;
    if (palette) {
      for (var key in palette) {
        if (Object.prototype.hasOwnProperty.call(palette, key)) {
          document.documentElement.style.setProperty(key, palette[key]);
        }
      }
    }
    if (next.tint) shell.style.setProperty('--mdx-tint', next.tint);
    else shell.style.removeProperty('--mdx-tint');

    applyFonts(next);

    var trackKey = next.track
      ? [next.track.title, next.track.artist, next.track.cover, lang].join('|')
      : 'empty|' + lang;
    if (trackKey !== lastTrackKey) {
      lastTrackKey = trackKey;
      renderCard(next.track);
    }

    if (actions.quit) {
      actions.quit.label.textContent = t('quit');
      actions.show.label.textContent = t('show');
      actions.settings.label.textContent = t('settings');
    }

    if (ctrl) {
      ctrl.play.classList.toggle('playing', !!next.playing);
      ctrl.playIcon.textContent = next.playing ? 'pause' : 'play_arrow';
      ctrl.like.classList.toggle('liked', !!next.liked);
      ctrl.likeIcon.classList.toggle('icon-filled', !!next.liked);
      labelTransport();
    }

    if (headerEl && !headerEl.classList.contains('is-empty')) {
      if (progressEl) {
        var pct = Math.max(0, Math.min(1, next.progress || 0)) * 100;
        var val = pct.toFixed(2) + '%';
        // --progress-val 决定「未播放段」从哪开始（.np-progress-track 的渐变口径），
        // fill 自己再按同一个百分比撑开
        progressEl._bar.style.setProperty('--progress-val', val);
        progressEl._fill.style.width = val;
        progressEl._fill.classList.toggle('flat', !next.wave);
        progressEl._fill.classList.toggle('playing', !!next.playing && !!next.wave);
        progressEl._bar.setAttribute('aria-valuenow', String(Math.round(pct)));
        if (next.time) {
          progressEl._cur.textContent = next.time.cur || '0:00';
          progressEl._rem.textContent = next.time.rem || '-0:00';
        }
      }
    }

    measureSoon();
  }

  // 窗口尺寸由内容决定：量完回主进程，由它摆位置并显示
  function measureSoon() {
    if (pendingMeasure) cancelAnimationFrame(pendingMeasure);
    pendingMeasure = requestAnimationFrame(function () {
      pendingMeasure = 0;
      var h = Math.ceil(shell.getBoundingClientRect().height);
      api.ready(h);
    });
  }

  // ── 交互 ─────────────────────────────────────────────────────────────

  function run(action) {
    if (!action) return;
    api.action(action);
  }

  function focusables() {
    return Array.prototype.slice.call(
      shell.querySelectorAll('.tray-np, .mini-btn, .mini-btn-play, .context-menu-item')
    );
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      api.hide();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') {
      document.body.classList.add('keyboard-nav');
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      var list = focusables();
      if (!list.length) return;
      e.preventDefault();
      var idx = list.indexOf(document.activeElement);
      var next = e.key === 'ArrowDown'
        ? (idx + 1 + list.length) % list.length
        : (idx - 1 + list.length) % list.length;
      if (idx < 0) next = 0;
      list[next].focus();
    }
  });

  // 点空白（窗口留出的阴影区）＝关闭菜单
  document.addEventListener('mousedown', function (e) {
    document.body.classList.remove('keyboard-nav');
    if (e.target === document.body) api.hide();
  });

  // 右键不给系统菜单
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ── 启动 ─────────────────────────────────────────────────────────────

  buildGroups();
  api.onShown(function () {
    document.body.classList.add('is-shown');
    var first = shell.querySelector('.tray-np');
    if (first) { try { first.focus({ preventScroll: true }); } catch (err) {  } }
  });
  api.onState(applyState);

  api.getState().then(applyState).catch(function () {
    applyState({ theme: 'dark', language: 'zh-CN', track: null, playing: false, progress: 0, time: '' });
  });
})();
