(function () {
  'use strict';

  window.App = window.App || {};
  const cm = {};
  window.App.contextMenu = cm;

  let overlayEl;
  let scrimEl;
  let menuContainer;
  let submenuEl;
  let submenuGeneration = 0;

  const SUBMENU_HIDE_DELAY = 380;
  const SUBMENU_GRACE = 320;
  const SUBMENU_HARD_CAP = 1800;
  let submenuTickTimer = null;
  let submenuAnchor = null;
  let submenuArmTime = 0;
  let submenuDeadline = 0;
  const lastMouse = { x: 0, y: 0 };

  // 人声控制只挂在正在播放页的「更多」菜单里：开关 / 人声音量 / 分离状态
  const _vocal = { enabled: false, volume: 100, status: null };
  let _vocalUi = null;

  document.addEventListener('mousemove', function (e) {
    lastMouse.x = e.clientX;
    lastMouse.y = e.clientY;
  }, { passive: true, capture: true });

  function _signTri(p1, p2, p3) {
    return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  }

  function _pointInTriangle(p, a, b, c) {
    var d1 = _signTri(p, a, b), d2 = _signTri(p, b, c), d3 = _signTri(p, c, a);
    var hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    var hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  }

  function _pointerTowardSubmenu() {
    if (!submenuAnchor || !submenuEl || submenuEl.style.display === 'none') return false;
    var r = submenuEl.getBoundingClientRect();
    var menuR = menuContainer.getBoundingClientRect();
    if (r.width === 0 || menuR.width === 0) return false;
    var submenuRight = (r.left + r.right) / 2 >= (menuR.left + menuR.right) / 2;
    var edgeX = submenuRight ? r.left : r.right;
    return _pointInTriangle(lastMouse, submenuAnchor,
      { x: edgeX, y: r.top }, { x: edgeX, y: r.bottom });
  }

  function _cancelSubmenuHide() {
    if (submenuTickTimer) { clearTimeout(submenuTickTimer); submenuTickTimer = null; }
    submenuAnchor = null;
  }

  function _armSubmenuHide() {
    if (submenuTickTimer) { clearTimeout(submenuTickTimer); submenuTickTimer = null; }
    submenuAnchor = { x: lastMouse.x, y: lastMouse.y };
    submenuArmTime = performance.now();
    submenuDeadline = submenuArmTime + SUBMENU_HIDE_DELAY;
    submenuTickTimer = setTimeout(_submenuHideTick, 110);
  }

  function _submenuHideTick() {
    submenuTickTimer = null;
    var now = performance.now();
    if (now >= submenuDeadline) { _hideSubmenu(); return; }
    if (_pointerTowardSubmenu()) {
      submenuDeadline = Math.min(submenuDeadline + SUBMENU_GRACE, submenuArmTime + SUBMENU_HARD_CAP);
    }
    submenuTickTimer = setTimeout(_submenuHideTick, 110);
  }

  function init() {
    overlayEl = document.createElement('div');
    overlayEl.className = 'context-menu-layer';
    overlayEl.style.display = 'none';

    menuContainer = document.createElement('div');
    menuContainer.className = 'context-menu-container mdx';
    overlayEl.appendChild(menuContainer);

    submenuEl = document.createElement('div');
    submenuEl.className = 'context-submenu mdx';
    submenuEl.style.display = 'none';
    overlayEl.appendChild(submenuEl);

    document.body.appendChild(overlayEl);

    // 压暗层：固定在页面与菜单之间（z-index 9998 < 9999），只负责视觉，
    // 不吃点击——点击由 .context-menu-layer.open 接管
    scrimEl = document.createElement('div');
    scrimEl.className = 'context-menu-scrim';
    document.body.appendChild(scrimEl);

    overlayEl.addEventListener('mousedown', function(e) {
      if (e.target === overlayEl) {
        hide();
      }
    });

    document.addEventListener('contextmenu', function(e) {
      lastMouse.x = e.clientX;
      lastMouse.y = e.clientY;
      var coverEl = e.target.closest('#np-cover, #np-cover-img, #np-mini-cover, #np-mini-cover-img, .mini-player-cover');
      if (coverEl) {
        var track = App.state && App.state.currentTrack;
        if (track && track.has_cover) {
          e.preventDefault();
          showCover(e.clientX, e.clientY, track, coverEl);
          return;
        }
      }
      const albumCard = e.target.closest('.album-card');
      if (albumCard && albumCard._albumData) {
        e.preventDefault();
        showAlbum(e.clientX, e.clientY, albumCard._albumData, albumCard);
        return;
      }
      const trackRow = e.target.closest('.track-row');
      if (trackRow && trackRow._trackData) {
        e.preventDefault();
        if (!App.selection || !App.selection.isSelected(trackRow._trackData.id)) {
          if (App.selection) App.selection.selectOnly(trackRow._trackData, trackRow);
        }
        show(e.clientX, e.clientY, trackRow._trackData, { sourceEl: trackRow });
      } else {
        e.preventDefault();
        hide();
      }
    });

    submenuEl.addEventListener('mouseenter', function () {
      _cancelSubmenuHide();
    });
    submenuEl.addEventListener('mouseleave', function () {
      _armSubmenuHide();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && overlayEl.classList.contains('open')) hide();
    });
  }

  function hide() {
    if (!overlayEl || overlayEl.style.display === 'none') { _hideSubmenu(); return; }
    _vocalUi = null;
    _hideSubmenu();
    document.dispatchEvent(new CustomEvent('context-menu-closed'));
    // 关闭时真控件的展开态会立刻变（aria-expanded=false），快照要跟上，
    // 否则缩回结束交接的那一刻按钮底色会跳一下
    _syncGhostState();
    if (_closing) return;
    _closing = true;
    // 收起动画一开始就撤压暗层（0.18s 淡出，和壳缩回同时结束），不跟到 _hardHide
    if (scrimEl) scrimEl.classList.remove('open');
    // FlClash 没有遮罩可淡出：barrierColor 为 null，modal barrier 一直留到路由
    // 真正弹出为止，所以这里也不摘 .open（收起途中点击仍被吃掉，不会穿透到页面）
    if (_reducedMotion() || !_lastRect) {
      _hardHide();
      return;
    }
    _closeShell();
  }

  // ── 弹出动画 / 定位：1:1 移植 FlClash ────────────────────────────────
  // 真源：concord-net/FlClash → 子模块 plugins/prism_ui（chen08209/prism_ui
  // @cae9a43）→ lib/popup.dart 的 AnchoredPopupRoute + _RenderPopupMorph +
  // _PopupLayoutDelegate。下面每个常量都对应那边的一个同名常量，**不要再按
  // 「看着太快」自行调频**——弹簧是按 450ms 标定的，压缩时间轴会把位移挤进
  // 前几帧，看着像硬切。
  //
  // 展开：一条弹簧把壳从锚点处「41% 锚框短边（点按则 0）的小方块」弹到菜单框，
  // 壳的高度先从卡片宽度起步再长到卡片高度；圆角初始是胶囊，由第二条弹簧在
  // 落位时收成菜单圆角（_cardRadius=24）；内容跟着壳按宽度比一起缩放，被壳的
  // 圆角裁切，透明度跟着弹簧走，并用 4px → 0 的 blur 由虚到实。
  var _SCREEN_MARGIN = 16;          // _screenMargin
  var _ANCHOR_OVERLAP = 8;          // _anchorOverlap
  var _CARD_INSET = 8;              // _cardInset
  var _ITEM_RADIUS = 16;            // _itemRadius = AppCorner.md
  var _CARD_RADIUS = _ITEM_RADIUS + _CARD_INSET;   // _cardRadius = 24
  var _PLATTER_IN_CONTROL = 0.41;   // _platterInControl
  var _CORNERS_REACH_PER_WIDTH = 0.48;
  var _CORNERS_DELAY = 0.07;
  var _OPEN_CONTENT_BLUR = 4.0;
  var _OPEN_BLUR_BUMP = 1.9;
  var _BLUR_BUMP_PEAK = 0.069;
  var _BLUR_BUMP_SHARP = 2.1;
  var _UNSEEN_BLUR = 0.1;
  var _DISMISS_SCALE = 0.8;         // _dismissScale
  var _OPEN_SECONDS = 0.45;         // _openDuration
  var _SHRINK_SECONDS = 0.2;        // _shrinkDuration（无 sourceImage 的收起）
  // _open = SpringDescription.withDampingRatio(mass: 1, stiffness: 400, ratio: 0.754)
  var _OPEN_OMEGA = Math.sqrt(400); // ωn = √(k/m) = 20
  var _OPEN_ZETA = 0.754;
  // _corners = SpringDescription.withDampingRatio(mass: 1, stiffness: 324, ratio: 0.75)
  var _CORNERS_OMEGA = Math.sqrt(324); // 18
  var _CORNERS_ZETA = 0.75;
  // 缩回源控件那条路径（_RenderPopupMorph 的 sourceImage != null 分支）
  // dropletSpring = SpringDescription.withDampingRatio(mass: 1, stiffness: 165, ratio: 0.8)
  var _DROPLET_OMEGA = Math.sqrt(165); // 12.845
  var _DROPLET_ZETA = 0.8;
  var _DROPLET_SHARE = 0.25;        // _dropletShare
  var _DROPLET_BLEND = 28.0;        // _dropletBlend
  var _DROPLET_CONTENT_OUT = 0.1;   // _dropletContentOut
  var _DROPLET_GLYPH_IN = 0.47;     // _dropletGlyphIn
  var _GLYPH_UNDER_AT = 0.25;       // _glyphUnderAt
  var _MAX_CONTENT_BLUR = 8.0;      // _maxContentBlur
  var _RIM_DEPTH = 8.0;             // _rimDepth
  var _DISMISS_SECONDS = 0.5;       // _dismissDuration（有源控件时的收起）

  var _morphState = null;
  var _lastRect = null;     // 菜单最终框（视口坐标）
  var _lastSource = null;   // 锚点框
  var _lastList = null;
  var _lastPad = 8;         // 菜单正常状态下的内边距（动画时壳的 padding 会临时归零）
  var _openT = 0;           // 当前展开进度对应的时间（秒）
  var _card = null;
  var _closing = false;
  var _ghostEl = null;      // 源控件快照（克隆节点，盖在壳上方）
  var _sourceEl = null;     // 被快照顶替的真控件
  var _sourceHiddenStyle = '';

  function _reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function _shellPad() {
    return parseFloat(getComputedStyle(menuContainer).paddingLeft) || 8;
  }
  function _clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function _clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function _lerp(a, b, t) { return a + (b - a) * t; }

  // Flutter Curves.easeOut = Cubic(0.0, 0.0, 0.58, 1.0)
  function _cubicBezier(x1, y1, x2, y2) {
    var cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    var cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    function sampleX(t) { return ((ax * t + bx) * t + cx) * t; }
    function sampleY(t) { return ((ay * t + by) * t + cy) * t; }
    function sampleDX(t) { return (3 * ax * t + 2 * bx) * t + cx; }
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      var t = x;
      for (var i = 0; i < 8; i++) {
        var dx = sampleX(t) - x;
        if (Math.abs(dx) < 1e-6) return sampleY(t);
        var d = sampleDX(t);
        if (Math.abs(d) < 1e-6) break;
        t -= dx / d;
      }
      var lo = 0, hi = 1;
      t = x;
      for (var j = 0; j < 32; j++) {
        var v = sampleX(t);
        if (Math.abs(v - x) < 1e-6) break;
        if (v < x) lo = t; else hi = t;
        t = (lo + hi) / 2;
      }
      return sampleY(t);
    };
  }
  var _easeOut = _cubicBezier(0, 0, 0.58, 1);
  var _easeIn = _cubicBezier(0.42, 0, 1, 1);          // Flutter Curves.easeIn
  var _glyphCurve = _cubicBezier(0.25, 0.1, 0.25, 1); // _dropletGlyphCurve

  // 阻尼弹簧的解析解（与 Flutter SpringSimulation 同一公式）
  function _springAt(t, w0, zeta) {
    if (t <= 0) return 0;
    var wd = w0 * Math.sqrt(1 - zeta * zeta);
    var decay = Math.exp(-zeta * w0 * t);
    return 1 - decay * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t));
  }
  function _riseAndFall(t, peak, sharp) {
    if (t <= 0) return 0;
    var x = t / peak;
    return Math.pow(x, sharp) * Math.exp(sharp * (1 - x));
  }

  function _stopMorph() {
    if (_morphState) { cancelAnimationFrame(_morphState.raf); _morphState = null; }
  }
  function _clearShellSize() {
    menuContainer.style.width = '';
    menuContainer.style.height = '';
    menuContainer.style.borderRadius = '';
    menuContainer.style.removeProperty('--cm-radius');
    menuContainer.style.removeProperty('--cm-shell-alpha');
  }
  function _clearListInline(listEl) {
    if (!listEl) return;
    listEl.style.transform = '';
    listEl.style.transformOrigin = '';
    listEl.style.width = '';
    listEl.style.flex = '';
    listEl.style.opacity = '';
    listEl.style.filter = '';
  }

  function _buildCard(rect, source) {
    return {
      left: rect.left, top: rect.top, w: rect.width, h: rect.height,
      cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2,
      ax: source.left + source.width / 2, ay: source.top + source.height / 2,
      aw: source.width, ah: source.height,
      // 有源控件 → 走 sourceImage 那条（液滴＋缩回按钮）路径
      hasSource: !!(source && source.el),
      // _platterInControl * anchor.shortestSide / card.width（点按锚点为 0）
      startScale: rect.width
        ? (_PLATTER_IN_CONTROL * Math.min(source.width, source.height)) / rect.width
        : 0,
      // _beyondRound(anchor)：锚框比正圆多出来的部分，壳与它相接时保持原形
      beyondW: Math.max(0, source.width - source.height),
      beyondH: Math.max(0, source.height - source.width),
      pad: _lastPad,
    };
  }

  // _RenderPopupMorph._openingOf：t 时刻的壳（platter）与液滴（droplet）
  function _openingAt(t) {
    var g = _card;
    var p = _springAt(t, _OPEN_OMEGA, _OPEN_ZETA);   // 欠阻尼，允许过冲
    var scale = g.startScale + (1 - g.startScale) * p;
    // 条带形锚点（整行 / hero）从「这条带的厚度」起步：FlClash 的 heightT 以
    // card.width 起算是给方形小控件的近似，套到 15:1 的整行上会先鼓成一颗比行
    // 高一倍的胶囊，看着像「一行嵌进一块板」
    var fromHeight = g.aw > g.ah * 2.5 ? g.ah : g.w;
    var heightT = fromHeight + (g.h - fromHeight) * p;
    var rest = _clamp01(1 - p);
    var plW = Math.max(0, g.w * scale + g.beyondW * rest);
    var plH = Math.max(0, heightT * scale + g.beyondH * rest);
    var cx = g.ax + (g.cx - g.ax) * p;
    var cy = g.ay + (g.cy - g.ay) * p;
    var droplet = null;
    if (g.hasSource) {
      // 壳朝控件方向先「让开」半程，否则两颗形状会分家
      var toCard = g.cy - g.ay;
      var dist = Math.abs(toCard);
      cy += (toCard < 0 ? -1 : 1) *
        (Math.min(1, dist / 30) * 23 + 0.124 * dist) * _riseAndFall(t, 0.098, 3.3);
      // 液滴：从整颗控件缩到 25%，沉进卡片内圈
      var extent = 1 + (_DROPLET_SHARE - 1) * p;
      var inset = Math.max(g.aw, g.ah) * _DROPLET_SHARE / 2 + _DROPLET_BLEND + _RIM_DEPTH;
      var innerL = g.left + inset, innerT = g.top + inset;
      var innerR = g.left + g.w - inset, innerB = g.top + g.h - inset;
      var sunkX = g.ax + (g.cx - g.ax) * _DROPLET_SHARE;
      var sunkY = g.ay + (g.cy - g.ay) * _DROPLET_SHARE;
      var empty = innerR <= innerL || innerB <= innerT;
      var tx = empty ? g.cx : _clamp(sunkX, innerL, innerR);
      var ty = empty ? g.cy : _clamp(sunkY, innerT, innerB);
      droplet = {
        cx: g.ax + (tx - g.ax) * p,
        cy: g.ay + (ty - g.ay) * p,
        w: Math.max(0, g.aw * extent),
        h: Math.max(0, g.ah * extent),
      };
    }
    // 圆角：_cardRadius + card.width × 0.48 × _corners.x(t − 0.07)，1 → 0，
    // 欠阻尼同样允许下冲（FlClash 不夹，收方即止）
    var cornerV = 1 - _springAt(Math.max(0, t - _CORNERS_DELAY), _CORNERS_OMEGA, _CORNERS_ZETA);
    var corners = _CARD_RADIUS + g.w * _CORNERS_REACH_PER_WIDTH * cornerV;
    // 🔴 快照什么时候被壳「吸收」要跟锚点大小走：FlClash 的 _glyphUnderAt = 0.25 是给
    // 小控件调的，整行这种大锚点若也在 25% 就消失，中段只剩一颗空胶囊 + 被裁的菜单。
    // 大锚点让快照跟着液滴一路缩到贴近壳边再化掉（上限 0.85，别拖到最后一帧）。
    var underAt = Math.min(0.85, Math.max(_GLYPH_UNDER_AT,
      Math.max(g.aw, g.ah) / (g.w * 1.15)));
    var settled = _clamp01(p);
    return {
      w: plW, h: plH, cx: cx, cy: cy, heightT: heightT, scale: scale,
      radius: Math.max(0, Math.min(heightT / 2, corners) * scale),
      settled: settled,
      glyph: 1 - Math.min(1, settled / underAt),
      droplet: droplet,
    };
  }

  // 内容跟着壳缩放：卡片中心对到壳中心，壳在动画期间 padding 为 0，按内容框补偿
  function _setContent(plW, plH, scale, opacity, blur) {
    var list = _lastList;
    if (!list) return;
    var g = _card;
    list.style.transformOrigin = '0 0';
    list.style.transform = 'translate3d(' +
      (plW / 2 + scale * (g.pad - g.w / 2)) + 'px,' +
      (plH / 2 + scale * (g.pad - g.h / 2)) + 'px,0) scale(' + scale + ')';
    list.style.opacity = String(opacity);
    list.style.filter = blur >= _UNSEEN_BLUR ? 'blur(' + blur.toFixed(2) + 'px)' : '';
  }

  // 把壳与内容摆到 t 时刻的样子（_paintFrame）
  function _applyFrame(t) {
    var g = _card;
    if (!g) return;
    var o = _openingAt(t);
    var settled = o.settled;

    menuContainer.style.left = (o.cx - o.w / 2) + 'px';
    menuContainer.style.top = (o.cy - o.h / 2) + 'px';
    menuContainer.style.width = o.w + 'px';
    menuContainer.style.height = o.h + 'px';
    menuContainer.style.borderRadius = o.radius + 'px';
    menuContainer.style.setProperty('--cm-radius', o.radius + 'px');
    // fill = lerp(sourceColor, surfaceColor, settled)：本项目没有源控件底色，
    // 壳的底板/光晕按同一个 settled 由虚到实
    menuContainer.style.setProperty('--cm-shell-alpha', String(settled));

    // 内容按弹簧 scale 等比缩放。FlClash 写的是 platter.width / size.width，对紧凑
    // 锚点两者恒等（beyond = 0）；但整行这种宽锚点 beyond 会把内容放大好几倍
    var s = o.scale;
    _setContent(o.w, o.h, s, settled, Math.sqrt(
      Math.pow(_OPEN_CONTENT_BLUR * (1 - settled), 2) +
      Math.pow(_OPEN_BLUR_BUMP * _riseAndFall(t, _BLUR_BUMP_PEAK, _BLUR_BUMP_SHARP), 2)));

    // 源控件快照：跟着液滴走，按 underAt 被壳吸收（大锚点吸收得晚）
    if (o.droplet) {
      var under = 1 - o.glyph;
      _applyGhost(o.droplet, o.glyph, _OPEN_CONTENT_BLUR * under);
    }
  }

  // ── 源控件快照（FlClash 的 sourceImage）──────────────────────────────
  // FlClash 把按钮 toImageSync() 成位图，再画进液滴里；DOM 里等价的做法是克隆
  // 节点：真控件先 opacity 0（_sourceHidden），快照接管它的位置与外观，
  // 最后在路由收起的那一刻交还给真控件。
  function _mountGhost() {
    _dropGhost();
    var src = _lastSource;
    if (!src || !src.el) return;
    var el = src.el;
    var ghost = el.cloneNode(true);
    // 克隆里不能再留 id：菜单打开期间快照和原节点同时存在，重复 id 会坑别的 getElementById
    var dups = ghost.querySelectorAll ? ghost.querySelectorAll('[id]') : [];
    for (var i = 0; i < dups.length; i++) dups[i].removeAttribute('id');
    ghost.removeAttribute('id');
    ghost.className = (el.className || '') + ' cm-source-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.tabIndex = -1;
    // 克隆在浮层里，父级选择器（首/末行的圆角）和 :hover 状态都丢了 →
    // 把这两项直接从当前计算值抄过来，交接时才不会跳
    var cs = getComputedStyle(el);
    ghost.style.borderRadius = cs.borderRadius;
    ghost.style.backgroundColor = cs.backgroundColor;
    ghost.style.position = 'fixed';
    ghost.style.left = src.left + 'px';
    ghost.style.top = src.top + 'px';
    ghost.style.width = src.width + 'px';
    ghost.style.height = src.height + 'px';
    ghost.style.margin = '0';
    ghost.style.pointerEvents = 'none';
    ghost.style.transformOrigin = '50% 50%';
    ghost.style.willChange = 'transform, opacity';
    // 源控件隐藏只在「紧凑控件被菜单盖住」时才做（⋯ 按钮）；列表条目/卡片/封面
    // 被整条隐藏会在列表里留个空洞，只做快照就够了
    if (src.hide) {
      _sourceHiddenStyle = el.style.opacity;
      el.style.opacity = '0';
      _sourceEl = el;
    }
    _ghostEl = ghost;
    overlayEl.appendChild(ghost);
  }

  function _dropGhost() {
    if (_ghostEl && _ghostEl.parentNode) _ghostEl.parentNode.removeChild(_ghostEl);
    _ghostEl = null;
    if (_sourceEl) {
      _sourceEl.style.opacity = _sourceHiddenStyle || '';
      _sourceEl = null;
      _sourceHiddenStyle = '';
    }
  }

  // 快照按比例缩放整颗控件（drawImageRect 到液滴框），不是改宽高，
  // 否则字号/图标不会跟着缩，和 FlClash 的位图缩放长得不一样
  // 快照跟随真控件的展开态（aria-expanded 决定按钮底色）
  function _syncGhostState() {
    if (!_ghostEl || !_sourceEl) return;
    var v = _sourceEl.getAttribute('aria-expanded');
    if (v == null) _ghostEl.removeAttribute('aria-expanded');
    else _ghostEl.setAttribute('aria-expanded', v);
  }

  function _applyGhost(droplet, opacity, blur) {
    var el = _ghostEl;
    if (!el || !_lastSource) return;
    var src = _lastSource;
    var k = src.width ? droplet.w / src.width : 0;
    var dx = droplet.cx - (src.left + src.width / 2);
    var dy = droplet.cy - (src.top + src.height / 2);
    el.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + k + ')';
    el.style.opacity = String(opacity);
    el.style.filter = blur >= _UNSEEN_BLUR ? 'blur(' + blur.toFixed(2) + 'px)' : '';
    el.style.visibility = opacity <= 0.001 ? 'hidden' : '';
  }

  function _settleOpen() {
    _stopMorph();
    if (!_lastRect) return;
    _openT = _OPEN_SECONDS;
    menuContainer.style.left = _lastRect.left + 'px';
    menuContainer.style.top = _lastRect.top + 'px';
    menuContainer.style.transform = '';
    menuContainer.style.transformOrigin = '';
    menuContainer.style.opacity = '';
    menuContainer.style.padding = '';
    _clearShellSize();
    _clearListInline(_lastList);
    _card = null;
  }

  function _hardHide() {
    _stopMorph();
    _dropGhost();
    overlayEl.classList.remove('open');
    overlayEl.style.display = 'none';
    if (scrimEl) scrimEl.classList.remove('open');
    menuContainer.style.transform = '';
    menuContainer.style.transformOrigin = '';
    menuContainer.style.opacity = '';
    menuContainer.style.padding = '';
    _clearShellSize();
    _clearListInline(_lastList);
    _card = null;
    _openT = 0;
    _closing = false;
  }

  // 展开：从锚点那一小块弹成菜单
  function _pour(to, listEl, sourceRect) {
    _lastRect = { left: to.left, top: to.top, width: to.width, height: to.height };
    _lastSource = sourceRect;
    _lastList = listEl;
    _lastPad = _shellPad();
    _openT = 0;
    _closing = false;
    _card = _buildCard(_lastRect, _lastSource);

    if (_reducedMotion()) { _settleOpen(); return; }

    // 只有紧凑控件（会被菜单整个盖住）才用快照顶替；列表条目/卡片/封面被缩回时
    // 壳本身就收成它们那条形，再叠一份快照只会看到"一整行的回声"
    if (_card.hasSource && _lastSource.hide) _mountGhost();

    listEl.style.flex = 'none';
    listEl.style.width = (to.width - _lastPad * 2) + 'px';
    // 动画期间壳的 padding 归零，8px 的内边距不会托住一颗「最小方块」
    menuContainer.style.padding = '0px';
    _applyFrame(0);

    var t0 = performance.now();
    var state = { raf: 0 };
    _morphState = state;
    function frame(now) {
      if (_morphState !== state) return;
      var t = (now - t0) / 1000;
      if (t >= _OPEN_SECONDS) { _morphState = null; _settleOpen(); return; }
      _openT = t;
      _applyFrame(t);
      state.raf = requestAnimationFrame(frame);
    }
    state.raf = requestAnimationFrame(frame);
  }

  // 收起（_RenderPopupMorph.paint 的 reverse 分支，sourceImage == null）：
  // 展开帧在开始收起的那一刻**冻结**（不倒放路径），整体朝锚点缩到 _dismissScale
  // 并淡出；dismissal 线性走满 _shrinkDuration——didPop 用 1/value 抵消了
  // AnimationController「按已走比例反向」的缩放，所以展开到哪一步收起都是 200ms。
  function _closeShell() {
    if (!_lastRect || !_lastSource) { _hardHide(); return; }
    _card = _buildCard(_lastRect, _lastSource);
    if (_card.hasSource) { _closeReturn(); return; }
    var duration = _SHRINK_SECONDS * 1000;
    var t0 = performance.now();
    var state = { raf: 0 };
    _morphState = state;   // 顶掉展开循环：它下一帧发现 state 变了就自己退出
    function frame(now) {
      if (_morphState !== state) return;
      var k = _clamp01((now - t0) / duration);
      var shrink = _easeOut(k);
      // 缩放原点＝锚点中心，夹在当前壳框内（FlClash 夹的是卡片框）
      var ox = _clamp(_lastSource.left + _lastSource.width / 2 - menuContainer.offsetLeft,
        0, menuContainer.offsetWidth);
      var oy = _clamp(_lastSource.top + _lastSource.height / 2 - menuContainer.offsetTop,
        0, menuContainer.offsetHeight);
      menuContainer.style.transformOrigin = ox + 'px ' + oy + 'px';
      menuContainer.style.transform = 'scale(' + (1 + (_DISMISS_SCALE - 1) * shrink) + ')';
      menuContainer.style.opacity = String(1 - shrink);
      if (k >= 1) { _hardHide(); return; }
      state.raf = requestAnimationFrame(frame);
    }
    state.raf = requestAnimationFrame(frame);
  }

  // 缩回源控件（_RenderPopupMorph._paintReturn）：壳带着液滴落回按钮——
  // 壳先朝控件「让开」再收缩，内容在 0.1s 内模糊淡出，液滴长回控件大小并轻抬，
  // 快照由 0.2 亮到 1，最后由真控件无缝接管（FlClash 在 dismissed 时才 reveal）。
  function _closeReturn() {
    var g = _card;
    if (!g || !_lastRect || !_lastSource) { _hardHide(); return; }
    var opening = _openT < _OPEN_SECONDS ? _openingAt(_openT) : null;   // 冻结帧
    var from = opening
      ? { cx: opening.cx, cy: opening.cy, w: opening.w, h: opening.h }
      : { cx: g.cx, cy: g.cy, w: g.w, h: g.h };
    var fromRadius = opening ? opening.radius : _CARD_RADIUS;
    var fromDroplet = (opening && opening.droplet) || {
      cx: _lerp(from.cx, g.ax, _DROPLET_SHARE),
      cy: _lerp(from.cy, g.ay, _DROPLET_SHARE),
      w: g.aw * _DROPLET_SHARE,
      h: g.ah * _DROPLET_SHARE,
    };
    var duration = _DISMISS_SECONDS;
    // 🔴 壳会缩到比内边距还小：border-box 下 width 会被 2×8px 撑成 16px 地板，
    // 必须像展开时一样把 padding 归零（内容位置由 _setContent 用 g.pad 补偿）
    menuContainer.style.padding = '0px';
    var t0 = performance.now();
    var state = { raf: 0 };
    _morphState = state;
    function frame(now) {
      if (_morphState !== state) return;
      var time = Math.min(duration, (now - t0) / 1000);
      // 弹簧落位后还会有轻微余振，用 easeIn 在最后 0.1s 收掉，让控件精确接管液滴
      var ringing = 1 - _easeIn(_clamp01((time - 0.4) / 0.1));
      var progress = 1 + (_springAt(time, _DROPLET_OMEGA, _DROPLET_ZETA) - 1) * ringing;
      var toCard = from.cy - g.ay;
      var away = toCard < 0 ? -1 : 1;
      var dip = Math.min(0.21 * Math.abs(toCard), 22) * _riseAndFall(time, 0.072, 2.4);
      var lift = Math.min(0.25 * Math.abs(toCard), 19) * _riseAndFall(time, 0.176, 4.9);
      var scale = _lerp(1, _PLATTER_IN_CONTROL * Math.min(g.aw, g.ah) / Math.max(from.w, from.h), progress);
      var beyondK = _clamp01(progress);
      var plW = Math.max(0, from.w * scale + g.beyondW * beyondK);
      var plH = Math.max(0, _lerp(from.h, from.w, progress) * scale + g.beyondH * beyondK);
      var cx = _lerp(from.cx, g.ax, progress);
      var cy = _lerp(from.cy, g.ay, progress) + away * dip * ringing;
      var radius = Math.max(0, _lerp(fromRadius, from.w / 2, progress) * scale);
      var remaining = _clamp01(1 - progress);

      menuContainer.style.left = (cx - plW / 2) + 'px';
      menuContainer.style.top = (cy - plH / 2) + 'px';
      menuContainer.style.width = plW + 'px';
      menuContainer.style.height = plH + 'px';
      menuContainer.style.borderRadius = radius + 'px';
      menuContainer.style.setProperty('--cm-radius', radius + 'px');
      // 底板朝控件色退去（fill = lerp(surfaceColor, sourceColor, progress)）
      menuContainer.style.setProperty('--cm-shell-alpha', String(remaining));

      var reveal = (opening ? opening.settled : 1) *
        (1 - _easeOut(_clamp01(time / _DROPLET_CONTENT_OUT)));
      _setContent(plW, plH,
        Math.min(g.w ? plW / g.w : 0, g.h ? plH / g.h : 0),
        reveal, _MAX_CONTENT_BLUR * (1 - reveal));

      _applyGhost({
        cx: _lerp(fromDroplet.cx, g.ax, progress),
        cy: _lerp(fromDroplet.cy, g.ay, progress) - away * lift * ringing,
        w: _lerp(fromDroplet.w, g.aw, progress),
        h: _lerp(fromDroplet.h, g.ah, progress),
      }, _lerp(0.2, 1, _glyphCurve(_clamp01(time / _DROPLET_GLYPH_IN))), 0);

      if (time >= duration) { _hardHide(); return; }
      state.raf = requestAnimationFrame(frame);
    }
    state.raf = requestAnimationFrame(frame);
  }

  // 锚点：有锚点按钮就用按钮框（FlClash 的 anchorOf），否则是点按处的零尺寸锚点；
  // 带 sourceEl 的走「快照 + 缩回控件」那条路径
  function _sourceRect(x, y, opts) {
    if (opts && opts.anchorRect) {
      var r = opts.anchorRect;
      // 调用方传的是 { left, right, top, bottom }，不一定带 width/height
      var w = r.width != null ? r.width : (r.right - r.left);
      var h = r.height != null ? r.height : (r.bottom - r.top);
      return { left: r.left, top: r.top, right: r.left + w, bottom: r.top + h,
               width: w, height: h, el: opts.sourceEl || null };
    }
    return { left: x, top: y, right: x, bottom: y, width: 0, height: 0, el: null };
  }

  // 元素框：菜单从哪个条目/控件弹出来，就用它的框当形态锚点（快照 + 缩回它）
  function _elementRect(el, fallback, hide) {
    if (!el || !el.getBoundingClientRect) return fallback;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return fallback;
    // 有元素就顶替：快照与源控件像素一致，交接看不见；原位留空正是
    // iOS「把条目抬起来」的语义（不是漏了个洞）
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom,
             width: r.width, height: r.height, el: el, hide: hide !== false };
  }

  // ── 定位：_PopupLayoutDelegate.getPositionForChild 的 1:1 移植 ────────
  // insets = safeInsets + _screenMargin（桌面端 safeInsets 为 0）；菜单框被 loose
  // 约束限制在屏幕内（见 CSS 的 max-height），最后再夹一次。
  function _yBelowPoint(height, minY, maxY, anchor) {
    // 放不下且上方有位置 → 翻到锚点上方；否则就贴在锚点下沿
    if (anchor.bottom > maxY && anchor.top - height >= minY) return anchor.top - height;
    return anchor.bottom;
  }

  function _placeMenu(posW, posH, anchor, placement) {
    var minX = _SCREEN_MARGIN;
    var maxX = window.innerWidth - _SCREEN_MARGIN - posW;
    var maxY = window.innerHeight - _SCREEN_MARGIN - posH;
    var x, y, minY;
    if (placement === 'overAnchorStart') {
      x = anchor.left;
      y = anchor.top - _ANCHOR_OVERLAP;
      minY = Math.max(0, Math.min(_SCREEN_MARGIN, y));
    } else if (placement === 'overAnchorEnd') {
      x = anchor.right - posW;
      y = anchor.top - _ANCHOR_OVERLAP;
      minY = Math.max(0, Math.min(_SCREEN_MARGIN, y));
    } else {  // belowPoint
      x = anchor.left;
      y = _yBelowPoint(posH, _SCREEN_MARGIN, maxY, anchor);
      minY = _SCREEN_MARGIN;
    }
    return {
      left: _clamp(x, minX, Math.max(minX, maxX)),
      top: _clamp(y, minY, Math.max(minY, maxY)),
    };
  }

  // 每次重新打开前把壳恢复成「正常尺寸」，否则量出来的是上一场动画的临时宽高
  function _prepareShow() {
    _stopMorph();
    // 上一场没收干净时先把真控件还回去，别让它一直是 opacity 0
    _dropGhost();
    _closing = false;
    _card = null;
    _openT = 0;
    menuContainer.style.transform = '';
    menuContainer.style.transformOrigin = '';
    menuContainer.style.opacity = '';
    menuContainer.style.padding = '';
    _lastPad = _shellPad();
    _clearShellSize();
    _clearListInline(_lastList);
    _lastRect = null;
    _lastSource = null;
    _lastList = null;
  }

  // 主菜单当前「名义上」的框：动画途中的子菜单要用最终框来定位
  function _menuLayoutRect() {
    if (_morphState && _lastRect) return _lastRect;
    return {
      left: menuContainer.offsetLeft,
      top: menuContainer.offsetTop,
      width: menuContainer.offsetWidth,
      height: menuContainer.offsetHeight,
    };
  }

  function _hideSubmenu() {
    _cancelSubmenuHide();
    submenuGeneration++;
    if (submenuEl) {
      submenuEl.style.display = 'none';
      submenuEl.innerHTML = '';
    }
  }

  // ── 菜单取色：从封面抽主色 → 写 --mdx-tint，供 .mdx 光晕混色 ──
  var _tintCache = new Map();
  var _tintPending = new Map();

  function _tintHsl(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    var h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    s = Math.max(42, Math.min(Math.round(s * 100), 80));
    l = Math.max(46, Math.min(Math.round(l * 100), 66));
    return 'hsl(' + Math.round(h) + ', ' + s + '%, ' + l + '%)';
  }

  function _menuTint(el, url) {
    if (!el) return;
    if (el._tintUrl === url) return;
    el._tintUrl = url;
    el.style.removeProperty('--mdx-tint');
    if (!url) return;
    if (_tintCache.has(url)) {
      var cached = _tintCache.get(url);
      if (cached) el.style.setProperty('--mdx-tint', cached);
      return;
    }
    if (_tintPending.has(url)) { _tintPending.get(url).push(el); return; }
    _tintPending.set(url, [el]);
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = function () {
      var rgb = null;
      try { rgb = App.utils.extractDominantColor(img); } catch (e) { rgb = null; }
      var hsl = rgb ? _tintHsl(rgb) : '';
      _tintCache.set(url, hsl);
      (_tintPending.get(url) || []).forEach(function (node) {
        if (node && hsl) node.style.setProperty('--mdx-tint', hsl);
      });
      _tintPending.delete(url);
    };
    img.onerror = function () {
      _tintCache.set(url, '');
      _tintPending.delete(url);
    };
    img.src = url;
  }

  // ── 选项型子菜单（倍速 / 播放顺序）：单选，当前项带勾 ──
  function _positionSubmenu(itemEl) {
    // 🔴 主菜单在展开途中壳子尺寸是临时值，统一用「名义框」+ 行自身的 rect 来定位
    var base = _menuLayoutRect();
    var left = base.left;
    var top = base.top;
    var right = left + base.width;
    var subW = submenuEl.offsetWidth;
    var subH = submenuEl.offsetHeight;
    var posX = right + 4;
    var posY = (itemEl ? itemEl.getBoundingClientRect().top : top) - 6;
    if (posX + subW > window.innerWidth - 8) {
      posX = left - subW - 4;
    }
    if (posX < 8) posX = 8;
    if (posY + subH > window.innerHeight - 8) {
      posY = window.innerHeight - subH - 8;
    }
    if (posY < 8) posY = 8;
    submenuEl.style.left = posX + 'px';
    submenuEl.style.top = posY + 'px';
    // 子菜单入场缩放的 origin 跟随它在主菜单的哪一侧
    submenuEl.style.transformOrigin = (posX >= right) ? '0 0' : '100% 0';
  }

  function _showChoiceSubmenu(itemEl, config) {
    _hideSubmenu();
    ++submenuGeneration;

    var list = document.createElement('div');
    list.className = 'md-seglist context-submenu-list';

    (config.options || []).forEach(function (opt) {
      var checked = opt.value === config.current;
      var item = document.createElement('div');
      item.className = 'context-submenu-item' + (checked ? ' is-checked' : '');
      item.innerHTML =
        '<span class="material-symbols-rounded context-submenu-item-icon">' + opt.icon + '</span>' +
        '<span class="context-submenu-item-name">' + App.utils.esc(opt.label) + '</span>' +
        (checked ? '<span class="material-symbols-rounded context-submenu-item-check">check</span>' : '');
      item.addEventListener('click', function () {
        hide();
        config.onSelect(opt.value);
      });
      list.appendChild(item);
    });

    submenuEl.innerHTML = '';
    submenuEl.appendChild(list);
    submenuEl.style.display = 'flex';
    _cancelSubmenuHide();
    _positionSubmenu(itemEl);
  }

  // ── 正在播放「更多」菜单里的人声控制 ──────────────────────────────
  function _vocalStatusText() {
    var st = _vocal.status;
    if (!st || !_vocal.enabled) return '';
    switch (st.state) {
      case 'center': return App.i18n.t('np.vocal.center');
      case 'loading-model': return App.i18n.t('np.vocal.loadingModel');
      case 'separating':
        return App.i18n.t('np.vocal.separating', { pct: Math.round((st.progress || 0) * 100) });
      case 'model': return App.i18n.t('np.vocal.model');
      case 'unavailable': return App.i18n.t('np.vocal.unavailable');
      case 'mono': return App.i18n.t('np.vocal.mono');
      default: return '';
    }
  }

  function _syncVocalUi() {
    if (!_vocalUi) return;
    if (!_vocalUi.toggle.isConnected) { _vocalUi = null; return; }
    var volume = Math.max(0, Math.min(100, _vocal.volume));
    _vocalUi.toggle.checked = _vocal.enabled;
    _vocalUi.slider.value = String(volume);
    _vocalUi.slider.style.setProperty('--slider-val', volume + '%');
    _vocalUi.value.textContent = volume + '%';
    _vocalUi.volumeRow.classList.toggle('is-off', !_vocal.enabled);
    _vocalUi.status.textContent = _vocalStatusText();
  }

  function _buildVocalSection() {
    var frag = document.createDocumentFragment();

    var toggleRow = document.createElement('div');
    toggleRow.className = 'context-menu-item context-menu-vocal-toggle';
    toggleRow.innerHTML =
      '<span class="material-symbols-rounded">mic</span>' +
      '<div class="context-menu-vocal-text">' +
        '<span class="context-menu-text">' + App.utils.esc(App.i18n.t('np.vocalControl')) + '</span>' +
        '<span class="context-menu-vocal-status"></span>' +
      '</div>' +
      '<label class="toggle toggle--sm context-menu-vocal-switch">' +
        '<input type="checkbox">' +
        '<div class="toggle-track"></div>' +
        '<div class="toggle-thumb"></div>' +
      '</label>';

    var toggleInput = toggleRow.querySelector('input');
    toggleInput.addEventListener('click', function (e) { e.stopPropagation(); });
    toggleInput.addEventListener('change', function () {
      _vocal.enabled = !!toggleInput.checked;
      if (!_vocal.enabled) _vocal.status = null;
      _syncVocalUi();
      App.utils.call('set_vocal_control', _vocal.enabled);
    });
    toggleRow.addEventListener('click', function () {
      toggleInput.checked = !toggleInput.checked;
      toggleInput.dispatchEvent(new Event('change'));
    });

    var volumeRow = document.createElement('div');
    volumeRow.className = 'context-menu-item context-menu-vocal-volume';
    volumeRow.innerHTML =
      '<div class="context-menu-vocal-vol-head">' +
        '<span class="material-symbols-rounded">graphic_eq</span>' +
        '<span class="context-menu-text">' + App.utils.esc(App.i18n.t('np.vocalVolume')) + '</span>' +
        '<span class="context-menu-value context-menu-vocal-vol-value"></span>' +
      '</div>' +
      '<input type="range" class="settings-slider context-menu-vocal-slider" min="0" max="100" step="1">';

    var slider = volumeRow.querySelector('input');
    var valueEl = volumeRow.querySelector('.context-menu-vocal-vol-value');
    volumeRow.addEventListener('click', function (e) { e.stopPropagation(); });
    slider.addEventListener('input', function () {
      var v = parseInt(slider.value, 10);
      if (!isFinite(v)) v = 100;
      _vocal.volume = v;
      slider.style.setProperty('--slider-val', v + '%');
      valueEl.textContent = v + '%';
      if (window.__audioEngine && window.__audioEngine.setVocalVolume) {
        window.__audioEngine.setVocalVolume(v / 100);
      }
    });
    slider.addEventListener('change', function () {
      App.utils.call('set_vocal_volume', _vocal.volume);
    });

    frag.appendChild(toggleRow);
    frag.appendChild(volumeRow);

    _vocalUi = {
      toggle: toggleInput,
      slider: slider,
      value: valueEl,
      status: toggleRow.querySelector('.context-menu-vocal-status'),
      volumeRow: volumeRow,
    };
    return frag;
  }

  // 打开菜单时补一次设备侧状态：settings 里是持久值，引擎里是实时分离状态
  function _loadVocalState() {
    var ae = window.__audioEngine;
    if (ae && typeof ae.getVocalStatus === 'function') {
      _vocal.status = ae.getVocalStatus();
    }
    _syncVocalUi();
    App.utils.call('get_settings').then(function (res) {
      var s = null;
      try { s = JSON.parse(res); } catch (e) { s = null; }
      if (!s || !_vocalUi) return;
      _vocal.enabled = !!s.vocal_control;
      var v = parseInt(s.vocal_volume, 10);
      _vocal.volume = isFinite(v) ? Math.max(0, Math.min(100, v)) : 100;
      _syncVocalUi();
    }).catch(function () { });
  }

  var NP_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  function _formatRate(rate) {
    var v = Math.round((parseFloat(rate) || 1) * 100) / 100;
    return (v % 1 === 0 ? v.toFixed(1) : String(v)) + '×';
  }

  function _repeatLabel(mode) {
    if (mode === 'one') return App.i18n.t('cm.orderOne');
    if (mode === 'all') return App.i18n.t('cm.orderAll');
    return App.i18n.t('cm.orderOff');
  }

  function _showSpeedSubmenu(itemEl) {
    var cur = (App.nowPlaying && App.nowPlaying.getPlaybackRate)
      ? App.nowPlaying.getPlaybackRate() : 1;
    _showChoiceSubmenu(itemEl, {
      current: Math.round(cur * 100) / 100,
      options: NP_RATES.map(function (r) {
        return { value: r, label: _formatRate(r), icon: 'speed' };
      }),
      onSelect: function (rate) {
        if (App.nowPlaying && App.nowPlaying.setPlaybackRate) {
          App.nowPlaying.setPlaybackRate(rate);
        }
      },
    });
  }

  function _showOrderSubmenu(itemEl) {
    _showChoiceSubmenu(itemEl, {
      current: (App.state && App.state.repeat) || 'off',
      options: [
        { value: 'off', label: App.i18n.t('cm.orderOff'), icon: 'format_list_numbered' },
        { value: 'all', label: App.i18n.t('cm.orderAll'), icon: 'repeat' },
        { value: 'one', label: App.i18n.t('cm.orderOne'), icon: 'repeat_one' },
      ],
      onSelect: function (mode) { App.backend.set_repeat(mode); },
    });
  }

  function _showArtistSubmenu(artists, itemEl) {
    _hideSubmenu();
    var gen = ++submenuGeneration;
    if (!artists || artists.length === 0) return;

    var header = document.createElement('div');
    header.className = 'context-submenu-header';
    header.textContent = App.i18n.t('cm.chooseArtist');

    var list = document.createElement('div');
    list.className = 'md-seglist context-submenu-list';

    artists.forEach(function (name) {
      var item = document.createElement('div');
      item.className = 'context-submenu-item';
      item.innerHTML =
        '<span class="material-symbols-rounded context-submenu-item-icon">person</span>' +
        '<span class="context-submenu-item-name">' + App.utils.esc(name) + '</span>';
      item.addEventListener('click', function () {
        hide();
        if (App.navigate) {
          App.navigate('artists', { artist: name });
        }
      });
      list.appendChild(item);
    });

    submenuEl.innerHTML = '';
    submenuEl.appendChild(header);
    submenuEl.appendChild(list);
    submenuEl.style.display = 'flex';
    _cancelSubmenuHide();
    _positionSubmenu(itemEl);
  }

  function _showPlaylistSubmenu(tracks, itemEl) {
    _hideSubmenu();
    var gen = ++submenuGeneration;

    App.utils.call('get_playlists').then(function (res) {
      if (gen !== submenuGeneration) return;
      var playlists = JSON.parse(res);
      var list = document.createElement('div');
      list.className = 'md-seglist context-submenu-list';

      if (playlists.length === 0) {
        var empty = document.createElement('div');
        empty.className = 'context-submenu-empty';
        empty.textContent = App.i18n.t('cm.noPlaylists');
        list.appendChild(empty);
      } else {
        playlists.forEach(function (pl) {
          var item = document.createElement('div');
          item.className = 'context-submenu-item';
          var isRemote = pl.source === 'subsonic';
          var badge = isRemote ? ' <span class="material-symbols-rounded" style="font-size:13px;opacity:0.6;vertical-align:middle;">cloud</span>' : '';
          item.innerHTML =
            '<span class="material-symbols-rounded context-submenu-item-icon">' + (isRemote ? 'cloud' : 'playlist_play') + '</span>' +
            '<span class="context-submenu-item-name">' + App.utils.esc(pl.name) + badge + '</span>' +
            '<span class="context-submenu-item-count">' + (pl.track_count || 0) + '</span>';
          item.addEventListener('click', function () {
            var ids = tracks.map(function (t) { return t.id; });
            var method = isRemote ? 'add_tracks_to_remote_playlist' : 'add_tracks_to_playlist';
            App.utils.call(method, pl.id, JSON.stringify(ids)).then(function (res) {
              try {
                var r = JSON.parse(res);
                if (r.error) {
                  App.utils.toast(r.error);
                } else {
                  App.utils.toast(App.i18n.t('playlist.tracksAdded', { count: r.added || 0, name: pl.name }));
                  if (r.skipped > 0) {
                    App.utils.toast(App.i18n.t('playlist.tracksSkipped', { count: r.skipped }));
                  }
                }
              } catch (e) {  }
            });
            hide();
          });
          list.appendChild(item);
        });
      }

      var createItem = document.createElement('div');
      createItem.className = 'context-submenu-item context-submenu-create';
      createItem.innerHTML =
        '<span class="material-symbols-rounded context-submenu-item-icon">add</span>' +
        '<span class="context-submenu-item-name">' + App.i18n.t('cm.newPlaylist') + '</span>';
      createItem.addEventListener('click', function () {
        hide();
        _promptCreatePlaylistAndAdd(tracks);
      });
      list.appendChild(createItem);

      submenuEl.innerHTML = '';
      submenuEl.appendChild(list);
      submenuEl.style.display = 'flex';
      if (submenuTickTimer) _cancelSubmenuHide();
      _positionSubmenu(itemEl);
    });
  }

  function _promptCreatePlaylistAndAdd(tracks) {
    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog';
    dlg.innerHTML =
      '<div class="cmd-dialog-title">' + App.i18n.t('playlist.newTitle') + '</div>' +
      '<div class="cmd-dialog-body">' +
        '<div class="cmd-text-field">' +
          '<input type="text" id="cm-new-pl-input" class="cmd-text-field__input" placeholder=" " autocomplete="off">' +
          '<label class="cmd-text-field__label">' + App.i18n.t('cm.playlistName') + '</label>' +
        '</div>' +
      '</div>' +
      '<div class="cmd-dialog-actions">' +
        '<button class="cmd-dialog-btn cmd-dialog-btn--cancel">' + App.i18n.t('common.cancel') + '</button>' +
        '<button class="cmd-dialog-btn cmd-dialog-btn--confirm">' + App.i18n.t('cm.createAndAdd') + '</button>' +
      '</div>';
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var input = dlg.querySelector('#cm-new-pl-input');
    var confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
    setTimeout(function () { input.focus(); }, 50);

    var done = false;
    var creating = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function create() {
      if (creating) return;
      var name = (input.value || '').trim();
      if (!name) { input.focus(); return; }
      creating = true;
      confirmBtn.disabled = true;
      var ids = tracks.map(function (t) { return t.id; });
      App.utils.call('create_playlist', name).then(function (res) {
        var pl = JSON.parse(res);
        return App.utils.call('add_tracks_to_playlist', pl.id, JSON.stringify(ids));
      }).then(function () {
        close();
        App.utils.toast(App.i18n.t('playlist.createdAdded', { name: name, count: ids.length }));
      }).catch(function (err) {
        console.error('[context_menu] 创建歌单失败:', err);
        creating = false;
        confirmBtn.disabled = false;
        input.focus();
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    confirmBtn.addEventListener('click', create);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') create();
      else if (e.key === 'Escape') close();
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
  }

  function show(x, y, track, opts) {
    opts = opts || {};
    var isNp = opts.mode === 'nowPlaying';
    _prepareShow();
    menuContainer.innerHTML = '';
    _vocalUi = null;
    _hideSubmenu();

    var selectedTracks = [];
    if (!isNp && App.selection && App.selection.isSelected(track.id)) {
      selectedTracks = App.selection.getSelectedTracks();
    }
    if (selectedTracks.length === 0) {
      selectedTracks = [track];
    }
    var isMulti = selectedTracks.length > 1;

    const header = document.createElement('div');
    header.className = 'context-menu-header';

    let coverHtml = '';
    if (track.has_cover) {
      coverHtml = `<img src="${window.coverUrl(track.id, 128)}" alt="Cover">`;
    } else {
      const bg = App.utils.hashColor(track.album || track.title);
      coverHtml = `<div class="cm-cover-placeholder" style="background:${bg}">${App.utils.initial(track.album || track.title)}</div>`;
    }

    const title = track.title || App.i18n.t('common.unknownTrack');
    const artist = track.artist || App.i18n.t('common.unknownArtist');

    var headerInfo;
    if (isMulti) {
      headerInfo =
        '<div class="context-menu-info">' +
          '<div class="context-menu-title">' + App.i18n.t('cm.selectedCount', { count: selectedTracks.length }) + '</div>' +
          '<div class="context-menu-artist">' + App.utils.esc(title) + App.i18n.t('cm.andMore') + '</div>' +
        '</div>';
    } else {
      headerInfo =
        '<div class="context-menu-info">' +
          '<div class="context-menu-title">' + App.utils.esc(title) + '</div>' +
          '<div class="context-menu-artist">' + App.utils.esc(artist) + '</div>' +
        '</div>';
    }

    header.innerHTML = `
      ${coverHtml}
      ${headerInfo}
      <button class="icon-btn" title="${App.i18n.t('cm.copyInfo')}">
        <span class="material-symbols-rounded" style="font-size:20px; color:var(--md-primary)">content_copy</span>
      </button>
    `;

    header.querySelector('.icon-btn').addEventListener('click', () => {
      if (isMulti) {
        var lines = selectedTracks.map(function (t) {
          return (t.title || App.i18n.t('common.unknown')) + ' - ' + (t.artist || App.i18n.t('common.unknown'));
        });
        navigator.clipboard.writeText(lines.join('\n'));
      } else {
        navigator.clipboard.writeText(`${title} - ${artist}`);
      }
      hide();
    });

    const list = document.createElement('div');
    list.className = 'context-menu-list md-seglist';

    var trackArtists = (!isMulti && track.artists) ? track.artists : null;
    if (!trackArtists && !isMulti && track.artist) {
      trackArtists = [track.artist];
    }
    var hasMultipleArtists = trackArtists && trackArtists.length > 1;

    var hasExternal = selectedTracks.some(function (t) { return !!(t && t.external); });

    const items = [];

    // 正在播放页的「更多」菜单：曲目信息/播放/插播/加队列一律不出现在这里
    // （这些操作在该页已有常驻控件），改为播放控制类条目。
    if (isNp) {
      var npRate = (App.nowPlaying && App.nowPlaying.getPlaybackRate)
        ? App.nowPlaying.getPlaybackRate() : 1;
      items.push({
        id: 'playback_speed', icon: 'speed',
        text: App.i18n.t('cm.playbackSpeed'),
        value: _formatRate(npRate),
        hasSubmenu: true, submenuType: 'speed',
      });
      items.push({
        id: 'play_order', icon: 'repeat',
        text: App.i18n.t('cm.playOrder'),
        value: _repeatLabel(App.state ? App.state.repeat : 'off'),
        hasSubmenu: true, submenuType: 'order',
      });
      items.push({
        id: 'shuffle', icon: 'shuffle', text: App.i18n.t('np.shuffle'),
        checked: !!(App.state && App.state.shuffle),
      });
      items.push({
        id: 'like', icon: 'favorite', text: App.i18n.t('np.like'),
        checked: !!(App.nowPlaying && App.nowPlaying.isLiked && App.nowPlaying.isLiked()),
      });
    } else {
      items.push(
        { id: 'play', icon: 'play_arrow', text: isMulti ? App.i18n.t('cm.playSelected') : App.i18n.t('cm.play'), color: 'var(--md-primary)' },
        { id: 'play_next', icon: 'queue_play_next', text: isMulti ? App.i18n.t('cm.playNextSelected') : App.i18n.t('cm.playNext') },
        { id: 'add_queue', icon: 'playlist_play', text: isMulti ? App.i18n.t('cm.addToQueueSelected') : App.i18n.t('cm.addToQueue') },
      );
    }

    if (!hasExternal) {
      items.push({ id: 'add_to_playlist', icon: 'playlist_add', text: App.i18n.t('cm.addToPlaylist'), hasSubmenu: true });
    }

    if (!isMulti) {
      items.push({ id: 'view_artwork', icon: 'album', text: App.i18n.t('cm.viewAlbumArt') });
    }

    if (!isMulti && !hasExternal) {
      if (track.album) {
        items.push({ id: 'open_album', icon: 'album', text: App.i18n.t('cm.openAlbum', { name: track.album }) });
      }
      if (trackArtists && trackArtists.length > 0) {
        if (hasMultipleArtists) {
          items.push({ id: 'open_artist', icon: 'person', text: App.i18n.t('cm.openArtist', { name: trackArtists.join(' / ') }), hasSubmenu: true, submenuType: 'artist' });
        } else {
          items.push({ id: 'open_artist', icon: 'person', text: App.i18n.t('cm.openArtist', { name: trackArtists[0] }) });
        }
      }
    }

    items.push(
      { id: 'copy_path', icon: 'content_copy', text: isMulti ? App.i18n.t('cm.copyPathSelected') : App.i18n.t('cm.copyPath') },
      { id: 'explorer', icon: 'folder_open', text: App.i18n.t('cm.showInExplorer') },
    );

    if (App.state && App.state.tagEditorPath) {
      items.push({ id: 'tag_editor', icon: 'edit_note', text: App.i18n.t('cm.editTags') });
    }
    if (!isNp) {
      items.push({ id: 'info', icon: 'info', text: App.i18n.t('cm.fileInfo'), color: 'var(--md-tertiary)' });
    }

    function runItem(item) {
      if (item.hasSubmenu) return;
      hide();

    if (item.id === 'shuffle') {
      App.backend.set_shuffle(!(App.state && App.state.shuffle));
    } else if (item.id === 'like') {
      App.backend.toggle_liked();
    } else if (item.id === 'play') {
      App.backend.play_from_list(JSON.stringify(selectedTracks), 0);
    } else if (item.id === 'play_next') {
      selectedTracks.forEach(function (t) {
        App.backend.add_next(JSON.stringify(t));
      });
    } else if (item.id === 'add_queue') {
      selectedTracks.forEach(function (t) {
        App.backend.append_queue(JSON.stringify(t));
      });
    } else if (item.id === 'open_album') {
      if (App.navigate) {
        App.navigate('albums', { album: track.album, album_artist: track.album_artist || track.artist || '' });
      }
    } else if (item.id === 'open_artist') {
      if (App.navigate && trackArtists && trackArtists.length === 1) {
        App.navigate('artists', { artist: trackArtists[0] });
      }
    } else if (item.id === 'view_artwork') {
      App.artworkViewer.openTrack(track);
    } else if (item.id === 'copy_path') {
      if (isMulti) {
        var paths = selectedTracks.map(function (t) { return t.path; });
        navigator.clipboard.writeText(paths.join('\n'));
      } else {
        navigator.clipboard.writeText(track.path);
      }
    } else if (item.id === 'explorer') {
      App.backend.show_in_explorer(track.path);
    } else if (item.id === 'tag_editor') {
      var filePaths = selectedTracks.map(function (t) { return t.path; }).filter(Boolean);
      App.utils.call('open_in_tag_editor', filePaths).then(function (res) {
        try {
          var r = JSON.parse(res);
          if (r && r.error) {
            App.utils.toast(App.i18n.t('cm.tagEditorFailed'));
          }
        } catch (e) {  }
      });
    } else if (item.id === 'info') {
      var _t = App.i18n.t;
      var unknown = _t('common.unknown');
      if (isMulti) {
        App.utils.infoDialog({
          title: _t('cm.fileInfo'),
          rows: [
            _t('cm.infoCount', { count: selectedTracks.length }),
            _t('cm.infoTotalDuration', { duration: App.utils.formatDuration(selectedTracks.reduce(function (s, t) { return s + (t.duration_ms || 0); }, 0)) })
          ]
        });
      } else {
        var sizeMB = track.file_size ? (track.file_size / (1024 * 1024)).toFixed(2) + ' MB' : unknown;
        var bitrateStr = track.bitrate ? Math.round(track.bitrate / 1000) + ' kbps' : unknown;
        App.utils.infoDialog({
          title: _t('cm.fileInfo'),
          rows: [
            { label: _t('cm.infoLabelTitle'), value: track.title || unknown },
            { label: _t('cm.infoLabelArtist'), value: track.artist || unknown },
            { label: _t('cm.infoLabelAlbum'), value: track.album || unknown },
            { label: _t('cm.infoLabelBitrate'), value: bitrateStr },
            { label: _t('cm.infoLabelSize'), value: sizeMB },
            { label: _t('cm.infoLabelPath'), value: track.path || unknown, path: true }
          ]
        });
      }
    }
    }

    // 立即播放 / 下一首播放 / 添加到队列 → 方形平铺一组
    var QUICK_IDS = { play: 1, play_next: 1, add_queue: 1 };
    var quick = document.createElement('div');
    quick.className = 'context-menu-quick';
    items.forEach(function (item) {
      if (!QUICK_IDS[item.id]) return;
      var tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'context-menu-quick-item' + (item.color ? ' is-primary' : '');
      tile.title = item.text;
      tile.innerHTML =
        '<span class="material-symbols-rounded">' + item.icon + '</span>' +
        '<span class="context-menu-quick-label">' + App.utils.esc(item.text) + '</span>';
      tile.addEventListener('click', function () { runItem(item); });
      quick.appendChild(tile);
    });
    if (quick.childElementCount > 0) list.appendChild(quick);

    items.forEach(function (item) {
      if (QUICK_IDS[item.id]) return;
      const el = document.createElement('div');
      el.className = 'context-menu-item';
      el.dataset.itemId = item.id;
      if (item.hasSubmenu) el.classList.add('has-submenu');

      const arrowHtml = item.hasSubmenu
        ? '<span class="material-symbols-rounded context-submenu-arrow">chevron_right</span>'
        : '';

      const valueHtml = item.value != null
        ? '<span class="context-menu-value">' + App.utils.esc(item.value) + '</span>'
        : '';

      // 开关类条目（随机播放 / 收藏）用尾随勾选表示当前状态
      const checkHtml = (!item.hasSubmenu && item.checked)
        ? '<span class="material-symbols-rounded context-menu-check">check</span>'
        : '';

      el.innerHTML =
        '<span class="material-symbols-rounded">' + item.icon + '</span>' +
        '<span class="context-menu-text">' + App.utils.esc(item.text) + '</span>' +
        valueHtml +
        checkHtml +
        arrowHtml;

      if (item.hasSubmenu) {
        el.addEventListener('mouseenter', function () {
          _cancelSubmenuHide();
          requestAnimationFrame(function () {
            if (item.submenuType === 'artist') {
              _showArtistSubmenu(trackArtists, el);
            } else if (item.submenuType === 'speed') {
              _showSpeedSubmenu(el);
            } else if (item.submenuType === 'order') {
              _showOrderSubmenu(el);
            } else {
              _showPlaylistSubmenu(selectedTracks, el);
            }
          });
        });
        el.addEventListener('mouseleave', function () {
          _armSubmenuHide();
        });
      } else {
        el.addEventListener('mouseenter', function () {
          _armSubmenuHide();
        });
      }

      el.addEventListener('click', function () { runItem(item); });
      list.appendChild(el);
    });

    // 人声控制放在收藏之后、曲目操作之前：属于播放控制，不与文件操作混在一起
    if (isNp) {
      var vocalAnchor = list.querySelector(
        '[data-item-id="add_to_playlist"], [data-item-id="view_artwork"], [data-item-id="copy_path"]');
      list.insertBefore(_buildVocalSection(), vocalAnchor || null);
    }

    // 正在播放页的入口就在曲目信息旁，再放一遍封面/标题纯属重复
    if (!isNp) list.insertBefore(header, list.firstChild);
    menuContainer.appendChild(list);
    if (isNp) _syncVocalUi();
    _menuTint(menuContainer, track.has_cover ? window.coverUrl(track.id, 128) : '');

    if (isNp) _loadVocalState();

    overlayEl.style.display = 'block';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlayEl.classList.add('open');
        if (scrimEl) scrimEl.classList.add('open');
      });
    });

    const rect = menuContainer.getBoundingClientRect();
    // 🔴 定位量的是菜单最终框：液滴动画会临时改写宽高，必须用 offset 尺寸做基准。
    const posW = menuContainer.offsetWidth || rect.width;
    const posH = menuContainer.offsetHeight || rect.height;
    // 定位：有锚点按钮 → overAnchorEnd（PopupAnchor 的默认 placement：右对齐、压在
    // 按钮上，顶边 = 锚顶 − 8）；右键点按 → belowPoint（FlClash 的 ContextMenuRegion）
    const placeAnchor = _sourceRect(x, y, opts);
    // 形态锚点：从哪个条目弹出来就用它（隐藏 + 快照 + 缩回它）；拿不到元素时退化成点
    const morphAnchor = _elementRect(opts && opts.sourceEl, placeAnchor,
      opts && opts.sourceHide);
    const pos = _placeMenu(posW, posH, placeAnchor,
      opts.anchorRect ? 'overAnchorEnd' : 'belowPoint');

    menuContainer.style.left = pos.left + 'px';
    menuContainer.style.top = pos.top + 'px';

    _pour({ left: pos.left, top: pos.top, width: posW, height: posH }, list, morphAnchor);
  }

  function _getAlbumTracks(album) {
    var allTracks = (App.state && App.state.allTracks) ? App.state.allTracks : [];
    // 智能分组后一张卡片可能是多个 (album, album_artist) 自然键拼起来的，
    // 这里必须按全部 keys 过滤，否则菜单里只列出主艺人的那几首。
    var keys = (album.album_keys && album.album_keys.length)
      ? album.album_keys
      : [{ album: album.album, album_artist: album.album_artist }];
    var set = new Set(keys.map(function (k) {
      return String(k.album || '') + '\u0000' + String(k.album_artist || '');
    }));
    return allTracks.filter(function (t) {
      return set.has(String(t.album || '') + '\u0000' + String(t.album_artist || t.artist || ''));
    }).sort(function (a, b) {
      var da = (a.disc_number || 0), db = (b.disc_number || 0);
      if (da !== db) return da - db;
      return (a.track_number || 0) - (b.track_number || 0);
    });
  }

  function showAlbum(x, y, album, sourceEl) {
    menuContainer.innerHTML = '';
    _prepareShow();
    _hideSubmenu();

    var tracks = _getAlbumTracks(album);

    var header = document.createElement('div');
    header.className = 'context-menu-header';

    var coverHtml = '';
    if (album.cover_track_id) {
      coverHtml = '<img src="' + window.coverUrl(album.cover_track_id, 128) + '" alt="Cover">';
    } else {
      var bg = App.utils.hashColor(album.album || '');
      coverHtml = '<div class="cm-cover-placeholder" style="background:' + bg + '">' + App.utils.initial(album.album || '') + '</div>';
    }

    var albumName = album.album || App.i18n.t('common.unknownAlbum');
    var albumArtist = album.album_artist || App.i18n.t('common.unknownArtist');
    // 合并出来的专辑：主艺人 + 「等 N 位」，别只写主艺人让人以为菜单漏了曲子。
    var artistCount = (album.album_artists && album.album_artists.length) || 1;
    if (artistCount > 1 && album.album_artist) {
      albumArtist = App.i18n.t('albums.multiArtist', { artist: album.album_artist, count: artistCount, more: artistCount - 1 });
    }

    header.innerHTML =
      coverHtml +
      '<div class="context-menu-info">' +
        '<div class="context-menu-title">' + App.utils.esc(albumName) + '</div>' +
        '<div class="context-menu-artist">' + App.utils.esc(albumArtist) + '</div>' +
      '</div>';

    var list = document.createElement('div');
    list.className = 'context-menu-list md-seglist';

    var items = [
      { id: 'album_view_art', icon: 'album', text: App.i18n.t('cm.viewAlbumArt') },
      { id: 'album_play', icon: 'play_arrow', text: App.i18n.t('cm.playAlbum'), color: 'var(--md-primary)' },
      { id: 'album_add_to_playlist', icon: 'playlist_add', text: App.i18n.t('cm.addAlbumToPlaylist'), hasSubmenu: true },
      { id: 'album_open_artist', icon: 'person', text: App.i18n.t('cm.openArtist', { name: albumArtist }) },
    ];

    items.forEach(function (item) {
      var el = document.createElement('div');
      el.className = 'context-menu-item';
      if (item.hasSubmenu) el.classList.add('has-submenu');

      var iconColorStyle = item.color ? 'style="color:' + item.color + '"' : '';
      var arrowHtml = item.hasSubmenu
        ? '<span class="material-symbols-rounded context-submenu-arrow">chevron_right</span>'
        : '';

      el.innerHTML =
        '<span class="material-symbols-rounded" ' + iconColorStyle + '>' + item.icon + '</span>' +
        '<span class="context-menu-text">' + App.utils.esc(item.text) + '</span>' +
        arrowHtml;

      if (item.hasSubmenu) {
        el.addEventListener('mouseenter', function () {
          _cancelSubmenuHide();
          requestAnimationFrame(function () {
            _showPlaylistSubmenu(tracks, el);
          });
        });
        el.addEventListener('mouseleave', function () {
          _armSubmenuHide();
        });
      } else {
        el.addEventListener('mouseenter', function () {
          _armSubmenuHide();
        });
      }

      el.addEventListener('click', function () {
        if (item.hasSubmenu) return;
        hide();
        if (item.id === 'album_view_art') {
          App.artworkViewer.openAlbum(album);
        } else if (item.id === 'album_play') {
          if (tracks.length > 0) {
            App.backend.play_from_list(JSON.stringify(tracks), 0);
          }
        } else if (item.id === 'album_open_artist') {
          if (App.navigate) {
            App.navigate('artists', { artist: album.album_artist || album.artist || '' });
          }
        }
      });
      list.appendChild(el);
    });

    list.insertBefore(header, list.firstChild);
    menuContainer.appendChild(list);
    _menuTint(menuContainer, album.cover_track_id ? window.coverUrl(album.cover_track_id, 128) : '');

    overlayEl.style.display = 'block';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlayEl.classList.add('open');
        if (scrimEl) scrimEl.classList.add('open');
      });
    });

    // 🔴 量的是菜单最终框（offset），液滴动画会临时改写宽高
    var posW = menuContainer.offsetWidth;
    var posH = menuContainer.offsetHeight;
    var placeAnchor = _sourceRect(x, y);
    var morphAnchor = _elementRect(sourceEl, placeAnchor);
    var pos = _placeMenu(posW, posH, placeAnchor, 'belowPoint');

    menuContainer.style.left = pos.left + 'px';
    menuContainer.style.top = pos.top + 'px';
    _pour({ left: pos.left, top: pos.top, width: posW, height: posH }, list, morphAnchor);
  }

  function showCover(x, y, track, sourceEl) {
    _prepareShow();
    menuContainer.innerHTML = '';
    _hideSubmenu();

    var coverUrl = window.coverUrl(track.id, 800);

    var list = document.createElement('div');
    list.className = 'context-menu-list md-seglist';

    var items = [
      { id: 'view_cover_design', icon: 'album', text: App.i18n.t('cm.viewAlbumArt') },
      { id: 'copy_cover', icon: 'content_copy', text: App.i18n.t('cm.copyCover') },
      { id: 'open_cover_browser', icon: 'open_in_new', text: App.i18n.t('cm.openCoverInBrowser') },
    ];

    items.forEach(function (item) {
      var el = document.createElement('div');
      el.className = 'context-menu-item';

      var iconColorStyle = item.color ? 'style="color:' + item.color + '"' : '';
      el.innerHTML =
        '<span class="material-symbols-rounded" ' + iconColorStyle + '>' + item.icon + '</span>' +
        '<span class="context-menu-text">' + App.utils.esc(item.text) + '</span>';

      el.addEventListener('mouseenter', function () {
        _armSubmenuHide();
      });

      el.addEventListener('click', function () {
        hide();
        if (item.id === 'view_cover_design') {
          App.artworkViewer.openTrack(track);
        } else if (item.id === 'copy_cover') {
          _copyCoverToClipboard(coverUrl);
        } else if (item.id === 'open_cover_browser') {
          window.open(coverUrl, '_blank');
        }
      });
      list.appendChild(el);
    });

    menuContainer.appendChild(list);
    _menuTint(menuContainer, window.coverUrl(track.id, 128));

    overlayEl.style.display = 'block';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlayEl.classList.add('open');
        if (scrimEl) scrimEl.classList.add('open');
      });
    });

    var posW = menuContainer.offsetWidth;
    var posH = menuContainer.offsetHeight;
    var placeAnchor = _sourceRect(x, y);
    var morphAnchor = _elementRect(sourceEl, placeAnchor);
    var pos = _placeMenu(posW, posH, placeAnchor, 'belowPoint');

    menuContainer.style.left = pos.left + 'px';
    menuContainer.style.top = pos.top + 'px';
    _pour({ left: pos.left, top: pos.top, width: posW, height: posH }, list, morphAnchor);
  }

  function _copyCoverToClipboard(url) {
    fetch(url)
      .then(function (res) { return res.blob(); })
      .then(function (blob) {
        if (!navigator.clipboard || !navigator.clipboard.write) {
          App.utils.toast(App.i18n.t('cm.copyCoverUnsupported'));
          return;
        }
        var mime = blob.type || 'image/png';
        if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
          mime = 'image/png';
        }
        var itemData = {};
        itemData[mime] = blob;
        var clipboardItem = new ClipboardItem(itemData);
        navigator.clipboard.write([clipboardItem]).then(function () {
          App.utils.toast(App.i18n.t('cm.copyCoverSuccess'));
        }).catch(function () {
          App.utils.toast(App.i18n.t('cm.copyCoverFailed'));
        });
      })
      .catch(function () {
        App.utils.toast(App.i18n.t('cm.copyCoverFailed'));
      });
  }

  // 艺人页头部的「更多」菜单：调用方给动作表，菜单只负责渲染与锚点动画，
  // 这样编辑/链接的弹窗逻辑仍留在 artists.js，不必让菜单层反向依赖页面实现。
  function showArtistActions(anchorRect, artist, sourceEl, actions) {
    if (!anchorRect || !actions || !actions.length) return;
    _prepareShow();
    menuContainer.innerHTML = '';
    _hideSubmenu();

    var list = document.createElement('div');
    list.className = 'context-menu-list md-seglist';

    actions.forEach(function (action) {
      var el = document.createElement('div');
      el.className = 'context-menu-item';
      el.dataset.itemId = action.id || '';
      el.innerHTML =
        '<span class="material-symbols-rounded">' + (action.icon || '') + '</span>' +
        '<span class="context-menu-text">' + App.utils.esc(action.text || '') + '</span>';
      el.addEventListener('mouseenter', function () { _armSubmenuHide(); });
      el.addEventListener('click', function () {
        hide();
        if (typeof action.onSelect === 'function') action.onSelect();
      });
      list.appendChild(el);
    });

    menuContainer.appendChild(list);
    var name = typeof artist === 'string' ? artist : ((artist && artist.name) || '');
    _menuTint(menuContainer, (name && window.artistImageUrl) ? window.artistImageUrl(name) : '');

    overlayEl.style.display = 'block';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlayEl.classList.add('open');
        if (scrimEl) scrimEl.classList.add('open');
      });
    });

    var rect = menuContainer.getBoundingClientRect();
    // 液滴动画会临时改写宽高，定位基准必须用最终框；和 show() 一样留 rect 兜底
    var posW = menuContainer.offsetWidth || rect.width;
    var posH = menuContainer.offsetHeight || rect.height;
    var placeAnchor = _sourceRect(0, 0, { anchorRect: anchorRect, sourceEl: sourceEl });
    var morphAnchor = _elementRect(sourceEl, placeAnchor, true);
    var pos = _placeMenu(posW, posH, placeAnchor, 'overAnchorEnd');
    menuContainer.style.left = pos.left + 'px';
    menuContainer.style.top = pos.top + 'px';
    _pour({ left: pos.left, top: pos.top, width: posW, height: posH }, list, morphAnchor);
  }

  function showArtist(x, y, artist, imageUrl, sourceEl) {
    _prepareShow();
    menuContainer.innerHTML = '';
    _hideSubmenu();

    var name = typeof artist === 'string' ? artist : ((artist && artist.name) || '');
    var tintUrl = imageUrl || ((name && window.artistImageUrl) ? window.artistImageUrl(name) : '');

    var list = document.createElement('div');
    list.className = 'context-menu-list md-seglist';

    var items = [
      { id: 'view_artist_art', icon: 'person', text: App.i18n.t('cm.viewArtistArt') },
      { id: 'link_artist', icon: 'link', text: App.i18n.t('artists.link') },
    ];

    items.forEach(function (item) {
      var el = document.createElement('div');
      el.className = 'context-menu-item';

      el.innerHTML =
        '<span class="material-symbols-rounded">' + item.icon + '</span>' +
        '<span class="context-menu-text">' + App.utils.esc(item.text) + '</span>';

      el.addEventListener('mouseenter', function () {
        _armSubmenuHide();
      });

      el.addEventListener('click', function () {
        hide();
        if (item.id === 'view_artist_art') {
          App.artworkViewer.openArtist(name, imageUrl);
        } else if (item.id === 'link_artist' && App.navigate) {
          App.navigate('artists', { artist: name, editLinks: true });
        }
      });
      list.appendChild(el);
    });

    menuContainer.appendChild(list);
    _menuTint(menuContainer, tintUrl);

    overlayEl.style.display = 'block';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlayEl.classList.add('open');
        if (scrimEl) scrimEl.classList.add('open');
      });
    });

    var posW = menuContainer.offsetWidth;
    var posH = menuContainer.offsetHeight;
    var placeAnchor = _sourceRect(x, y);
    var morphAnchor = _elementRect(sourceEl, placeAnchor);
    var pos = _placeMenu(posW, posH, placeAnchor, 'belowPoint');

    menuContainer.style.left = pos.left + 'px';
    menuContainer.style.top = pos.top + 'px';
    _pour({ left: pos.left, top: pos.top, width: posW, height: posH }, list, morphAnchor);
  }

  cm.init = init;
  cm.hide = hide;
  cm.showAlbum = showAlbum;
  cm.showArtist = showArtist;
  cm.showArtistActions = showArtistActions;
  // settings_changed / 引擎状态回传：菜单开着时直接同步到人声控制那两行
  cm.onVocalSettings = function (s) {
    if (!s) return;
    if (s.vocal_control !== undefined) _vocal.enabled = !!s.vocal_control;
    if (s.vocal_volume !== undefined) {
      var v = parseInt(s.vocal_volume, 10);
      if (isFinite(v)) _vocal.volume = Math.max(0, Math.min(100, v));
    }
    if (!_vocal.enabled) _vocal.status = null;
    _syncVocalUi();
  };
  cm.setVocalStatus = function (status) {
    _vocal.status = status || null;
    _syncVocalUi();
  };
  // 正在播放页「更多」入口：去掉播放类条目，换成播放控制类
  cm.showNowPlaying = function (anchorRect, track, sourceEl) {
    if (!track) return;
    show(0, 0, track, {
      mode: 'nowPlaying', anchorRect: anchorRect,
      sourceEl: sourceEl || null,
      // 紧凑控件（⋯ 按钮）被菜单整体盖住 → 像 FlClash 一样把真控件换成快照
      sourceHide: !!sourceEl,
    });
  };
  document.addEventListener('DOMContentLoaded', init);

})();
