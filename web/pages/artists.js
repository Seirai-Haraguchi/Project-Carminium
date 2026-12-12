(function () {
  'use strict';

  window.App = window.App || {};
  const page = {};
  window.App.pages.artists = page;

  let allArtists = [];
  let filterStr = '';
  let searchText = '';
  let sortMode = 'az';

  let _aliasMatchNames = null;
  let _aliasMatchQuery = '';
  let _aliasFetchTimer = null;
  let _aliasFetchSeq = 0;

  let _vl = null;

  let _flatList = [];
  const ROW_HEIGHT = 64;

  const _avatarProbeCache = new Map();

  /**
   * 按「专辑名 + 某首曲目的自然键」在列表接口的专辑里找对应的（可能被智能分组合并过的）卡片。
   * 合并后主键可能是别的艺人组合，所以必须查 album_keys，不能只比 album_artist。
   */
  function _findMergedAlbum(albumName, track) {
    const list = (App.state && App.state.allAlbums) || [];
    if (!albumName || !track) return null;
    const keyArtist = String(track.album_artist || track.artist || '');
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.album !== albumName) continue;
      if (String(a.album_artist || '') === keyArtist) return a;
      const keys = a.album_keys || [];
      for (let j = 0; j < keys.length; j++) {
        if (keys[j].album === albumName && String(keys[j].album_artist || '') === keyArtist) return a;
      }
    }
    return null;
  }

  // 用户换过头像的艺人：name → 版本号。加在 URL 上破除 HTTP 缓存
  // （cover-server 对这些端点给了 max-age，不加版本会看到旧图）。
  // 表放在 window 上，your_mix 等页面的 artistImageUrl() 调用也能吃到新版本。
  const _imageVersion = window.__artistImageVersions || Object.create(null);
  window.__artistImageVersions = _imageVersion;

  // 后端会为「有自定义头像」的艺人带出 override_at，用它当版本号，
  // 重启后也能拿到带版本的 URL（否则会命中旧自动头像的 24h 缓存）。
  function _seedImageVersion(artist) {
    if (!artist || !artist.name || !artist.override_at) return;
    if (!_imageVersion[artist.name]) _imageVersion[artist.name] = artist.override_at;
  }

  // hero 底部接色：用「画面在 hero 底边那一带」的实际颜色去和内容岛背景过渡，
  // 而不是压一层黑——黑压暗会把艺人图本身的设计盖掉。
  // --artist-fade-rgb 用于过渡层，--artist-scrim-rgb 是它的压暗版，只垫在文案背后。
  function _cssRGB(str) {
    var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(String(str || ''));
    return m ? [+m[1], +m[2], +m[3]] : null;
  }

  function _applyHeroTone(headerEl, imgEl) {
    if (!headerEl || !headerEl.classList.contains('hero') || !imgEl) return;
    if (!App.utils.extractCoverBottomColor) return;
    var box = headerEl.getBoundingClientRect();
    var rgb = App.utils.extractCoverBottomColor(imgEl, box.width, box.height, 0.28);
    if (!rgb) return;

    var lumOf = function (c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; };

    // 取到的只是「画面下沿的颜色」，还得把它归到内容岛背景的同一亮度段：
    // 亮图 + 暗界面如果直接接色，交界处会撞出一条明晃晃的灰带。
    // 归亮度只做等比缩放，色相/彩度原样保留，所以看着仍然是画面自己的颜色。
    var paneEl = document.getElementById('content-pane');
    var pane = _cssRGB(paneEl ? getComputedStyle(paneEl).backgroundColor : '') || [12, 14, 17];
    var paneLum = lumOf(pane);
    var target = paneLum + (paneLum > 0.5 ? -0.16 : 0.10);
    var k = Math.max(0.12, Math.min(target / Math.max(lumOf(rgb), 0.04), 2.2));
    var fade = rgb.map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v * k)));
    });
    // 文案背后那层单独定亮度档（≈0.30）：它只负责让白字站得住，
    // 跟过渡层的亮度是两回事——浅色主题下过渡层很亮，但垫字的那层不能跟着变亮。
    var ks = Math.max(0.10, Math.min(0.30 / Math.max(lumOf(rgb), 0.04), 2.4));
    headerEl.style.setProperty('--artist-fade-rgb', fade.join(', '));
    headerEl.style.setProperty('--artist-scrim-rgb', rgb.map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v * ks)));
    }).join(', '));
  }

  // ── hero 视差 ───────────────────────────────────────────────────────
  // 内容岛在滚，hero 图反向位移同样的距离 → 图看起来钉在视口上，
  // 下面的元素一路滑上来把它盖掉。
  // ⚠️ 不能用 background-attachment: fixed：那会把背景升成 viewport 层盖住整个内容区
  // （项目里踩过的坑），而且它跟 mask/取色渐变也不兼容。
  var _heroImgEl = null;
  var _heroBoxEl = null;
  var _heroToneEl = null;
  var _heroRaf = 0;

  function _heroParallaxTick() {
    _heroRaf = 0;
    var pane = document.getElementById('content-pane');
    if (!_heroImgEl || !_heroBoxEl || !pane) return;
    // 亚克力模式下不做视差：照片的底部渐隐是挂在图片自己身上的（跟着图走），
    // 一旦位移，盒子的下缘就会切断一块还没化开的不透明画面 → 一道硬边。
    // 玻璃模式里照片老老实实跟着页面滚，渐隐始终落在盒子底边，接缝自然。
    if (document.documentElement.classList.contains('acrylic-window')) {
      if (_heroImgEl.style.transform) _heroImgEl.style.transform = '';
      if (_heroToneEl && _heroToneEl.style.transform) _heroToneEl.style.transform = '';
      return;
    }
    var y = pane.scrollTop;
    var h = _heroBoxEl.offsetHeight || 0;
    // 超出 hero 自身高度就没必要再位移了（整块已经滚出视口）
    if (y < 0) y = 0;
    else if (y > h) y = h;
    var tf = 'translate3d(0, ' + y + 'px, 0)';
    _heroImgEl.style.transform = tf;
    // 取色过渡层跟着图一起钉住：让它始终贴着「图的下沿」，
    // 否则它会跟着盒子上滑，把本来干净的画面上半截糊掉。
    // 内容顶端那条接缝交给 hero 自己的 ::after 短渐变（那个挂盒上）。
    if (_heroToneEl && _heroToneEl.isConnected) _heroToneEl.style.transform = tf;
  }

  function _heroParallaxSchedule() {
    if (_heroRaf) return;
    _heroRaf = requestAnimationFrame(_heroParallaxTick);
  }

  var _heroScrollBound = false;
  function _bindHeroParallax(box, img) {
    _heroBoxEl = box;
    _heroImgEl = img;
    _heroToneEl = box.querySelector('.detail-cover-gradient');
    if (!_heroScrollBound) {
      var pane = document.getElementById('content-pane');
      if (!pane) return;
      _heroScrollBound = true;
      pane.addEventListener('scroll', function () {
        // 换页/换艺人后旧节点已经不在了，直接松手，不再排帧
        if (!_heroImgEl || !_heroImgEl.isConnected) { _heroImgEl = null; _heroBoxEl = null; return; }
        _heroParallaxSchedule();
      }, { passive: true });
    }
    _heroParallaxTick();
  }

  function _imageUrl(name) {
    if (!window.artistImageUrl || !name) return null;
    return window.artistImageUrl(name, _imageVersion[name] || '');
  }

  function _bannerUrl(name) {
    if (!name || typeof window.__coverBase !== 'string') return null;
    let url = window.__coverBase + '/artist-banner/' + encodeURIComponent(name);
    if (_imageVersion[name]) url += '?v=' + encodeURIComponent(String(_imageVersion[name]));
    return url;
  }

  function _avatarProbeState(name, url) {
    const v = _avatarProbeCache.get(name);
    if (v === 'ok') return 'ok';
    if (v === 'miss') return 'miss';
    return 'unknown';
  }

  function _applyAvatar(avEl, name, url) {
    if (!avEl || avEl.dataset.artist !== name) return;
    avEl.style.background = '';
    avEl.style.backgroundImage = 'url(' + url + ')';
    avEl.style.backgroundSize = 'cover';
    avEl.style.backgroundPosition = 'center';
    avEl.innerHTML = '';
  }
  const HEADER_HEIGHT = 32;

  const SORT_OPTIONS = [
    { key: 'az', label: 'A-Z', icon: 'sort_by_alpha' },
    { key: 'za', label: 'Z-A', icon: 'sort_by_alpha' },
    { key: 'albums', labelKey: 'artists.sortAlbums', icon: 'album' },
    { key: 'tracks', labelKey: 'artists.sortTracks', icon: 'music_note' },
  ];

  page.render = function (container, params) {
    _likeBtnEl = null;
    _currentArtistName = '';
    container.innerHTML = `
      <div class="page-top">
        <div class="page-header">
          <div class="page-header-left">
            <h1 class="page-title" data-i18n="artists.title">艺术家</h1>
            <p class="page-subtitle" id="artist-count" data-i18n="common.loading">加载中…</p>
          </div>
          <div class="md-select" id="sort-select">
            <div class="md-select-trigger" tabindex="0" role="button" aria-haspopup="listbox" aria-expanded="false">
              <span class="material-symbols-rounded md-select-icon">${SORT_OPTIONS.find(o => o.key === sortMode).icon}</span>
              <span class="md-select-label">${App.i18n.t(SORT_OPTIONS.find(o => o.key === sortMode).labelKey || '') || SORT_OPTIONS.find(o => o.key === sortMode).label}</span>
              <span class="material-symbols-rounded md-select-arrow">arrow_drop_down</span>
            </div>
            <div class="md-select-menu mdx md-seglist" role="listbox">
              ${SORT_OPTIONS.map(opt => `
                <div class="md-select-option ${opt.key === sortMode ? 'selected' : ''}" role="option" data-value="${opt.key}" aria-selected="${opt.key === sortMode}">
                  <span class="material-symbols-rounded md-select-option-icon">${opt.icon}</span>
                  <span class="md-select-option-text">${opt.labelKey ? App.i18n.t(opt.labelKey) : opt.label}</span>
                  ${opt.key === sortMode ? '<span class="material-symbols-rounded md-select-check">check</span>' : ''}
                </div>
              `).join('')}
            </div>
          </div>
        </div>
        <div class="search-bar">
          <span class="material-symbols-rounded">search</span>
          <input type="text" id="artist-search" data-i18n-placeholder="artists.searchPlaceholder" placeholder="搜索艺术家…" data-i18n-aria-label="artists.searchPlaceholder" aria-label="搜索艺术家">
        </div>
      </div>
      <div class="artist-list az-list vl-artist-list" id="artist-list"></div>
    `;

    const searchInput = document.getElementById('artist-search');
    searchInput.value = searchText;

    var _searchDebounceTimer = null;
    searchInput.addEventListener('input', function (e) {
      searchText = e.target.value;
      filterStr = searchText.trim().toLowerCase();
      if (_searchDebounceTimer) clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(function () {
        _searchDebounceTimer = null;
        _renderList(container);
      }, 180);
    });

    _setupSortDropdown(container);

    allArtists = (App.state && App.state.allArtists) ? App.state.allArtists : [];
    if (params && params.artist) {
      const target = allArtists.find(function (a) { return a.name === params.artist; });
      if (target) {
        _renderDetail(container, target);
        if (params.editLinks) _openLinkDialog(target);
        return;
      }
    }
    _renderList(container);
  };

  function _setupSortDropdown(container) {
    const select = document.getElementById('sort-select');
    if (!select) return;
    const trigger = select.querySelector('.md-select-trigger');
    const menu = select.querySelector('.md-select-menu');

    function toggleMenu() {
      const expanded = menu.classList.toggle('open');
      trigger.setAttribute('aria-expanded', expanded);
    }

    function closeMenu() {
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', toggleMenu);
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleMenu();
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    });

    menu.querySelectorAll('.md-select-option').forEach(option => {
      option.addEventListener('click', function () {
        const newSort = this.dataset.value;
        if (newSort && newSort !== sortMode) {
          sortMode = newSort;

          const opt = SORT_OPTIONS.find(o => o.key === sortMode);
          if (opt) {
            select.querySelector('.md-select-icon').textContent = opt.icon;
            select.querySelector('.md-select-label').textContent = opt.labelKey ? App.i18n.t(opt.labelKey) : opt.label;
          }

          menu.querySelectorAll('.md-select-option').forEach(o => {
            o.classList.remove('selected');
            o.setAttribute('aria-selected', 'false');
            const check = o.querySelector('.md-select-check');
            if (check) check.remove();
          });
          this.classList.add('selected');
          this.setAttribute('aria-selected', 'true');
          const checkSpan = document.createElement('span');
          checkSpan.className = 'material-symbols-rounded md-select-check';
          checkSpan.textContent = 'check';
          this.appendChild(checkSpan);

          _renderList(container);
        }
        closeMenu();
      });
    });

    document.addEventListener('click', function (e) {
      if (!select.contains(e.target)) {
        closeMenu();
      }
    });
  }

  function _sortArtists(list) {
    const sorted = list.slice();
    switch (sortMode) {
      case 'az':
        sorted.sort((a, b) => {
          const ka = App.utils.itemSortKey(a, 'sort_key', 'name');
          const kb = App.utils.itemSortKey(b, 'sort_key', 'name');
          return ka.localeCompare(kb);
        });
        break;
      case 'za':
        sorted.sort((a, b) => {
          const ka = App.utils.itemSortKey(a, 'sort_key', 'name');
          const kb = App.utils.itemSortKey(b, 'sort_key', 'name');
          return kb.localeCompare(ka);
        });
        break;
      case 'albums':
        sorted.sort((a, b) => {
          const ca = b.album_count || 0;
          const cb = a.album_count || 0;
          if (ca !== cb) return ca - cb;

          const ka = App.utils.itemSortKey(a, 'sort_key', 'name');
          const kb = App.utils.itemSortKey(b, 'sort_key', 'name');
          return ka.localeCompare(kb);
        });
        break;
      case 'tracks':
        sorted.sort((a, b) => {
          const ca = b.track_count || 0;
          const cb = a.track_count || 0;
          if (ca !== cb) return ca - cb;

          const ka = App.utils.itemSortKey(a, 'sort_key', 'name');
          const kb = App.utils.itemSortKey(b, 'sort_key', 'name');
          return ka.localeCompare(kb);
        });
        break;
    }
    return sorted;
  }

  function _getArtistGroupKey(artist) {
    switch (sortMode) {
      case 'albums':
        {
          const count = artist.album_count || 0;
          if (count >= 10) return '10+';
          if (count >= 5) return '5-9';
          if (count >= 2) return '2-4';
          return '1';
        }
      case 'tracks':
        {
          const count = artist.track_count || 0;
          if (count >= 50) return '50+';
          if (count >= 20) return '20-49';
          if (count >= 10) return '10-19';
          return '1-9';
        }
      case 'za':
        return App.utils.itemSortLetter(artist, 'sort_key', 'name');
      case 'az':
      default:
        return App.utils.itemSortLetter(artist, 'sort_key', 'name');
    }
  }

  function _groupArtists(list) {

    if (sortMode === 'az' || sortMode === 'za') {
      return App.utils.groupByLetter(list, a => a.name || '');
    }

    const groups = [];
    let current = null;
    for (let i = 0; i < list.length; i++) {
      const artist = list[i];
      const key = _getArtistGroupKey(artist);
      if (!current || current.letter !== key) {
        current = { letter: key, items: [] };
        groups.push(current);
      }
      current.items.push(artist);
    }
    return groups;
  }

  var _azCache = { src: null, list: [] };
  function _azLetters() {
    if (_azCache.src === _flatList) return _azCache.list;
    var out = [];
    for (var i = 0; i < _flatList.length; i++) {
      if (_flatList[i].type === 'header') out.push(_flatList[i].letter);
    }
    _azCache = { src: _flatList, list: out };
    return out;
  }

  function _openLetterIndex() {
    var listEl = document.getElementById('artist-list');
    var az = window.App && App.azIndex;
    if (!listEl || !az) return;
    var letters = _azLetters();
    if (!az.isAlphabetical(letters)) return;
    az.open({
      host: listEl,
      letters: letters,
      onPick: function (letter) {
        for (var i = 0; i < _flatList.length; i++) {
          var item = _flatList[i];
          if (item.type === 'header' && item.letter === letter) {

            az.scrollTo(az.offsetOf(listEl) + i * ROW_HEIGHT);
            return;
          }
        }
      },
    });
  }

  function _renderList(container) {
    const listEl = document.getElementById('artist-list');
    if (!listEl) return;

    if (window.App.azIndex) App.azIndex.reset();

    let list = filterStr ? allArtists.filter(function (a) {
      return App.utils.matchArtist(filterStr, a);
    }) : allArtists;

    if (filterStr) {
      if (_aliasMatchQuery !== filterStr) {

        _aliasMatchNames = null;
        _aliasMatchQuery = filterStr;
        const seq = ++_aliasFetchSeq;
        const q = filterStr;
        if (_aliasFetchTimer) clearTimeout(_aliasFetchTimer);
        _aliasFetchTimer = setTimeout(function () {
          if (typeof window.__coverBase !== 'string') return;
          fetch(window.__coverBase + '/artist-alias-search/' + encodeURIComponent(q))
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function (names) {
              if (seq !== _aliasFetchSeq) return;
              _aliasMatchNames = new Set((names || []).map(function (n) { return String(n).toLowerCase(); }));
              if (filterStr === q) _renderList(container);
            })
            .catch(function () {  });
        }, 250);
      }
      if (_aliasMatchNames && _aliasMatchNames.size) {
        const have = {};
        list.forEach(function (a) { have[a.name || ''] = true; });
        allArtists.forEach(function (a) {
          const n = a.name || '';
          if (!have[n] && _aliasMatchNames.has(n.toLowerCase())) list.push(a);
        });
      }
    } else {

      _aliasMatchNames = null;
      _aliasMatchQuery = '';
      _aliasFetchSeq++;
      if (_aliasFetchTimer) { clearTimeout(_aliasFetchTimer); _aliasFetchTimer = null; }
    }

    list = _sortArtists(list);

    const countEl = document.getElementById('artist-count');
    if (countEl) {
      countEl.textContent = filterStr ? App.i18n.t('artists.filteredCount', { shown: list.length, total: allArtists.length }) : App.i18n.t('artists.count', { count: allArtists.length });
    }

    if (list.length === 0) {
      if (_vl) { _vl.destroy(); _vl = null; }
      _flatList = [];
      listEl.innerHTML = `
        <div class="empty-state">
          <span class="material-symbols-rounded empty-icon">person</span>
          <h2 class="empty-title" data-i18n="common.noResults">无结果</h2>
        </div>
      `;
      return;
    }

    const groups = filterStr ? [{ letter: '', items: list }] : _groupArtists(list);

    _flatList = [];
    groups.forEach(group => {
      if (!filterStr) {
        _flatList.push({ type: 'header', letter: group.letter });
      }
      group.items.forEach(artist => {
        _flatList.push({ type: 'row', artist: artist });
      });
    });

    const canReuse = _vl && _vl.container === listEl;
    if (!canReuse && _vl) { _vl.destroy(); _vl = null; }
    if (!canReuse) listEl.innerHTML = '';

    const scRoll = document.getElementById('content-pane');
    if (scRoll) scRoll.scrollTop = 0;

    if (canReuse) {
      _vl.setItems(_flatList);
      return;
    }

    _vl = new window.VirtualList({
      container: listEl,
      scrollContainer: document.getElementById('content-pane'),
      items: _flatList,
      itemHeight: ROW_HEIGHT,
      estimatedItemHeight: ROW_HEIGHT,
      getHeight: function (item) {
        return item.type === 'header' ? HEADER_HEIGHT : ROW_HEIGHT;
      },
      bufferSize: 8,
      renderItem: function (item, index, el) {
        if (item.type === 'header') {
          el.className = 'az-section-header vl-item';
          el.innerHTML = '<span class="az-section-letter">' + item.letter + '</span>';
          if (window.App.azIndex && App.azIndex.isAlphabetical(_azLetters())) {
            el.classList.add('az-header-action');
            el.onclick = _openLetterIndex;
          } else {
            el.onclick = null;
          }
        } else {
          const artist = item.artist;
          // VirtualList cell owns only the 2px segment gap; the inner row is the
          // actual M3E list item (same structure as .vl-track-row-wrapper).
          el.className = 'vl-artist-row-wrapper vl-item';
          el.onclick = null;

          const name = artist.name || '';
          const bg = App.utils.hashColor(name);
          _seedImageVersion(artist);

          const row = document.createElement('div');
          row.className = 'artist-row';
          row.innerHTML =
            '<div class="artist-avatar" data-artist="' + App.utils.esc(name) + '" style="background:' + bg + ';color:#fff;">' +
              '<span style="font-size:20px;font-weight:700;color:#fff;">' + App.utils.initial(name) + '</span>' +
            '</div>' +
            '<div class="artist-info">' +
              '<p class="artist-name">' + App.utils.esc(name) + '</p>' +
              '<p class="artist-meta">' + App.i18n.t('artists.albumCount', { count: artist.album_count }) + ' · ' +
              App.i18n.t('music.trackCount', { count: artist.track_count }) + '</p>' +
            '</div>' +
            '<span class="material-symbols-rounded artist-chevron">chevron_right</span>';
          el.innerHTML = '';
          el.appendChild(row);

          const url = _imageUrl(name);
          const avEl = row.querySelector('.artist-avatar');
          if (avEl) {
            avEl.addEventListener('contextmenu', function (e) {
              e.preventDefault();
              e.stopPropagation();
              App.contextMenu.showArtist(e.clientX, e.clientY, { name: name }, undefined, avEl);
            });
          }
          if (url && avEl) {
            const state = _avatarProbeState(name, url);
            if (state === 'ok') {

              _applyAvatar(avEl, name, url);
            } else if (state === 'miss') {

            } else {
              const probe = new Image();
              probe.onload = function () {
                _avatarProbeCache.set(name, 'ok');

                if (avEl.dataset.artist !== name) return;
                _applyAvatar(avEl, name, url);
              };
              probe.onerror = function () { _avatarProbeCache.set(name, 'miss'); };
              probe.src = url;
            }
          }

          row.onclick = function () { _renderDetail(container, artist); };
        }
      },
    });
  }

  let _allArtistAlbums = [];
  let _allArtistTracks = [];
  let _currentArtistName = '';
  let _likeBtnEl = null;

  function _paintArtistLikeBtn(btn, liked) {
    if (!btn) return;
    btn.classList.toggle('liked', !!liked);
    btn.setAttribute('aria-pressed', String(!!liked));
    var label = App.i18n.t(liked ? 'liked.unlikeArtist' : 'liked.likeArtist');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    var icon = btn.querySelector('.material-symbols-rounded');
    if (icon) icon.textContent = liked ? 'favorite' : 'favorite_border';
  }

  page.onLikedArtistsChanged = function () {
    if (_likeBtnEl && _currentArtistName) {
      _paintArtistLikeBtn(_likeBtnEl, App.isArtistLiked(_currentArtistName));
    }
  };

  function _renderDetail(container, artist) {

    App.scrollMemory.save('artists');
    // 上一个艺人残留的别名/简介会让「简介」页签在数据回来前先亮起来，先清掉
    _aliasRest = [];
    _bioText = '';
    container.innerHTML = `
      <div class="detail-header">
        <div class="detail-cover" id="detail-cover">
          <div class="detail-cover-blur" id="detail-cover-blur"></div>
          <div class="detail-cover-shape s1"></div>
          <div class="detail-cover-shape s2"></div>
          <div class="detail-cover-shape s3"></div>
          <div class="detail-cover-main" id="detail-avatar"></div>
        </div>
        <div class="detail-cover-gradient"></div>
        <div class="detail-meta">
          <h1 class="detail-name">${App.utils.esc(artist.name)}</h1>
          <p class="detail-sub" id="detail-alias" hidden></p>
          <div class="detail-actions">
            <button class="detail-icon-btn" id="btn-more-artist" aria-haspopup="menu" aria-expanded="false"
                    data-i18n-title="artists.moreActions" data-i18n-aria-label="artists.moreActions">
              <span class="material-symbols-rounded">more_vert</span>
            </button>
            <button class="detail-play-btn" id="btn-play-artist">
              <span class="material-symbols-rounded">play_arrow</span><span data-i18n="artists.playAll">播放全部</span>
            </button>
            <button class="detail-icon-btn" id="btn-like-artist" aria-pressed="false">
              <span class="material-symbols-rounded">favorite_border</span>
            </button>
          </div>
        </div>
      </div>
      <div class="artist-detail-body" id="artist-detail-body">
        <div class="artist-pivot-row">
          <div class="np-pivot artist-pivot" role="tablist">
            <button class="np-pivot-tab active" data-tab="songs" role="tab" aria-selected="true" data-i18n="artists.songs">歌曲</button>
            <button class="np-pivot-tab" data-tab="albums" role="tab" aria-selected="false" data-i18n="artists.albums">专辑</button>
            <button class="np-pivot-tab" data-tab="about" role="tab" aria-selected="false" data-i18n="artists.about" id="artist-about-tab" style="display:none">简介</button>
          </div>
          <p class="artist-pivot-meta" id="artist-pivot-meta"></p>
        </div>
        <div class="artist-panel active" data-panel="songs" id="artist-panel-songs">
          <ul class="track-list" id="artist-songs-list"></ul>
        </div>
        <div class="artist-panel" data-panel="albums" id="artist-panel-albums" hidden>
          <div class="album-grid artist-album-grid" id="artist-album-grid"></div>
        </div>
        <div class="artist-panel" data-panel="about" id="artist-panel-about" hidden>
          <div class="artist-alias-block" id="artist-alias-block" hidden>
            <p class="artist-alias-label" data-i18n="artists.editTabAlias">别名</p>
            <p class="detail-alias" id="detail-alias-rest"></p>
          </div>
          <p class="artist-bio-text" id="artist-bio-text"></p>
        </div>
      </div>
    `;

    if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(container);

    const blurEl = document.getElementById('detail-cover-blur');
    const mainEl = document.getElementById('detail-avatar');
    const headerEl = container.querySelector('.detail-header');
    const coverArea = document.getElementById('detail-cover');
    if (coverArea) {
      coverArea.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        e.stopPropagation();
        App.contextMenu.showArtist(e.clientX, e.clientY, artist, undefined,
          document.getElementById('detail-avatar') || coverArea);
      });
    }

    const placeholderColor = App.utils.hashColor(artist.name);
    const initial = App.utils.initial(artist.name);
    blurEl.style.background = placeholderColor;
    mainEl.style.background = placeholderColor;
    mainEl.innerHTML = `<span style="font-size:48px; color:#fff; font-weight:700;">${initial}</span>`;

    const allTracks = (App.state && App.state.allTracks) ? App.state.allTracks : [];
    const tracks = allTracks.filter(function (t) {
      var names = t.artists || [t.artist || App.i18n.t('common.unknownArtist')];
      return names.indexOf(artist.name) >= 0;
    }).sort(function (a, b) {
      const aa = (a.album || '').toLowerCase(), ab = (b.album || '').toLowerCase();
      if (aa !== ab) return aa < ab ? -1 : 1;
      const da = (a.disc_number || 0), db = (b.disc_number || 0);
      if (da !== db) return da - db;
      return (a.track_number || 0) - (b.track_number || 0);
    });
    _allArtistTracks = tracks;
    _currentArtistName = artist.name;

    var albumMap = {};
    var albumOrder = [];
    for (var i = 0; i < tracks.length; i++) {
      var al = tracks[i].album || App.i18n.t('common.unknownAlbum');
      if (!albumMap[al]) { albumMap[al] = []; albumOrder.push(al); }
      albumMap[al].push(tracks[i]);
    }

    _allArtistAlbums = albumOrder.map(function (alName) {
      var alTracks = albumMap[alName];
      var coverTrack = null;
      for (var j = 0; j < alTracks.length; j++) {
        if (alTracks[j].has_cover) { coverTrack = alTracks[j]; break; }
      }
      // 智能分组会把同一个唱片名下的多个 (album, album_artist) 拼成一张卡片；
      // 这里按「这张唱片在本艺人的曲目里的自然键」去列表接口对齐，
      // 否则卡片上的曲目数/封面/年份会只算这位艺人的那几首，和点进去看到的不一致。
      var merged = _findMergedAlbum(alName, alTracks[0]);
      return {
        name: alName,
        tracks: alTracks,
        cover_track_id: (merged && merged.cover_track_id) || (coverTrack ? coverTrack.id : null),
        track_count: (merged && merged.track_count) || alTracks.length,
        year: (merged && merged.year) || (alTracks[0] ? alTracks[0].year : null),
      };
    });

    // 「N 张专辑 · N 首曲目」不再占 hero 里的一行，改为贴在页签行右侧
    // （hero 底部的过渡区里，不额外吃纵向空间）。数字取自本次实际渲染的
    // 曲目/专辑集合，比列表接口给的 album_count 更贴合下面看到的列表。
    var pivotMetaEl = document.getElementById('artist-pivot-meta');
    if (pivotMetaEl) {
      pivotMetaEl.textContent =
        App.i18n.t('artists.albumCount', { count: _allArtistAlbums.length }) + ' · ' +
        App.i18n.t('music.trackCount', { count: tracks.length });
    }

    _renderSongsPanel();
    _renderAlbumsPanel();
    _setupPivot();

    document.getElementById('btn-play-artist').addEventListener('click', function () {
      App.backend.play_from_list(JSON.stringify(tracks), 0);
    });
    // 编辑/链接收进「更多」菜单：沿用正在播放页那一套锚点快照动画，
    // 菜单从按钮本身弹出、关闭时缩回，避免头部再并排两颗圆按钮。
    var moreBtn = document.getElementById('btn-more-artist');
    if (moreBtn) {
      moreBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!App.contextMenu || !App.contextMenu.showArtistActions) return;
        var r = moreBtn.getBoundingClientRect();
        moreBtn.setAttribute('aria-expanded', 'true');
        document.addEventListener('context-menu-closed', function () {
          moreBtn.setAttribute('aria-expanded', 'false');
        }, { once: true });
        App.contextMenu.showArtistActions(
          { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
          artist,
          moreBtn,
          [
            {
              id: 'edit', icon: 'edit', text: App.i18n.t('artists.editTitle'),
              onSelect: function () { _openEditDialog(artist); },
            },
            {
              id: 'link', icon: 'link', text: App.i18n.t('artists.linkTitle'),
              onSelect: function () { _openLinkDialog(artist); },
            },
          ]);
      });
    }

    var likeBtn = document.getElementById('btn-like-artist');
    _likeBtnEl = likeBtn;
    _paintArtistLikeBtn(likeBtn, App.isArtistLiked(artist.name));
    if (likeBtn) {
      likeBtn.addEventListener('click', function () {
        // 乐观更新：IPC 回来后 liked_artists_changed 事件会再校准一次状态。
        var next = !likeBtn.classList.contains('liked');
        _paintArtistLikeBtn(likeBtn, next);
        App.backend.toggle_liked_artist(artist.name);
      });
    }

    var heroApplied = false;
    var applyHero = function (url) {
      if (heroApplied) {

        if (!url) return;
        var imgEl = headerEl.querySelector('.detail-hero-img');
        if (imgEl) imgEl.style.backgroundImage = 'url(' + url + ')';
        return;
      }
      heroApplied = true;
      headerEl.classList.add('hero');
      var heroImg = document.createElement('div');
      heroImg.className = 'detail-hero-img';
      // 只用 background-color 长写：background 简写会连带把 CSS 里的
      // background-size:cover / background-repeat:no-repeat 重置为默认值，
      // 导致横幅图按原始尺寸平铺。
      heroImg.style.backgroundColor = placeholderColor;
      if (url) heroImg.style.backgroundImage = 'url(' + url + ')';
      headerEl.insertBefore(heroImg, headerEl.firstChild);
      _bindHeroParallax(headerEl, heroImg);
    };

    _seedImageVersion(artist);
    var aUrl = _imageUrl(artist.name);
    var bUrl = _bannerUrl(artist.name);

    headerEl.addEventListener('contextmenu', function (e) {
      if (!headerEl.classList.contains('hero')) return;
      if (!e.target.closest('.detail-hero-img, .detail-cover-gradient')) return;
      e.preventDefault();
      e.stopPropagation();
      var heroEl = headerEl.querySelector('.detail-hero-img');
      var shown = '';
      if (heroEl) {
        var m = /url\((['"]?)(.*?)\1\)/.exec(heroEl.style.backgroundImage || '');
        if (m) shown = m[2];
      }
      App.contextMenu.showArtist(e.clientX, e.clientY, artist, shown || bUrl || aUrl || '',
        heroEl || headerEl);
    });

    var applyArtistColor = function (imgEl) {
      if (!imgEl || !App.utils.extractDominantColor) return;
      try {
        var rgb = App.utils.extractDominantColor(imgEl);
        if (rgb) headerEl.style.setProperty('--artist-rgb', rgb.join(', '));
      } catch (e) {  }
    };

    if (bUrl) {
      var bProbe = new Image();
      bProbe.crossOrigin = 'anonymous';
      bProbe.onload = function () {
        if (bProbe.naturalWidth >= bProbe.naturalHeight) applyHero(bUrl);
        applyArtistColor(bProbe);
        _applyHeroTone(headerEl, bProbe);
      };
      bProbe.onerror = function () {  };
      bProbe.src = bUrl;
    }

    if (aUrl) {
      var probe = new Image();
      probe.crossOrigin = 'anonymous';
      probe.onload = function () {
        applyArtistColor(probe);
        mainEl.style.background = '';
        mainEl.style.backgroundImage = 'url(' + aUrl + ')';
        mainEl.style.backgroundSize = 'cover';
        mainEl.style.backgroundPosition = 'center';
        mainEl.innerHTML = '';
        if (blurEl) {
          blurEl.style.background = '';
          blurEl.style.backgroundImage = 'url(' + aUrl + ')';
          blurEl.style.backgroundSize = 'cover';
          blurEl.style.backgroundPosition = 'center';
          blurEl.style.backgroundRepeat = 'no-repeat';
        }
      };
      probe.onerror = function () {

      };
      probe.src = aUrl;
    }

    _refreshArtistMeta(artist);
  }

  // 别名分两处放：第一个当名字下面的副标题，其余收进「简介」页签。
  // （hero 里塞一排 chips 会把名字压成三行，视觉重心也不对）
  var _aliasRest = [];
  var _bioText = '';

  function _updateAboutTab() {
    var tab = document.getElementById('artist-about-tab');
    if (!tab) return;
    if (_bioText || _aliasRest.length) {
      tab.style.display = '';
    } else if (!tab.classList.contains('active')) {
      // 页签正被打开时不要把它藏掉，否则面板会空白无退路
      tab.style.display = 'none';
    }
  }

  function _paintAliasChips(aliases) {
    var list = (Array.isArray(aliases) ? aliases : []).map(function (a) {
      return String(a == null ? '' : a).trim();
    }).filter(Boolean);

    var subEl = document.getElementById('detail-alias');
    if (subEl && subEl.isConnected) {
      subEl.textContent = list.length ? list[0] : '';
      subEl.hidden = !list.length;
    }

    _aliasRest = list.slice(1);
    var blockEl = document.getElementById('artist-alias-block');
    var restEl = document.getElementById('detail-alias-rest');
    if (blockEl && restEl && restEl.isConnected) {
      restEl.innerHTML = _aliasRest.map(function (a) {
        return '<span class="alias-chip">' + App.utils.esc(a) + '</span>';
      }).join('');
      blockEl.hidden = !_aliasRest.length;
    }
    _updateAboutTab();
  }

  function _paintBio(text) {
    var el = document.getElementById('artist-bio-text');
    if (!el || !el.isConnected) return;
    var t = String(text || '').trim();
    _bioText = t;
    if (!t) {
      el.textContent = '';
      _updateAboutTab();
      return;
    }
    el.textContent = t;
    _updateAboutTab();
  }

  // 别名 chips 与「简介」页签的内容都来自 cover-server（优先返回用户覆盖层）。
  // 抽出来是为了编辑保存后能就地刷新，不必整页重绘丢掉滚动与页签状态。
  // bust=true 时给 URL 挂时间戳，避开编辑器刚打开页面时那次请求留下的缓存。
  function _refreshArtistMeta(artist, bust) {
    if (!artist || !artist.name || typeof window.__coverBase !== 'string') return;
    var q = bust ? ('?v=' + Date.now()) : '';
    var base = window.__coverBase;
    var enc = encodeURIComponent(artist.name);

    if (document.getElementById('detail-alias')) {
      fetch(base + '/artist-aliases/' + enc + q)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (obj) { _paintAliasChips((obj && obj.aliases) || []); })
        .catch(function () {  });
    }

    if (document.getElementById('artist-bio-text')) {
      fetch(base + '/artist-bio/' + enc + q)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        })
        .then(function (text) { _paintBio(text); })
        .catch(function () { _paintBio(''); });
    }
  }

  // 换/清头像后就地刷新详情页的方图、模糊底与横幅，不必整页重绘。
  function _refreshArtistImages(name) {
    var headerEl = document.querySelector('.detail-header');
    var mainEl = document.getElementById('detail-avatar');
    var blurEl = document.getElementById('detail-cover-blur');
    if (!headerEl || !mainEl) return;
    var placeholderColor = App.utils.hashColor(name);
    var url = _imageUrl(name);

    if (!url) return;
    var probe = new Image();
    probe.crossOrigin = 'anonymous';
    probe.onload = function () {
      if (!mainEl.isConnected) return;
      if (App.utils.extractDominantColor) {
        try {
          var rgb = App.utils.extractDominantColor(probe);
          if (rgb) headerEl.style.setProperty('--artist-rgb', rgb.join(', '));
        } catch (e) {  }
      }
      mainEl.style.background = '';
      mainEl.style.backgroundImage = 'url(' + url + ')';
      mainEl.style.backgroundSize = 'cover';
      mainEl.style.backgroundPosition = 'center';
      mainEl.innerHTML = '';
      if (blurEl) {
        blurEl.style.background = '';
        blurEl.style.backgroundImage = 'url(' + url + ')';
        blurEl.style.backgroundSize = 'cover';
        blurEl.style.backgroundPosition = 'center';
        blurEl.style.backgroundRepeat = 'no-repeat';
      }
      var heroImg = headerEl.querySelector('.detail-hero-img');
      if (heroImg && probe.naturalWidth >= probe.naturalHeight) {
        heroImg.style.backgroundImage = 'url(' + url + ')';
      }
      _applyHeroTone(headerEl, probe);
    };
    probe.onerror = function () {
      // 用户把自定义图删了、自动源又没有：退回首字母占位
      if (!mainEl.isConnected) return;
      mainEl.style.backgroundImage = '';
      mainEl.style.background = placeholderColor;
      mainEl.innerHTML = '<span style="font-size:48px; color:#fff; font-weight:700;">' +
        App.utils.initial(name) + '</span>';
      if (blurEl) {
        blurEl.style.backgroundImage = '';
        blurEl.style.background = placeholderColor;
      }
      var heroImg = headerEl.querySelector('.detail-hero-img');
      if (heroImg) heroImg.style.backgroundImage = '';
    };
    probe.src = url;
  }

  function _setupPivot() {
    var tabs = document.querySelectorAll('.artist-pivot .np-pivot-tab');
    var panels = document.querySelectorAll('.artist-detail-body .artist-panel');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.getAttribute('data-tab');
        tabs.forEach(function (t) {
          var isActive = t.getAttribute('data-tab') === target;
          t.classList.toggle('active', isActive);
          t.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
        panels.forEach(function (panel) {
          var show = panel.getAttribute('data-panel') === target;
          panel.classList.toggle('active', show);
          panel.hidden = !show;
        });
      });
    });
  }

  // ── 歌手链接 ────────────────────────────────────────────────────────
  // 后端只保存名称映射；这里的多选、推荐分组与显示名选择都发生在渲染层。
  function _openLinkDialog(artist) {
    if (!artist || !artist.name) return;
    App.utils.call('get_artist_link_candidates', artist.name).then(function (raw) {
      var data = null;
      try { data = JSON.parse(raw); } catch (e) { data = null; }
      if (!data || data.error) {
        App.utils.toast((data && data.error) || App.i18n.t('artists.linkSaveFailed'));
        return;
      }
      _buildLinkDialog(artist, data);
    }).catch(function (err) {
      App.utils.toast(String((err && err.message) || err));
    });
  }

  function _buildLinkDialog(artist, data) {
    var t = function (k, p) { return App.i18n.t(k, p); };
    var esc = function (v) { return App.utils.esc(String(v == null ? '' : v)); };
    var current = data.current || { name: artist.name, members: [artist.name], link_id: null };
    var state = {
      tab: 'relevant',
      query: '',
      selected: new Set(current.members || [current.name]),
      display: current.name,
      saving: false,
    };

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog artist-link-dialog';
    dlg.innerHTML = `
      <div class="artist-link-main">
        <div class="artist-link-left">
          <div class="cmd-dialog-title">${t('artists.linkTitle')}</div>
          <p class="artist-link-hint">${t('artists.linkHint')}</p>
          <div class="artist-link-left-scroll">
            <div class="settings-group-header">${t('artists.linkSelected')}</div>
            <div class="ae-chips artist-link-selected" id="al-selected"></div>
            <div class="settings-group-header">${t('artists.linkDisplayName')}</div>
            <div class="md-seglist artist-link-display" id="al-display"></div>
            <p class="artist-edit-status" id="al-status" role="status" hidden></p>
          </div>
        </div>
        <div class="artist-link-right">
          <div class="md-segbar artist-link-tabs" role="tablist">
            <button type="button" class="md-segbar-btn active" data-tab="relevant" role="tab" aria-selected="true">${t('artists.linkRelevant')}</button>
            <button type="button" class="md-segbar-btn" data-tab="all" role="tab" aria-selected="false">${t('artists.linkAll')}</button>
          </div>
          <input type="text" id="al-search" class="md-text-input artist-link-search" placeholder="${t('artists.linkSearch')}">
          <div class="md-seglist artist-link-candidates" id="al-candidates"></div>
        </div>
      </div>
      <div class="cmd-dialog-actions artist-link-actions">
        <button type="button" class="cmd-dialog-btn artist-link-unlink" id="al-unlink" ${current.link_id ? '' : 'hidden'}>${t('artists.linkUnlink')}</button>
        <button type="button" class="cmd-dialog-btn cmd-dialog-btn--cancel">${t('common.cancel')}</button>
        <button type="button" class="cmd-dialog-btn cmd-dialog-btn--confirm">${t('common.save')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var selectedEl = dlg.querySelector('#al-selected');
    var displayEl = dlg.querySelector('#al-display');
    var candidatesEl = dlg.querySelector('#al-candidates');
    var searchEl = dlg.querySelector('#al-search');
    var statusEl = dlg.querySelector('#al-status');
    var saveBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
    var unlinkBtn = dlg.querySelector('#al-unlink');
    var closed = false;
    var statusTimer = null;

    function flashStatus(msg) {
      if (!msg) return;
      statusEl.textContent = msg;
      statusEl.hidden = false;
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = setTimeout(function () {
        statusEl.hidden = true;
        statusEl.textContent = '';
      }, 2600);
    }

    function renderSelected() {
      selectedEl.innerHTML = '';
      Array.from(state.selected).forEach(function (name) {
        var chip = document.createElement('span');
        chip.className = 'ae-chip';
        chip.innerHTML = esc(name);
        if (name !== current.name) {
          var x = document.createElement('button');
          x.type = 'button';
          x.className = 'ae-chip-x';
          x.setAttribute('aria-label', t('common.close'));
          x.innerHTML = '<span class="material-symbols-rounded">close</span>';
          x.addEventListener('click', function () {
            state.selected.delete(name);
            if (state.display === name) state.display = current.name;
            renderAll();
          });
          chip.appendChild(x);
        }
        selectedEl.appendChild(chip);
      });
      selectedEl.hidden = state.selected.size === 0;
    }

    function renderDisplay() {
      displayEl.innerHTML = '';
      Array.from(state.selected).forEach(function (name) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'settings-row md-row-btn artist-link-display-row';
        row.setAttribute('aria-selected', String(state.display === name));
        row.innerHTML =
          '<span class="settings-row-body"><span class="settings-row-label">' + esc(name) + '</span></span>' +
          '<span class="settings-row-trailing"><span class="material-symbols-rounded">' +
          (state.display === name ? 'radio_button_checked' : 'radio_button_unchecked') + '</span></span>';
        row.addEventListener('click', function () {
          state.display = name;
          renderDisplay();
        });
        displayEl.appendChild(row);
      });
    }

    function reasonLabel(reason) {
      var key = {
        alias: 'artists.linkReasonAlias',
        name: 'artists.linkReasonName',
        album: 'artists.linkReasonAlbum',
        popular: 'artists.linkReasonPopular',
      }[reason];
      return key ? t(key) : '';
    }

    function renderCandidates() {
      candidatesEl.innerHTML = '';
      var q = state.query.trim().toLowerCase();
      var suggested = new Set(data.suggested || []);
      var list = (data.candidates || []).filter(function (c) {
        if (state.tab === 'relevant' && !suggested.has(c.name)) return false;
        if (!q) return true;
        return [c.name].concat(c.members || []).some(function (n) {
          return String(n).toLowerCase().includes(q);
        });
      });
      if (!list.length) {
        var empty = document.createElement('p');
        empty.className = 'ae-empty artist-link-empty';
        empty.textContent = t('artists.linkNoCandidates');
        candidatesEl.appendChild(empty);
        return;
      }
      list.forEach(function (c) {
        var members = c.members || [c.name];
        var selected = members.every(function (n) { return state.selected.has(n); });
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'settings-row md-row-btn artist-link-candidate';
        row.setAttribute('aria-selected', String(selected));
        var reasons = (c.reasons || []).map(reasonLabel).filter(Boolean);
        var sub = [t('music.trackCount', { count: c.track_count || 0 })]
          .concat(reasons).join(' · ');
        row.innerHTML =
          '<span class="settings-row-icon artist-link-initial">' + esc(App.utils.initial(c.name)) + '</span>' +
          '<span class="settings-row-body">' +
            '<span class="settings-row-label">' + esc(c.name) + '</span>' +
            '<span class="settings-row-sub">' + esc(sub) + '</span>' +
          '</span>' +
          '<span class="settings-row-trailing"><span class="material-symbols-rounded">' +
          (selected ? 'check_box' : 'check_box_outline_blank') + '</span></span>';
        row.addEventListener('click', function () {
          if (selected) {
            members.forEach(function (n) {
              if (n !== current.name) state.selected.delete(n);
            });
          } else {
            var add = members.filter(function (n) { return !state.selected.has(n); });
            if (state.selected.size + add.length > 3) {
              flashStatus(t('artists.linkTooMany'));
              return;
            }
            add.forEach(function (n) { state.selected.add(n); });
          }
          if (!state.selected.has(state.display)) state.display = current.name;
          renderAll();
        });
        candidatesEl.appendChild(row);
      });
    }

    function syncActions() {
      saveBtn.disabled = state.selected.size < 2 || state.selected.size > 3 || state.saving;
      saveBtn.style.opacity = saveBtn.disabled ? '0.5' : '';
      unlinkBtn.hidden = !current.link_id;
    }

    function renderAll() {
      renderSelected();
      renderDisplay();
      renderCandidates();
      syncActions();
    }

    function close() {
      if (closed) return;
      closed = true;
      overlay.classList.remove('open');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function refreshAndOpen(name) {
      App.refreshLibraryCache().then(function () {
        App.prefetchArtistImages();
        App.prefetchArtistAliases();
        if (App.navigate) App.navigate('artists', { artist: name });
      });
    }

    function save() {
      if (saveBtn.disabled) return;
      if (state.selected.size < 2) { flashStatus(t('artists.linkNeedTwo')); return; }
      state.saving = true;
      syncActions();
      App.utils.call('save_artist_link', JSON.stringify({
        members: Array.from(state.selected),
        name: state.display,
      })).then(function (raw) {
        var res = null;
        try { res = JSON.parse(raw); } catch (e) { res = null; }
        if (!res || !res.ok) {
          state.saving = false;
          syncActions();
          flashStatus((res && res.error) || t('artists.linkSaveFailed'));
          return;
        }
        close();
        App.utils.toast(t('artists.linkSaved'));
        refreshAndOpen(res.link.name);
      }).catch(function (err) {
        state.saving = false;
        syncActions();
        flashStatus(String((err && err.message) || err));
      });
    }

    function unlink() {
      if (!current.link_id || state.saving) return;
      state.saving = true;
      syncActions();
      App.utils.call('delete_artist_link', current.link_id).then(function (raw) {
        var res = null;
        try { res = JSON.parse(raw); } catch (e) { res = null; }
        if (!res || !res.ok) {
          state.saving = false;
          syncActions();
          flashStatus((res && res.error) || t('artists.linkSaveFailed'));
          return;
        }
        close();
        App.utils.toast(t('artists.linkUnlinked'));
        refreshAndOpen(current.name);
      }).catch(function (err) {
        state.saving = false;
        syncActions();
        flashStatus(String((err && err.message) || err));
      });
    }

    function onKey(e) {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
    }

    dlg.querySelectorAll('.artist-link-tabs .md-segbar-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.dataset.tab;
        dlg.querySelectorAll('.artist-link-tabs .md-segbar-btn').forEach(function (b) {
          var active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        renderCandidates();
      });
    });
    searchEl.addEventListener('input', function () {
      state.query = searchEl.value;
      renderCandidates();
    });
    saveBtn.addEventListener('click', save);
    unlinkBtn.addEventListener('click', unlink);
    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    renderAll();
  }

  // ── 编辑艺人信息 ────────────────────────────────────────────────────
  // 自动抓取是「逐层试探、命中即止」：首选来源张冠李戴时整页信息都错。
  // 这里除了允许手写覆盖，还把各来源的候选摊开让用户自己挑
  // （封面会带上它对应的艺人名，选错人一眼就能看出来）。
  // 覆盖层存在 library.db 的 artist_overrides 表，字段为 NULL 表示继续自动获取。

  var SOURCE_LABEL_KEYS = {
    netease: 'artists.src.netease',
    itunes: 'artists.src.itunes',
    deezer: 'artists.src.deezer',
    audiodb: 'artists.src.audiodb',
    wikipedia: 'artists.src.wikipedia',
    musicbrainz: 'artists.src.musicbrainz',
    kugou: 'artists.src.kugou',
    baike: 'artists.src.baike',
  };

  function _sourceLabel(src) {
    var key = SOURCE_LABEL_KEYS[src];
    return key ? App.i18n.t(key) : String(src || '');
  }

  function _openEditDialog(artist) {
    if (!artist || !artist.name) return;
    var name = artist.name;

    // 别名/简介的「自动值」直接取详情页已渲染的内容：这两个端点在冷缓存时要打
    // MusicBrainz / 网易云等外部源，自己再请求一次会让弹窗卡好几秒才出现。
    var pageAliases = Array.prototype.map.call(
      document.querySelectorAll('#detail-alias .alias-chip'),
      function (el) { return el.textContent.trim(); }
    ).filter(Boolean);
    var bioEl = document.getElementById('artist-bio-text');
    var pageBio = bioEl ? bioEl.textContent.trim() : '';

    App.utils.call('get_artist_override', name).then(function (raw) {
      var ov = null;
      try { ov = JSON.parse(raw); } catch (e) { ov = null; }
      _buildEditDialog(artist, ov, pageAliases, pageBio);
    }).catch(function (err) {
      // 读不到覆盖记录时宁可不开：否则弹窗会把「已自定义」当成「自动」，
      // 一保存就把用户之前的修正抹掉。
      App.utils.toast(String((err && err.message) || err));
    });
  }

  function _buildEditDialog(artist, ov, pageAliases, pageBio) {
    var name = artist.name;
    var base = window.__coverBase || '';
    var t = function (k, p) { return App.i18n.t(k, p); };
    var esc = function (v) { return App.utils.esc(String(v == null ? '' : v)); };

    var customAliases = !!(ov && Array.isArray(ov.aliases));
    var customBio = !!(ov && typeof ov.bio === 'string');

    var state = {
      tab: 'image',
      // 别名/简介的「自动值」＝打开弹窗时页面上显示的内容
      autoAliases: customAliases ? [] : pageAliases.slice(),
      customAliases: customAliases,
      aliasList: customAliases ? ov.aliases.slice() : pageAliases.slice(),
      autoBio: customBio ? '' : (pageBio || ''),
      customBio: customBio,
      bio: customBio ? (ov.bio || '') : (pageBio || ''),
      customImage: !!(ov && ov.image_path),
      imageId: '',       // 已应用的候选 id（用户点过才有）
      cand: null,        // 网络候选（异步到达）
      candDone: false,
    };

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog artist-edit';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">${t('artists.editTitle')}</div>
      <div class="md-segbar ae-seg" role="tablist">
        <button type="button" class="md-segbar-btn" data-tab="image" role="tab" aria-selected="true">${t('artists.editTabImage')}</button>
        <button type="button" class="md-segbar-btn" data-tab="alias" role="tab" aria-selected="false">${t('artists.editTabAlias')}</button>
        <button type="button" class="md-segbar-btn" data-tab="bio" role="tab" aria-selected="false">${t('artists.editTabBio')}</button>
      </div>
      <div class="artist-edit-body">
        <div class="ae-panel active" data-panel="image">
          <div class="ae-current">
            <div class="ae-avatar" id="ae-avatar"></div>
            <div class="ae-current-text">
              <p class="ae-current-name">${esc(name)}</p>
              <p class="ae-current-sub" id="ae-img-state"></p>
            </div>
            <div class="ae-current-actions">
              <button type="button" class="ae-text-btn" id="ae-pick-local">${t('artists.editPickLocal')}</button>
              <button type="button" class="ae-text-btn" id="ae-clear-img">${t('artists.editRemoveImage')}</button>
            </div>
          </div>
          <div class="settings-group-header">${t('artists.editNetwork')}</div>
          <div class="ae-grid" id="ae-grid"></div>
          <p class="ae-empty" id="ae-img-empty" hidden></p>
          <p class="artist-edit-hint">${t('artists.editImageHint')}</p>
        </div>

        <div class="ae-panel" data-panel="alias">
          <div class="artist-edit-field">
            <div class="artist-edit-label-row">
              <span class="artist-edit-label">${t('artists.editTabAlias')}</span>
              <button type="button" class="ae-text-btn" id="ae-alias-reset">${t('artists.editResetAuto')}</button>
            </div>
            <div class="ae-chips" id="ae-chips"></div>
            <input type="text" id="ae-alias-input" class="md-text-input"
                   placeholder="${t('artists.editAliasPlaceholder')}">
            <p class="artist-edit-hint" id="ae-alias-hint"></p>
          </div>
          <div class="settings-group-header">${t('artists.editNetwork')}</div>
          <div class="md-seglist" id="ae-alias-cands"></div>
        </div>

        <div class="ae-panel" data-panel="bio">
          <div class="artist-edit-field">
            <div class="artist-edit-label-row">
              <span class="artist-edit-label">${t('artists.editTabBio')}</span>
              <button type="button" class="ae-text-btn" id="ae-bio-reset">${t('artists.editResetAuto')}</button>
            </div>
            <textarea id="ae-bio" class="md-textarea" rows="8"
                      placeholder="${t('artists.editBioPlaceholder')}"></textarea>
            <p class="artist-edit-hint" id="ae-bio-hint"></p>
          </div>
          <div class="settings-group-header">${t('artists.editNetwork')}</div>
          <div class="md-seglist" id="ae-bio-cands"></div>
        </div>
      </div>
      <p class="artist-edit-status" id="ae-status" role="status" hidden></p>
      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">${t('common.cancel')}</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">${t('common.save')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var $ = function (sel) { return dlg.querySelector(sel); };
    var avatarEl = $('#ae-avatar');
    var imgStateEl = $('#ae-img-state');
    var gridEl = $('#ae-grid');
    var imgEmptyEl = $('#ae-img-empty');
    var chipsEl = $('#ae-chips');
    var aliasInput = $('#ae-alias-input');
    var aliasHint = $('#ae-alias-hint');
    var aliasReset = $('#ae-alias-reset');
    var aliasCandsEl = $('#ae-alias-cands');
    var bioEl = $('#ae-bio');
    var bioHint = $('#ae-bio-hint');
    var bioReset = $('#ae-bio-reset');
    var bioCandsEl = $('#ae-bio-cands');
    var statusEl = $('#ae-status');

    var closed = false;

    // 对话框 overlay 的层级高于 toast，反馈只能写在框内
    var statusTimer = null;
    function flashStatus(msg) {
      if (!msg) return;
      statusEl.textContent = msg;
      statusEl.hidden = false;
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = setTimeout(function () {
        statusEl.hidden = true;
        statusEl.textContent = '';
      }, 2600);
    }

    function emptyHint(text) {
      var p = document.createElement('p');
      p.className = 'ae-empty';
      p.innerHTML = '<span class="material-symbols-rounded">search</span><span>' + esc(text) + '</span>';
      // 网络抖一下就「没有结果」太被动，给个重试入口
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'ae-text-btn';
      retry.textContent = t('artists.editRetry');
      retry.addEventListener('click', function () { loadCandidates(); });
      p.appendChild(retry);
      return p;
    }
    function loadingHint() {
      var p = document.createElement('p');
      p.className = 'ae-empty';
      p.innerHTML = '<span class="material-symbols-rounded">search</span><span>' + esc(t('artists.editSearching')) + '</span>';
      return p;
    }

    // ── 页签 ──────────────────────────────────────────────────────
    var tabBtns = Array.prototype.slice.call(dlg.querySelectorAll('.ae-seg .md-segbar-btn'));
    var panels = Array.prototype.slice.call(dlg.querySelectorAll('.ae-panel'));
    tabBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tab = btn.dataset.tab;
        state.tab = tab;
        tabBtns.forEach(function (b) { b.setAttribute('aria-selected', String(b === btn)); });
        panels.forEach(function (p) { p.classList.toggle('active', p.dataset.panel === tab); });
        dlg.querySelector('.artist-edit-body').scrollTop = 0;
      });
    });

    // ── 图片 ──────────────────────────────────────────────────────
    function paintAvatar() {
      var url = _imageUrl(name);
      avatarEl.style.backgroundImage = '';
      avatarEl.textContent = App.utils.initial(name);
      if (!url) return;
      var probe = new Image();
      probe.onload = function () {
        avatarEl.style.backgroundImage = 'url(' + url + ')';
        avatarEl.textContent = '';
      };
      probe.src = url;
    }

    function paintImageState() {
      imgStateEl.textContent = state.customImage
        ? t('artists.editSrcCustom')
        : (state.imageId ? t('artists.editSrcCustom') : '');
      if (!imgStateEl.textContent) {
        var has = !!_imageUrl(name);
        imgStateEl.textContent = has ? t('artists.editSrcAuto') : t('artists.editSrcNone');
      }
    }

    function syncImageSelection() {
      Array.prototype.forEach.call(gridEl.querySelectorAll('.ae-thumb'), function (btn) {
        var on = btn.dataset.id === state.imageId;
        btn.setAttribute('aria-selected', String(on));
        var old = btn.querySelector('.ae-thumb-check');
        if (on && !old) {
          var span = document.createElement('span');
          span.className = 'ae-thumb-check';
          span.innerHTML = '<span class="material-symbols-rounded">check</span>';
          btn.appendChild(span);
        } else if (!on && old) {
          old.remove();
        }
      });
    }

    function renderImageCandidates() {
      var list = (state.cand && state.cand.images) || [];
      gridEl.innerHTML = '';
      if (!state.candDone) {
        imgEmptyEl.hidden = true;
        gridEl.appendChild(loadingHint());
        return;
      }
      if (!list.length) {
        imgEmptyEl.hidden = true;
        gridEl.appendChild(emptyHint(t('artists.editNoCandidates')));
        return;
      }
      imgEmptyEl.hidden = true;
      list.forEach(function (c) {
        var cell = document.createElement('div');
        cell.className = 'ae-cell';
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ae-thumb';
        btn.dataset.id = c.id;
        btn.style.backgroundImage = 'url(' + base + c.url + ')';
        btn.setAttribute('aria-selected', String(c.id === state.imageId));
        var label = _sourceLabel(c.source) + (c.artistName ? ' · ' + c.artistName : '');
        btn.setAttribute('aria-label', label);
        if (c.id === state.imageId) {
          var chk = document.createElement('span');
          chk.className = 'ae-thumb-check';
          chk.innerHTML = '<span class="material-symbols-rounded">check</span>';
          btn.appendChild(chk);
        }
        btn.addEventListener('click', function () { applyCandidateImage(c); });
        var nameCap = document.createElement('span');
        nameCap.className = 'ae-src-name';
        nameCap.textContent = c.artistName || _sourceLabel(c.source);
        nameCap.title = label;
        var srcCap = document.createElement('span');
        srcCap.className = 'ae-src';
        srcCap.textContent = _sourceLabel(c.source);
        cell.appendChild(btn);
        cell.appendChild(nameCap);
        cell.appendChild(srcCap);
        gridEl.appendChild(cell);
      });
    }

    function onImageApplied(version, imageId, isCustom) {
      if (!version) return;
      _imageVersion[name] = version;
      _avatarProbeCache.delete(name);
      state.imageId = imageId || '';
      state.customImage = !!isCustom;
      paintAvatar();
      paintImageState();
      syncImageSelection();
      _refreshArtistImages(name);
    }

    function applyCandidateImage(c) {
      App.utils.call('apply_artist_image_candidate', name, c.id).then(function (raw) {
        var res = {};
        try { res = JSON.parse(raw) || {}; } catch (e) {  }
        if (!res.ok) { flashStatus(t('artists.editSaveFailed')); return; }
        onImageApplied(res.version, c.id, true);
        flashStatus(t('artists.editImageChanged'));
      });
    }

    $('#ae-pick-local').addEventListener('click', function () {
      App.utils.call('pick_artist_image', name).then(function (raw) {
        var res = {};
        try { res = JSON.parse(raw) || {}; } catch (e) {  }
        if (res.canceled) return;
        if (!res.ok) { flashStatus(t('artists.editSaveFailed')); return; }
        onImageApplied(res.version, '', true);
        flashStatus(t('artists.editImageChanged'));
      });
    });

    $('#ae-clear-img').addEventListener('click', function () {
      App.utils.call('clear_artist_image', name).then(function (raw) {
        var res = {};
        try { res = JSON.parse(raw) || {}; } catch (e) {  }
        if (!res.ok) { flashStatus(t('artists.editSaveFailed')); return; }
        onImageApplied(res.version, '', false);
        flashStatus(t('artists.editImageCleared'));
      });
    });

    // ── 别名 ──────────────────────────────────────────────────────
    function paintChips() {
      chipsEl.innerHTML = state.aliasList.map(function (a, i) {
        return '<span class="ae-chip">' + esc(a) +
          '<button type="button" class="ae-chip-x" data-i="' + i + '" aria-label="' + esc(t('artists.editRemoveAlias')) + '">' +
          '<span class="material-symbols-rounded">close</span></button></span>';
      }).join('');
      chipsEl.hidden = state.aliasList.length === 0;
      aliasHint.textContent = state.customAliases ? t('artists.editAliasCustom') : t('artists.editAliasAuto');
      aliasReset.hidden = !state.customAliases;
    }

    function addAlias(raw) {
      var v = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!v) return;
      var lower = v.toLowerCase();
      if (state.aliasList.some(function (a) { return String(a).toLowerCase() === lower; })) return;
      state.aliasList.push(v);
      state.customAliases = true;
      paintChips();
    }

    chipsEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.ae-chip-x');
      if (!btn) return;
      var i = parseInt(btn.dataset.i, 10);
      if (!isFinite(i)) return;
      state.aliasList.splice(i, 1);
      state.customAliases = true;
      paintChips();
    });

    aliasInput.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === '、') {
        e.preventDefault();
        addAlias(aliasInput.value);
        aliasInput.value = '';
      } else if (e.key === 'Backspace' && !aliasInput.value && state.aliasList.length) {
        state.aliasList.pop();
        state.customAliases = true;
        paintChips();
      }
    });
    aliasInput.addEventListener('blur', function () {
      if (aliasInput.value.trim()) { addAlias(aliasInput.value); aliasInput.value = ''; }
    });

    aliasReset.addEventListener('click', function () {
      state.customAliases = false;
      state.aliasList = state.autoAliases.slice();
      paintChips();
    });

    function renderAliasCandidates() {
      aliasCandsEl.innerHTML = '';
      if (!state.candDone) { aliasCandsEl.appendChild(loadingHint()); return; }
      var groups = (state.cand && state.cand.aliasGroups) || [];
      if (!groups.length) { aliasCandsEl.appendChild(emptyHint(t('artists.editNoCandidates'))); return; }
      groups.forEach(function (g) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'settings-row md-row-btn';
        row.innerHTML =
          '<span class="settings-row-body">' +
            '<span class="settings-row-label">' + esc(_sourceLabel(g.source)) + '</span>' +
            '<span class="settings-row-sub">' + esc(g.aliases.join(' · ')) + '</span>' +
          '</span>' +
          '<span class="settings-row-trailing">' +
            '<span class="material-symbols-rounded">chevron_right</span>' +
          '</span>';
        row.addEventListener('click', function () {
          state.customAliases = true;
          state.aliasList = g.aliases.slice();
          paintChips();
          flashStatus(t('artists.editApplied'));
        });
        aliasCandsEl.appendChild(row);
      });
    }

    // ── 介绍 ──────────────────────────────────────────────────────
    function paintBioHint() {
      bioHint.textContent = state.customBio ? t('artists.editBioCustom') : t('artists.editBioAuto');
      bioReset.hidden = !state.customBio;
    }
    // 只在这里写 textarea.value：输入过程中再赋值会打断中文输入法的组合状态
    function paintBio() {
      bioEl.value = state.bio;
      paintBioHint();
    }

    bioEl.addEventListener('input', function () {
      state.bio = bioEl.value;
      state.customBio = state.bio.trim() !== state.autoBio.trim();
      paintBioHint();
    });
    bioReset.addEventListener('click', function () {
      state.customBio = false;
      state.bio = state.autoBio;
      paintBio();
    });

    function renderBioCandidates() {
      bioCandsEl.innerHTML = '';
      if (!state.candDone) { bioCandsEl.appendChild(loadingHint()); return; }
      var bios = (state.cand && state.cand.bios) || [];
      if (!bios.length) { bioCandsEl.appendChild(emptyHint(t('artists.editNoCandidates'))); return; }
      bios.forEach(function (b) {
        var snippet = b.text.length > 76 ? b.text.slice(0, 76) + '…' : b.text;
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'settings-row md-row-btn';
        row.innerHTML =
          '<span class="settings-row-body">' +
            '<span class="settings-row-label">' + esc(_sourceLabel(b.source)) + '</span>' +
            '<span class="settings-row-sub">' + esc(snippet) + '</span>' +
          '</span>' +
          '<span class="settings-row-trailing">' +
            '<span class="material-symbols-rounded">chevron_right</span>' +
          '</span>';
        row.addEventListener('click', function () {
          state.customBio = true;
          state.bio = b.text;
          paintBio();
          flashStatus(t('artists.editApplied'));
        });
        bioCandsEl.appendChild(row);
      });
    }

    // ── 首屏 ──────────────────────────────────────────────────────
    paintAvatar();
    paintImageState();
    paintChips();
    paintBio();
    renderImageCandidates();
    renderAliasCandidates();
    renderBioCandidates();

    function paintAllCandidates() {
      renderImageCandidates();
      renderAliasCandidates();
      renderBioCandidates();
    }

    function loadCandidates() {
      if (!base) {
        state.candDone = true;
        paintAllCandidates();
        return;
      }
      state.candDone = false;
      state.cand = null;
      paintAllCandidates();
      fetch(base + '/artist-candidates/' + encodeURIComponent(name))
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          if (closed) return;
          state.cand = data || null;
          state.candDone = true;
          paintAllCandidates();
        })
        .catch(function () {
          if (closed) return;
          state.cand = null;
          state.candDone = true;
          paintAllCandidates();
        });
    }

    loadCandidates();

    function close() {
      if (closed) return;
      closed = true;
      overlay.classList.remove('open');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function save() {
      var patch = {
        aliases: state.customAliases ? state.aliasList : null,
        bio: state.customBio ? state.bio : null,
      };
      App.utils.call('save_artist_override', name, JSON.stringify(patch)).then(function (raw) {
        var res = {};
        try { res = JSON.parse(raw) || {}; } catch (e) {  }
        if (!res.ok) { flashStatus(t('artists.editSaveFailed')); return; }
        close();
        App.utils.toast(t('artists.editSaved'));

        // 先用对话框里的结果就地画一遍：自动值那条路还得回服务端取，
        // 直接等请求会有一段「保存了却看不到变化」的空窗。
        _paintAliasChips(state.customAliases ? state.aliasList : state.autoAliases);
        _paintBio(state.customBio ? state.bio : state.autoBio);
        _refreshArtistMeta(artist, true);
      });
    }

    function onKey(e) {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    dlg.querySelector('.cmd-dialog-btn--confirm').addEventListener('click', save);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
  }

  function _renderSongsPanel() {
    var listEl = document.getElementById('artist-songs-list');
    if (!listEl) return;

    listEl.innerHTML = '';

    if (_allArtistTracks.length === 0) {
      listEl.innerHTML =
        '<div class="artist-album-empty">' + App.i18n.t('artists.noTracks') + '</div>';
      return;
    }

    var frag = document.createDocumentFragment();
    _allArtistTracks.forEach(function (track, i) {
      var li = App.utils.trackRow(track, i + 1, function (clickedTrack, idx) {
        App.backend.play_from_list(JSON.stringify(_allArtistTracks), idx);
      }, true, i);
      frag.appendChild(li);
    });
    listEl.appendChild(frag);
  }

  function _renderAlbumsPanel() {
    var gridEl = document.getElementById('artist-album-grid');
    if (!gridEl) return;
    gridEl.innerHTML = '';

    if (_allArtistAlbums.length === 0) {
      gridEl.innerHTML =
        '<div class="artist-album-empty">' + App.i18n.t('artists.noTracks') + '</div>';
      return;
    }

    var frag = document.createDocumentFragment();
    _allArtistAlbums.forEach(function (album) {
      var card = document.createElement('div');
      card.className = 'album-card';

      var coverHtml = '';
      if (album.cover_track_id) {
        coverHtml = '<img src="' + window.coverUrl(album.cover_track_id, 512) + '" alt="" loading="lazy">';
      } else {
        var bg = App.utils.hashColor(album.name);
        coverHtml =
          '<div style="width:100%; height:100%; background:' + bg + '; display:flex; align-items:center; justify-content:center;">' +
            '<span class="album-cover-letter">' + App.utils.initial(album.name) + '</span>' +
          '</div>';
      }

      card.innerHTML =
        '<div class="album-cover">' + coverHtml + '</div>' +
        '<div class="album-info">' +
          '<p class="album-name">' + App.utils.esc(album.name) + '</p>' +
          '<p class="album-meta">' + (album.year || '?') + ' · ' + App.i18n.t('albums.trackCountShort', { count: album.track_count }) + '</p>' +
        '</div>';

      var rawAlbumArtist = (album.tracks && album.tracks[0])
        ? (album.tracks[0].album_artist || album.tracks[0].artist || '')
        : _currentArtistName;
      card._albumData = {
        album: album.name,
        album_artist: rawAlbumArtist,
        cover_track_id: album.cover_track_id,
        year: album.year,
        track_count: album.track_count,
      };

      card.addEventListener('click', function () {
        App.navigate('albums', { album: album.name, album_artist: rawAlbumArtist });
      });
      frag.appendChild(card);
    });
    gridEl.appendChild(frag);
  }

  page.updatePlayState = function () {

    var list = document.getElementById('artist-songs-list');
    if (!list) return;
    var currentId = App.state.currentTrack ? App.state.currentTrack.id : null;
    Array.prototype.forEach.call(list.children, function (li) {
      if (li.dataset.trackId === currentId) {
        li.classList.add('playing');
      } else {
        li.classList.remove('playing');
      }
    });
  };

})();
