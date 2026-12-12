(function () {
  'use strict';

  var App = window.App || (window.App = {});



  var ICON_SVG = {
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>',
  };

  // 标题栏功能图标（歌词 / 浮窗 / 设置）。和右侧窗口按钮同一套描边语言：
  // 24 网格 stroke 1.6、按 15px 渲染 ≈ 1px 笔画，与 Segoe Fluent Icons 11px 的重量对齐。
  // 之前用的 Material 字体字形在 18px 下笔画偏粗、边缘发虚，并排看像两套图标。
  var APP_ICON_SVG = {
    lyrics: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M3.5 7.5h12.5"/><path d="M3.5 12h8.5"/><path d="M3.5 16.5h5.5"/>'
      + '<circle cx="17.4" cy="17.2" r="2.1"/><path d="M19.5 17.2V8.4"/>'
      + '<path d="M19.5 8.4c1.9.2 3 1.2 3.2 2.8"/></svg>',
    pip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + '<rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.6"/>'
      + '<rect x="12.2" y="11.9" width="6.6" height="5.1" rx="1.3" fill="currentColor" stroke="none"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M21.2 11.03 A9.25 9.25 0 0 1 21.2 12.97 L18.76 13.13 A6.85 6.85 0 0 1 17.58 15.98 L19.19 17.82 A9.25 9.25 0 0 1 17.82 19.19 L15.98 17.58 A6.85 6.85 0 0 1 13.13 18.76 L12.97 21.2 A9.25 9.25 0 0 1 11.03 21.2 L10.87 18.76 A6.85 6.85 0 0 1 8.02 17.58 L6.18 19.19 A9.25 9.25 0 0 1 4.81 17.82 L6.42 15.98 A6.85 6.85 0 0 1 5.24 13.13 L2.8 12.97 A9.25 9.25 0 0 1 2.8 11.03 L5.24 10.87 A6.85 6.85 0 0 1 6.42 8.02 L4.81 6.18 A9.25 9.25 0 0 1 6.18 4.81 L8.02 6.42 A6.85 6.85 0 0 1 10.87 5.24 L11.03 2.8 A9.25 9.25 0 0 1 12.97 2.8 L13.13 5.24 A6.85 6.85 0 0 1 15.98 6.42 L17.82 4.81 A9.25 9.25 0 0 1 19.19 6.18 L17.58 8.02 A6.85 6.85 0 0 1 18.76 10.87 L21.2 11.03 Z"/><circle cx="12" cy="12" r="3.1"/></svg>',
  };

  var MDL2 = {
    minimize: '\uE921',
    maximize: '\uE922',
    restore:  '\uE923',
    close:    '\uE8BB',
  };

  var _platform = (window.__electronAPI && window.__electronAPI.platform) || 'win32';
  var _isWin = _platform === 'win32';
  var _isMac = _platform === 'darwin';

  var TRAFFIC_SVG = {
    close:    '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6"/></svg>',
    minimize: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 6h7"/></svg>',
    maximize: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5v4a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-4a.5.5 0 0 0-.5-.5h-4a.5.5 0 0 0-.5.5z"/><path d="M5 3h4a.5.5 0 0 1 .5.5v4"/></svg>',
    restore:  '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5v3a.5.5 0 0 0 .5.5h3a.5.5 0 0 0 .5-.5v-3a.5.5 0 0 0-.5-.5h-3a.5.5 0 0 0-.5.5z"/><path d="M5 2.5h3a.5.5 0 0 1 .5.5v3"/></svg>',
  };

  function _applyIcons() {
    _setSvg('title-bar-back-icon', ICON_SVG.back);
    _setSvg('title-bar-lyrics-icon', APP_ICON_SVG.lyrics);
    _setSvg('title-bar-mini-icon', APP_ICON_SVG.pip);
    _setSvg('title-bar-settings-icon', APP_ICON_SVG.settings);

    if (_isWin) {
      ['title-bar-min-icon', 'title-bar-max-icon', 'title-bar-close-icon'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.style.fontFamily = '"Segoe Fluent Icons", sans-serif';
      });
      _setGlyph('title-bar-min-icon', MDL2.minimize);
      _setGlyph('title-bar-close-icon', MDL2.close);

      var isMax = document.body.classList.contains('window-maximized');
      _setGlyph('title-bar-max-icon', isMax ? MDL2.restore : MDL2.maximize);
    } else {
      _setSvg('title-bar-close-icon', TRAFFIC_SVG.close);
      _setSvg('title-bar-min-icon', TRAFFIC_SVG.minimize);
      var isMax2 = document.body.classList.contains('window-maximized');
      _setSvg('title-bar-max-icon', isMax2 ? TRAFFIC_SVG.restore : TRAFFIC_SVG.maximize);
    }
  }

  function _setGlyph(id, code) {
    var el = document.getElementById(id);
    if (el) el.textContent = code;
  }

  function _setSvg(id, svg) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = svg;
  }


  function _getLogoSrc() {
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return isDark ? 'logo-dark.svg' : 'logo.svg';
  }

  function _loadLogo() {
    var container = document.getElementById('title-bar-logo');
    if (!container) return;

    var src = _getLogoSrc();

    fetch(src)
      .then(function (res) { return res.text(); })
      .then(function (svgText) {
        container.innerHTML = svgText;
      })
      .catch(function (e) {
        console.warn('[titlebar] 加载 logo 失败:', src, e);
      });
  }

  function _watchThemeChange() {
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        if (m.attributeName === 'data-theme') {
          _loadLogo();
        }
      });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function init() {
    document.body.classList.add('platform-' + _platform);
    if (!_isWin && !_isMac) document.body.classList.add('platform-non-win');

    if (!_isWin && !_isMac) _rearrangeTrafficLights();

    _applyIcons();
    _bindLogoEgg();
    _bindMiniWindowButton();
    _bindDesktopLyricsButton();
    _bindWindowControls();
    _bindBackButton();
    _bindDoubleClick();
    _loadVersionInfo();
    _loadLogo();
    _watchThemeChange();
  }

  function _rearrangeTrafficLights() {
    var leftContainer = document.querySelector('.title-bar-left');
    if (!leftContainer) return;

    var closeBtn = document.getElementById('title-bar-close');
    var minBtn = document.getElementById('title-bar-min');
    var maxBtn = document.getElementById('title-bar-max');
    if (!closeBtn || !minBtn || !maxBtn) return;

    var group = document.createElement('div');
    group.className = 'traffic-light-group';
    group.appendChild(closeBtn);
    group.appendChild(minBtn);
    group.appendChild(maxBtn);

    leftContainer.insertBefore(group, leftContainer.firstChild);
  }


  // Logo 彩蛋：点击标题栏 Logo 进入 osu 风格的全窗口 Logo 画面。
  // 画面本身（全窗口状态、节拍包络、频谱环）由正在播放页负责，这里只转发点击。
  function _bindLogoEgg() {
    var logo = document.getElementById('title-bar-logo');
    if (!logo) return;
    logo.addEventListener('click', function () {
      if (App.nowPlaying && App.nowPlaying.toggleLogoEgg) {
        App.nowPlaying.toggleLogoEgg(logo);
      }
    });
  }


  function _bindMiniWindowButton() {
    var miniBtn = document.getElementById('title-bar-mini');
    if (!miniBtn) return;
    miniBtn.addEventListener('click', function () {
      if (window.__electronAPI) {
        window.__electronAPI.invoke('toggle_floating_window');
      }
    });
  }

  // ── 桌面歌词开关 ────────────────────────────────────────────────
  // 唯一入口。真相在设置里（desktop_lyrics），所以按下状态只做"镜像"：
  // 点击后本地先切，落盘回来的 settings_changed 再校准（主进程说了算）。
  var _desktopLyricsOn = false;

  function _paintDesktopLyrics() {
    var btn = document.getElementById('title-bar-desktop-lyrics');
    if (!btn) return;
    btn.setAttribute('aria-pressed', _desktopLyricsOn ? 'true' : 'false');
  }

  function _bindDesktopLyricsButton() {
    var btn = document.getElementById('title-bar-desktop-lyrics');
    if (!btn) return;

    btn.addEventListener('click', function () {
      _desktopLyricsOn = !_desktopLyricsOn;
      _paintDesktopLyrics();
      if (App.utils && App.utils.call) {
        App.utils.call('save_settings', JSON.stringify({ desktop_lyrics: _desktopLyricsOn }));
      }
    });

    if (App.utils && App.utils.call) {
      App.utils.call('get_settings').then(function (res) {
        var s = null;
        try { s = JSON.parse(res); } catch (e) { return; }
        if (s && typeof s.desktop_lyrics !== 'undefined') {
          _desktopLyricsOn = !!s.desktop_lyrics;
          _paintDesktopLyrics();
        }
      }).catch(function () { });
    }
  }

  // 设置被别处改动（设置页的子项、桌面歌词工具条里的关闭）时同步按钮状态。
  function syncDesktopLyrics(enabled) {
    if (typeof enabled !== 'boolean') return;
    _desktopLyricsOn = enabled;
    _paintDesktopLyrics();
  }


  function _bindWindowControls() {
    var minBtn = document.getElementById('title-bar-min');
    var maxBtn = document.getElementById('title-bar-max');
    var closeBtn = document.getElementById('title-bar-close');

    if (minBtn) {
      minBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('minimize_window');
        }
      });
    }

    if (maxBtn) {
      maxBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('maximize_window');
        }
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('close_window');
        }
      });
    }
  }


  function _bindBackButton() {
    var backBtn = document.getElementById('title-bar-back');
    if (!backBtn) return;

    backBtn.addEventListener('click', function () {
      if (App.goBack) {
        App.goBack();
      }
      _updateBackButton();
    });
  }


  function _bindDoubleClick() {
    if (_isMac) return; // macOS 原生 hiddenInset 标题栏会自动按系统设置缩放或最小化
    var titleBar = document.getElementById('title-bar');
    if (!titleBar) return;

    titleBar.addEventListener('dblclick', function (e) {
      if (e.target.closest('.title-bar-btn')) return;
      // Logo 彩蛋期间连点 Logo 的第二下不要顺带把窗口最大化
      if (App.nowPlaying && App.nowPlaying.isLogoEggActive && App.nowPlaying.isLogoEggActive()) return;
      if (window.__electronAPI) {
        window.__electronAPI.invoke('maximize_window');
      }
    });
  }


  function _loadVersionInfo() {
    var versionEl = document.getElementById('title-bar-version');

    if (!versionEl) return;

    if (App.utils && App.utils.call) {
      App.utils.call('get_app_info').then(function (res) {
        var info;
        try { info = JSON.parse(res); } catch (e) { return; }

        if (versionEl && info.version) {
          versionEl.textContent = '' + info.version;
        }
      });
    }
  }


  function _updateBackButton() {
    var backBtn = document.getElementById('title-bar-back');
    if (!backBtn) return;

    var history = App.navHistory || [];
    var canGoBack = history.length > 1;
    if (App.state && App.state.currentPage === 'settings') canGoBack = true;
    backBtn.disabled = !canGoBack;
    backBtn.style.opacity = canGoBack ? '' : '0.4';
    backBtn.style.pointerEvents = canGoBack ? '' : 'none';
  }


  window.__updateMaximizedState = function (isMaximized) {
    document.body.classList.toggle('window-maximized', !!isMaximized);
    if (_isWin) {
      _setGlyph('title-bar-max-icon', isMaximized ? MDL2.restore : MDL2.maximize);
    } else {
      _setSvg('title-bar-max-icon', isMaximized ? TRAFFIC_SVG.restore : TRAFFIC_SVG.maximize);
    }
  };


  window.__updateFullscreenState = function (isFullscreen) {
    document.body.classList.toggle('window-fullscreen', !!isFullscreen);
  };


  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  App.titlebar = {
    init: init,
    updateBackButton: _updateBackButton,
    syncDesktopLyrics: syncDesktopLyrics,
    toggleTrafficLights: function () {
      var isOn = document.body.classList.toggle('platform-non-win');
      if (isOn) {
        if (!document.querySelector('.traffic-light-group')) {
          _rearrangeTrafficLights();
        }
      } else {
        var group = document.querySelector('.traffic-light-group');
        if (group) {
          var right = document.querySelector('.title-bar-right');
          if (right) {
            var settings = right.querySelector('.title-bar-settings');
            var min = group.querySelector('#title-bar-min');
            var max = group.querySelector('#title-bar-max');
            var close = group.querySelector('#title-bar-close');
            if (settings) right.insertBefore(min, settings.nextSibling);
            if (min) right.insertBefore(max, min.nextSibling);
            if (max) right.insertBefore(close, max.nextSibling);
            group.remove();
          }
        }
      }
      _applyIcons();
      return isOn;
    },
  };
})();
