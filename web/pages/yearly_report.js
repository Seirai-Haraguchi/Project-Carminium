(function () {
  'use strict';

  window.App = window.App || {};
  const page = {};
  window.App.pages = window.App.pages || {};
  window.App.pages.yearly_report = page;

  let _data = null;
  let _topTracks = [];
  let _recapTrackIds = [];
  let _recapPlaylistId = null;
  let _recapPlaylistName = '';
  let _recapPromise = null;
  let _pageGeneration = 0;

  function _t(key, params) {
    return App.i18n.t(key, params);
  }

  function _esc(value) {
    return App.utils.esc(value == null ? '' : value);
  }

  function _fmtInt(value) {
    const n = Math.round(Number(value) || 0);
    try {
      return n.toLocaleString(App.i18n.getLang());
    } catch (e) {
      return String(n);
    }
  }

  function _yearShort(year) {
    return String(year == null ? new Date().getFullYear() : year).slice(-2);
  }

  function _minutes(ms) {
    return Math.round((Number(ms) || 0) / 60000);
  }

  /** 双列时每列的起始行数；窄屏单列忽略这个变量。 */
  function _rowCount(items) {
    return Math.ceil((items || []).length / 2) || 1;
  }

  function _releasePageMemory() {
    _pageGeneration++;
    if (_replayEl) _closeReplay();
    _data = null;
    _topTracks = [];
    _recapTrackIds = [];
    _recapPromise = null;
    _replaySlides = null;
    if (_bgm) {
      _bgm.profiles = Object.create(null);
      _bgm.transitionPoints = Object.create(null);
      _bgm.pending = Object.create(null);
      _bgm = null;
    }
  }

  var _cleanupRegistered = false;

  page.render = function (container) {
    _pageGeneration++;
    if (!_cleanupRegistered && window.MemoryManager && window.MemoryManager.onNavigationCleanup) {
      window.MemoryManager.onNavigationCleanup(_releasePageMemory);
      _cleanupRegistered = true;
    }
    if (_replayEl) _closeReplay();
    _recapPlaylistId = null;
    _recapPlaylistName = '';
    _recapPromise = null;
    _recapTrackIds = [];
    container.innerHTML = `
      <div class="yr-page">
        <div class="page-top">
          <div class="page-header">
            <div class="page-header-left">
              <h1 class="page-title" data-i18n="yearlyReport.title">年度回顾</h1>
            </div>
          </div>
        </div>
        <div class="yr-report-body" id="yr-report-body">
          <div class="yr-loading">
            <span class="material-symbols-rounded">progress_activity</span>
            <p data-i18n="yearlyReport.loading">正在生成年度回顾…</p>
          </div>
        </div>
      </div>
    `;
    _load();
  };

  function _load() {
    const year = new Date().getFullYear();
    const generation = _pageGeneration;
    App.utils.call('get_yearly_report', String(year)).then(function (raw) {
      if (generation !== _pageGeneration) return;
      _data = JSON.parse(raw);
      _topTracks = Array.isArray(_data.topTracks) ? _data.topTracks : [];
      _recapTrackIds = Array.isArray(_data.recapTrackIds) && _data.recapTrackIds.length
        ? _data.recapTrackIds
        : _topTracks.map(function (track) { return track.id; });
      _renderReport();
    }).catch(function (err) {
      if (generation !== _pageGeneration) return;
      console.error('[yearly_report] load failed:', err);
      const host = document.getElementById('yr-report-body');
      if (host) {
        host.innerHTML = `
          <div class="empty-state">
            <span class="material-symbols-rounded empty-icon">error</span>
            <h2 class="empty-title">${_esc(_t('yearlyReport.loadFailed'))}</h2>
          </div>
        `;
      }
    });
  }

  function _renderReport() {
    const host = document.getElementById('yr-report-body');
    if (!host) return;

    const d = _data || {};
    if (!d.totalPlays) {
      host.innerHTML = `
        <div class="empty-state">
          <span class="material-symbols-rounded empty-icon">auto_awesome</span>
          <h2 class="empty-title">${_esc(_t('yearlyReport.empty'))}</h2>
          <p class="empty-sub">${_esc(_t('yearlyReport.emptyHint'))}</p>
        </div>
      `;
      return;
    }

    const parts = [];
    parts.push(_heroHTML(d));
    if (d.topArtists && d.topArtists.length) parts.push(_artistsHTML(d.topArtists));
    if (_topTracks.length) parts.push(_songsHTML());
    if (d.topAlbums && d.topAlbums.length) parts.push(_albumsHTML(d.topAlbums));
    if (d.topGenres && d.topGenres.length) parts.push(_genresHTML(d.topGenres));
    parts.push(_statsHTML(d));
    parts.push(_footerHTML(d));

    host.innerHTML = parts.join('');
    _renderSongRows();
    _hydrateArtistAvatars(host);
    _bind(host);
  }

  function _heroHTML(d) {
    const year = _yearShort(d.year);
    // 与主页的 Resonance 横幅保持同一套设计：渐变底 + 散布 Material Shapes + 居中标题。
    return `
      <button type="button" class="yr-banner" data-replay-start
              aria-label="${_esc(_t('yearlyReport.replayStart'))}">
        <span class="yr-shapes" aria-hidden="true">
          <svg class="yr-shape" style="--x:93%;--y:15%;--s:104px;--r:8deg;--o:.17" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="20"/>
            <circle cx="82" cy="50" r="18"/><circle cx="73" cy="73" r="18"/>
            <circle cx="50" cy="82" r="18"/><circle cx="27" cy="73" r="18"/>
            <circle cx="18" cy="50" r="18"/><circle cx="27" cy="27" r="18"/>
            <circle cx="50" cy="18" r="18"/><circle cx="73" cy="27" r="18"/>
          </svg>
          <svg class="yr-shape" style="--x:6%;--y:20%;--s:62px;--r:-6deg;--o:.34" viewBox="0 0 100 100">
            <path d="M50 0C55 31 69 45 100 50C69 55 55 69 50 100C45 69 31 55 0 50C31 45 45 31 50 0Z"/>
          </svg>
          <svg class="yr-shape" style="--x:16%;--y:77%;--s:42px;--o:.3" viewBox="0 0 100 100">
            <rect x="16" y="16" width="68" height="68" rx="16" transform="rotate(45 50 50)"/>
          </svg>
          <svg class="yr-shape" style="--x:33%;--y:11%;--s:20px;--o:.28" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="50"/>
          </svg>
          <svg class="yr-shape" style="--x:3%;--y:55%;--s:66px;--r:38deg;--o:.26" viewBox="0 0 100 100">
            <rect x="30" y="0" width="40" height="100" rx="20"/>
          </svg>
          <svg class="yr-shape" style="--x:71%;--y:8%;--s:26px;--r:14deg;--o:.28" viewBox="0 0 100 100">
            <rect x="8" y="8" width="84" height="84" rx="26"/>
          </svg>
          <svg class="yr-shape" style="--x:89%;--y:70%;--s:54px;--r:-10deg;--o:.3" viewBox="0 0 100 100">
            <path d="M8 100V50a42 42 0 0 1 84 0v50Z"/>
          </svg>
          <svg class="yr-shape" style="--x:63%;--y:90%;--s:46px;--r:18deg;--o:.24" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="28"/>
            <circle cx="28" cy="28" r="26"/><circle cx="72" cy="28" r="26"/>
            <circle cx="72" cy="72" r="26"/><circle cx="28" cy="72" r="26"/>
          </svg>
          <svg class="yr-shape" style="--x:45%;--y:93%;--s:18px;--r:180deg;--o:.3" viewBox="0 0 100 100">
            <path d="M0 100a50 50 0 0 1 100 0Z"/>
          </svg>
          <svg class="yr-shape" style="--x:24%;--y:90%;--s:18px;--o:.26" viewBox="0 0 100 100">
            <rect x="8" y="8" width="84" height="84" rx="26"/>
          </svg>
          <svg class="yr-shape" style="--x:57%;--y:9%;--s:20px;--r:12deg;--o:.3" viewBox="0 0 100 100">
            <path d="M50 0C55 31 69 45 100 50C69 55 55 69 50 100C45 69 31 55 0 50C31 45 45 31 50 0Z"/>
          </svg>
          <svg class="yr-shape" style="--x:97%;--y:38%;--s:44px;--r:90deg;--o:.22" viewBox="0 0 100 100">
            <rect x="30" y="0" width="40" height="100" rx="20"/>
          </svg>
        </span>
        <span class="yr-banner-title">Resonance '${_esc(year)}</span>
      </button>
    `;
  }

  function _artistsHTML(artists) {
    const rows = artists.map(function (artist, index) {
      const name = artist.name || _t('common.unknownArtist');
      const bg = App.utils.hashColor(name);
      return `
        <div class="artist-row" role="button" tabindex="0" data-artist="${_esc(name)}">
          <span class="track-num"><span class="track-num-text">${index + 1}</span></span>
          <div class="artist-avatar" style="background:${bg};color:#fff;">
            <span>${_esc(App.utils.initial(name))}</span>
          </div>
          <div class="artist-info">
            <p class="artist-name">${_esc(name)}</p>
            <p class="artist-meta">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(artist.play_count) }))}</p>
          </div>
          <span class="material-symbols-rounded artist-chevron">chevron_right</span>
        </div>
      `;
    }).join('');

    return `
      <section class="yr-section">
        <div class="section-heading">
          <span class="section-title">${_esc(_t('yearlyReport.topArtists'))}</span>
          <span class="section-count">${_esc(_t('yearlyReport.topArtistsDesc'))}</span>
        </div>
        <div class="artist-list yr-artist-list yr-list-grid" style="--yr-rows:${_rowCount(artists)}">${rows}</div>
      </section>
    `;
  }

  function _hydrateArtistAvatars(host) {
    if (!window.artistImageUrl) return;
    host.querySelectorAll('.yr-artist-list .artist-row[data-artist]').forEach(function (row) {
      const name = row.dataset.artist;
      const avatar = row.querySelector('.artist-avatar');
      if (!name || !avatar) return;
      const url = window.artistImageUrl(name);
      if (!url) return;
      avatar.dataset.artist = name;
      const probe = new Image();
      probe.onload = function () {
        if (avatar.dataset.artist !== name) return;
        avatar.innerHTML = `<img src="${_esc(url)}" alt="" loading="lazy">`;
      };
      probe.src = url;
    });
  }

  function _songsHTML() {
    return `
      <section class="yr-section">
        <div class="section-heading">
          <span class="section-title">${_esc(_t('yearlyReport.topSongs'))}</span>
          <span class="section-count">${_esc(_t('yearlyReport.topSongsDesc'))}</span>
        </div>
        <ul class="track-list yr-list-grid" id="yr-track-list" style="--yr-rows:${_rowCount(_topTracks)}"></ul>
      </section>
    `;
  }

  function _renderSongRows() {
    const list = document.getElementById('yr-track-list');
    if (!list) return;

    const frag = document.createDocumentFragment();
    _topTracks.forEach(function (track, index) {
      const row = App.utils.trackRow(track, index + 1, function (clicked, playIndex) {
        App.backend.play_from_list(JSON.stringify(_topTracks), playIndex);
      }, true, index, 128);
      const count = row.querySelector('.track-duration');
      if (count) {
        count.textContent = _t('yearlyReport.playCount', { count: _fmtInt(track.play_count) });
      }
      frag.appendChild(row);
    });
    list.appendChild(frag);
  }

  function _albumsHTML(albums) {
    const cards = albums.map(function (album) {
      const cover = (album.cover_track_id && window.coverUrl)
        ? `<img src="${_esc(window.coverUrl(album.cover_track_id, 256))}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : '';
      const bg = App.utils.hashColor(album.name || '');
      const letter = _esc(App.utils.initial(album.name || ''));
      return `
        <div class="album-card yr-album" role="button" tabindex="0"
             data-album="${_esc(album.name || '')}"
             data-album-artist="${_esc(album.artist || '')}">
          <div class="album-cover">
            <span class="yr-cover-fallback" style="background:${bg}">
              <span class="album-cover-letter">${letter}</span>
            </span>
            ${cover}
          </div>
          <div class="album-info">
            <p class="album-name">${_esc(album.name || _t('common.unknownAlbum'))}</p>
            <p class="album-meta">${_esc(album.artist || _t('common.unknownArtist'))} · ${_esc(_t('yearlyReport.playCount', { count: _fmtInt(album.play_count) }))}</p>
          </div>
        </div>
      `;
    }).join('');

    return `
      <section class="yr-section">
        <div class="section-heading">
          <span class="section-title">${_esc(_t('yearlyReport.topAlbums'))}</span>
          <span class="section-count">${_esc(_t('yearlyReport.topAlbumsDesc'))}</span>
        </div>
        <div class="yr-album-grid">${cards}</div>
      </section>
    `;
  }

  function _genresHTML(genres) {
    const max = genres.reduce(function (m, g) { return Math.max(m, g.play_count || 0); }, 0) || 1;
    const rows = genres.map(function (genre, index) {
      const pct = Math.max(4, Math.round((genre.play_count || 0) / max * 100));
      return `
        <div class="settings-row">
          <span class="material-symbols-rounded settings-row-icon">graphic_eq</span>
          <div class="settings-row-body">
            <span class="settings-row-label">${_esc(genre.name)}</span>
            <span class="settings-row-sub">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(genre.play_count) }))}</span>
            <div class="ym-top-item-bar-bg yr-genre-bar">
              <div class="ym-top-item-bar" style="width:${pct}%"></div>
            </div>
          </div>
          <div class="settings-row-trailing">
            <span class="ym-top-rank">${index + 1}</span>
          </div>
        </div>
      `;
    }).join('');

    return `
      <section class="yr-section">
        <div class="section-heading">
          <span class="section-title">${_esc(_t('yearlyReport.topGenres'))}</span>
          <span class="section-count">${_esc(_t('yearlyReport.topGenresDesc'))}</span>
        </div>
        <div class="md-seglist yr-genre-list yr-list-grid" style="--yr-rows:${_rowCount(genres)}">${rows}</div>
      </section>
    `;
  }

  function _statCard(icon, label, value, unit) {
    return `
      <div class="ym-stat-card">
        <div class="ym-stat-head">
          <span class="material-symbols-rounded ym-stat-icon">${icon}</span>
          <span class="ym-stat-label">${_esc(label)}</span>
        </div>
        <div class="ym-stat-value">${_esc(value)}${unit ? `<span class="ym-stat-unit">${_esc(unit)}</span>` : ''}</div>
      </div>
    `;
  }

  function _statsHTML(d) {
    return `
      <section class="yr-section">
        <div class="section-heading">
          <span class="section-title">${_esc(_t('yearlyReport.stats'))}</span>
          <span class="section-count">${_esc(_t('yearlyReport.statsDesc'))}</span>
        </div>
        <div class="yr-stats">
          ${_statCard('schedule', _t('yearlyReport.listeningTime'), _fmtInt(_minutes(d.totalDurationMs)), _t('yearlyReport.minutesUnit'))}
          ${_statCard('person', _t('yearlyReport.artists'), _fmtInt(d.uniqueArtists))}
          ${_statCard('music_note', _t('yearlyReport.tracks'), _fmtInt(d.uniqueTracks))}
          ${_statCard('album', _t('yearlyReport.albums'), _fmtInt(d.uniqueAlbums))}
          ${_statCard('play_circle', _t('yearlyReport.plays'), _fmtInt(d.totalPlays))}
        </div>
      </section>
    `;
  }

  function _footerHTML(d) {
    const names = (Array.isArray(d.recapArtists) && d.recapArtists.length)
      ? d.recapArtists
      : (Array.isArray(d.topArtists) ? d.topArtists.map(function (artist) { return artist.name; }) : []);
    const summary = names.length
      ? _t('yearlyReport.artistSummary', {
          artists: names.join(_t('yearlyReport.artistSeparator')),
        })
      : _t('yearlyReport.footerDesc');
    return `
      <section class="yr-footer" role="button" tabindex="0" data-recap-playlist>
        <p class="yr-footer-title">${_esc(_t('yearlyReport.footerTitle'))}</p>
        <div class="yr-footer-year" aria-hidden="true"><span class="yr-footer-apos">'</span>${_esc(_yearShort(d.year))}</div>
        <p class="yr-footer-artists">${_esc(summary)}</p>
      </section>
    `;
  }

  /** 「音乐回忆」歌单：存在则复用，不存在就用年度 Top 曲目创建。 */
  function _ensureRecapPlaylist() {
    if (_recapPlaylistId) {
      return Promise.resolve({ id: _recapPlaylistId, name: _recapPlaylistName });
    }
    if (_recapPromise) return _recapPromise;
    if (!_recapTrackIds.length) return Promise.resolve(null);

    const name = _t('yearlyReport.footerTitle');
    _recapPromise = App.utils.call('ensure_recap_playlist', name, JSON.stringify(_recapTrackIds))
      .then(function (raw) {
        const playlist = JSON.parse(raw);
        if (!playlist || !playlist.id) return null;
        _recapPlaylistId = playlist.id;
        _recapPlaylistName = playlist.name || name;
        return playlist;
      })
      .catch(function (err) {
        console.error('[yearly_report] recap playlist failed:', err);
        _recapPromise = null;
        return null;
      });
    return _recapPromise;
  }

  function _openRecapPlaylist(autoPlay) {
    _ensureRecapPlaylist().then(function (playlist) {
      if (!playlist || !playlist.id) return;
      App.navigate('playlists', {
        playlist_id: playlist.id,
        playlist_name: playlist.name || _recapPlaylistName || _t('yearlyReport.footerTitle'),
      });
      // 年度歌单本身就是「喜爱的歌曲」：从故事末幕进入时直接开播。
      if (autoPlay && _topTracks.length && App.backend && App.backend.play_from_list) {
        try { App.backend.play_from_list(JSON.stringify(_topTracks), 0); } catch {  }
      }
    });
  }

  // ─── 年度回忆短片 ───────────────────────────────────────────────
  // 一个全屏 story：欢迎 → 年度总览 → 最爱艺人 → 每月艺人 →
  // 最爱歌曲 → 最爱专辑 → 里程碑 → 年度总结。数据全部来自本页统计。
  const REPLAY_INTERVAL = 7000;
  const REPLAY_LOCALES = { 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja-JP', en: 'en-US', ru: 'ru-RU' };
  let _replaySlides = null;
  let _replayIndex = 0;
  let _replayEl = null;
  let _replayTimer = null;
  let _replayKeyHandler = null;
  let _replayResizeHandler = null;
  let _replayScrollRaf = 0;
  let _replayReturnFocus = null;
  let _replayReturnScroll = 0;
  let _storyObserver = null;
  let _storyPrev = null;          // { state, queue }：进入故事前的真实播放快照
  let _storySkipRestore = false;  // 末幕直接进歌单时，不还原旧队列
  let _recapCountdownTimer = 0;
  // 配乐直接交给主播放器；分析档案只用来找每首歌的段落过渡点。
  const BGM_LEAD_MS = 1500;
  const REPLAY_SHAPES = {
    sunny: 'M0.99691 0.5C0.99691 0.51795 0.99072 0.53589 0.97834 0.55042C0.95303 0.58011 0.92773 0.6098 0.90242 0.6395C0.89181 0.65195 0.8854 0.66742 0.8841 0.68373C0.881 0.72262 0.8779 0.76151 0.87479 0.8004C0.87176 0.83845 0.84154 0.86866 0.80349 0.8717C0.7646 0.8748 0.72571 0.8779 0.68683 0.88101C0.67052 0.88231 0.65504 0.88872 0.64259 0.89933C0.6129 0.92463 0.58321 0.94994 0.55351 0.97524C0.52446 1 0.48173 1 0.45268 0.97524C0.42298 0.94994 0.39329 0.92463 0.3636 0.89933C0.35115 0.88872 0.33567 0.88231 0.31936 0.88101C0.28048 0.8779 0.24159 0.8748 0.2027 0.8717C0.16465 0.86866 0.13443 0.83845 0.1314 0.8004C0.12829 0.76151 0.12519 0.72262 0.12209 0.68373C0.12079 0.66742 0.11437 0.65195 0.10377 0.6395C0.07846 0.6098 0.05316 0.58011 0.02785 0.55042C0.00309 0.52137 0.00309 0.47863 0.02785 0.44958C0.05316 0.41989 0.07846 0.3902 0.10377 0.3605C0.11437 0.34805 0.12079 0.33258 0.12209 0.31627C0.12519 0.27738 0.12829 0.23849 0.1314 0.1996C0.13443 0.16155 0.16465 0.13134 0.2027 0.1283C0.24159 0.1252 0.28048 0.1221 0.31936 0.11899C0.33567 0.11769 0.35115 0.11128 0.3636 0.10067C0.39329 0.07537 0.42298 0.05006 0.45268 0.02476C0.48173 0 0.52446 0 0.55351 0.02476C0.58321 0.05006 0.6129 0.07537 0.64259 0.10067C0.65504 0.11128 0.67052 0.11769 0.68683 0.11899C0.72571 0.1221 0.7646 0.1252 0.80349 0.1283C0.84154 0.13134 0.87176 0.16155 0.87479 0.1996C0.8779 0.23849 0.881 0.27738 0.8841 0.31627C0.8854 0.33258 0.89181 0.34805 0.90242 0.3605C0.92773 0.3902 0.95303 0.41989 0.97834 0.44958C0.99072 0.46411 0.99691 0.48205 0.99691 0.5Z',
    cookie9: 'M0.5 0.01415C0.53649 0.01415 0.57298 0.02726 0.60187 0.05348C0.63127 0.08015 0.66995 0.09423 0.70961 0.09269C0.78759 0.08967 0.85512 0.14634 0.86569 0.22366C0.87107 0.26298 0.89165 0.29863 0.92302 0.32295C0.98469 0.37076 1 0.45758 0.9584 0.5236C0.93724 0.55718 0.93009 0.59772 0.93849 0.63651C0.955 0.71278 0.91092 0.78913 0.83661 0.81296C0.79882 0.82508 0.76729 0.85154 0.74879 0.88666C0.71241 0.9557 0.62957 0.98585 0.55733 0.95634C0.52058 0.94134 0.47942 0.94134 0.44267 0.95634C0.37043 0.98585 0.28759 0.9557 0.25121 0.88666C0.23271 0.85154 0.20118 0.82508 0.16339 0.81296C0.08908 0.78913 0.045 0.71278 0.06151 0.63651C0.06991 0.59772 0.06276 0.55718 0.0416 0.5236C0 0.45758 0.01531 0.37076 0.07698 0.32295C0.10835 0.29863 0.12893 0.26298 0.13431 0.22366C0.14488 0.14634 0.21241 0.08967 0.29039 0.09269C0.33005 0.09423 0.36873 0.08015 0.39813 0.05348C0.42702 0.02726 0.46351 0.01415 0.5 0.01415Z',
    cookie12: 'M0.5 0.00515C0.52561 0.00515 0.55123 0.01546 0.57001 0.03608C0.59493 0.06343 0.6335 0.07376 0.66875 0.06254C0.7219 0.04561 0.7781 0.07805 0.79001 0.13255C0.79792 0.16869 0.82615 0.19693 0.8623 0.20483C0.91679 0.21675 0.94923 0.27294 0.93231 0.32609C0.92108 0.36135 0.93142 0.39992 0.95877 0.42484C1 0.4624 1 0.52729 0.95877 0.56485C0.93142 0.58978 0.92108 0.62834 0.93231 0.6636C0.94923 0.71675 0.91679 0.77294 0.8623 0.78486C0.82615 0.79277 0.79792 0.821 0.79001 0.85715C0.7781 0.91164 0.7219 0.94408 0.66875 0.92716C0.6335 0.91593 0.59493 0.92626 0.57001 0.95361C0.53244 0.99485 0.46756 0.99485 0.42999 0.95361C0.40507 0.92626 0.3665 0.91593 0.33125 0.92716C0.2781 0.94408 0.2219 0.91164 0.20999 0.85715C0.20208 0.821 0.17385 0.79277 0.1377 0.78486C0.08321 0.77294 0.05077 0.71675 0.06769 0.6636C0.07892 0.62834 0.06858 0.58978 0.04123 0.56485C0 0.52729 0 0.4624 0.04123 0.42484C0.06858 0.39992 0.07892 0.36135 0.06769 0.32609C0.05077 0.27294 0.08321 0.21675 0.1377 0.20483C0.17385 0.19693 0.20208 0.16869 0.20999 0.13255C0.2219 0.07805 0.2781 0.04561 0.33125 0.06254C0.3665 0.07376 0.40507 0.06343 0.42999 0.03608C0.44877 0.01546 0.47439 0.00515 0.5 0.00515Z',
    clover4: 'M0.5 0.09813C0.50483 0.09442 0.50965 0.09071 0.51448 0.087C0.62763 0 0.78774 0.01042 0.88866 0.11134C0.98958 0.21226 1 0.37237 0.913 0.48552C0.90929 0.49035 0.90558 0.49517 0.90187 0.5C0.90558 0.50483 0.90929 0.50965 0.913 0.51448C1 0.62763 0.98958 0.78774 0.88866 0.88866C0.78774 0.98958 0.62763 1 0.51448 0.913C0.50965 0.90929 0.50483 0.90558 0.5 0.90187C0.49517 0.90558 0.49035 0.90929 0.48552 0.913C0.37237 1 0.21226 0.98958 0.11134 0.88866C0.01042 0.78774 0 0.62763 0.087 0.51448C0.09071 0.50965 0.09442 0.50483 0.09813 0.5C0.09442 0.49517 0.09071 0.49035 0.087 0.48552C0 0.37237 0.01042 0.21226 0.11134 0.11134C0.21226 0.01042 0.37237 0 0.48552 0.087C0.49035 0.09071 0.49517 0.09442 0.5 0.09813Z',
    flower: 'M0.36975 0.18639C0.37854 0.16002 0.38733 0.13365 0.39612 0.10728C0.40897 0.06874 0.43312 0.03496 0.46544 0.01034C0.47421 0.00365 0.48493 0.00003 0.49596 0.00002C0.49833 0.00002 0.50071 0.00001 0.50308 0.00001C0.51411 0 0.52484 0.0036 0.53363 0.01027C0.56599 0.03483 0.59021 0.06857 0.60313 0.10708C0.61197 0.13344 0.62081 0.15979 0.62965 0.18615C0.65451 0.17371 0.67938 0.16128 0.70424 0.14885C0.74058 0.13068 0.78154 0.12388 0.8218 0.12932C0.83273 0.13079 0.84288 0.13581 0.85068 0.1436C0.85236 0.14528 0.85405 0.14696 0.85573 0.14863C0.86353 0.15643 0.86857 0.16656 0.87007 0.17749C0.87559 0.21774 0.86886 0.25872 0.85076 0.29509C0.83837 0.31998 0.82599 0.34486 0.81361 0.36975C0.83998 0.37854 0.86635 0.38733 0.89272 0.39612C0.93126 0.40897 0.96504 0.43312 0.98966 0.46544C0.99635 0.47421 0.99997 0.48493 0.99998 0.49596C0.99998 0.49833 0.99999 0.50071 0.99999 0.50308C1 0.51411 0.9964 0.52484 0.98973 0.53363C0.96517 0.56599 0.93143 0.59021 0.89292 0.60313C0.86656 0.61197 0.84021 0.62081 0.81385 0.62965C0.82629 0.65451 0.83872 0.67938 0.85115 0.70424C0.86932 0.74058 0.87612 0.78154 0.87068 0.8218C0.86921 0.83273 0.86419 0.84288 0.8564 0.85068C0.85472 0.85236 0.85304 0.85405 0.85137 0.85573C0.84357 0.86353 0.83344 0.86857 0.82251 0.87007C0.78226 0.87559 0.74128 0.86886 0.70491 0.85076C0.68002 0.83837 0.65514 0.82599 0.63025 0.81361C0.62146 0.83998 0.61267 0.86635 0.60388 0.89272C0.59103 0.93126 0.56688 0.96504 0.53456 0.98966C0.52579 0.99635 0.51507 0.99997 0.50404 0.99998C0.50167 0.99998 0.49929 0.99999 0.49692 0.99999C0.48589 1 0.47516 0.9964 0.46637 0.98973C0.43401 0.96517 0.40979 0.93143 0.39687 0.89292C0.38803 0.86656 0.37919 0.84021 0.37035 0.81385C0.34549 0.82629 0.32062 0.83872 0.29576 0.85115C0.25942 0.86932 0.21846 0.87612 0.1782 0.87068C0.16727 0.86921 0.15712 0.86419 0.14932 0.8564C0.14764 0.85472 0.14595 0.85304 0.14427 0.85137C0.13647 0.84357 0.13143 0.83344 0.12993 0.82251C0.12441 0.78226 0.13114 0.74128 0.14924 0.70491C0.16163 0.68002 0.17401 0.65514 0.18639 0.63025C0.16002 0.62146 0.13365 0.61267 0.10728 0.60388C0.06874 0.59103 0.03496 0.56688 0.01034 0.53456C0.00365 0.52579 0.00003 0.51507 0.00002 0.50404C0.00002 0.50167 0.00001 0.49929 0.00001 0.49692C0 0.48589 0.0036 0.47516 0.01027 0.46637C0.03483 0.43401 0.06857 0.40979 0.10708 0.39687C0.13344 0.38803 0.15979 0.37919 0.18615 0.37035C0.17371 0.34549 0.16128 0.32062 0.14885 0.29576C0.13068 0.25942 0.12388 0.21846 0.12932 0.1782C0.13079 0.16727 0.13581 0.15712 0.1436 0.14932C0.14528 0.14764 0.14696 0.14595 0.14863 0.14427C0.15643 0.13647 0.16656 0.13143 0.17749 0.12993C0.21774 0.12441 0.25872 0.13114 0.29509 0.14924C0.31998 0.16163 0.34486 0.17401 0.36975 0.18639Z',
  };
  let _bgm = null;

  function _monthLabel(month) {
    const lang = App.i18n && App.i18n.getLang ? App.i18n.getLang() : 'zh-CN';
    const locale = REPLAY_LOCALES[lang] || 'en-US';
    try {
      return new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2026, month - 1, 1));
    } catch {
      return String(month);
    }
  }

  function _buildReplaySlides(d) {
    const artist = (d.topArtists && d.topArtists[0]) || null;
    const album = (d.topAlbums && d.topAlbums[0]) || null;
    const topTrack = _topTracks[0] || null;
    const secondTrack = _topTracks[1] || topTrack;
    const thirdTrack = _topTracks[2] || secondTrack;
    const artistBgm = artist
      ? _bgmTrack('artists', function (item) { return item.name === artist.name; })
      : null;
    const albumBgm = album
      ? _bgmTrack('albums', function (item) {
          return item.name === album.name && item.artist === album.artist;
        })
      : null;
    const monthlyBgms = ((d.bgmTracks && d.bgmTracks.months) || [])
      .map(function (item) { return item && item.track; })
      .filter(Boolean)
      .sort(function (a, b) { return (b.play_count || 0) - (a.play_count || 0); });
    const monthBgm = monthlyBgms[0] || secondTrack;
    const minutes = _minutes(d.totalDurationMs);

    /* 只有欢迎与结尾使用强调色，其余页面保持中性表面，让封面和数字成为主角 */
    const slides = [
      {
        type: 'welcome',
        tone: 'accent',
        year: _yearShort(d.year),
        albums: (d.topAlbums || []).slice(0, 4),
        bgm: topTrack,
      },
      {
        type: 'summary',
        tone: 'plain',
        minutes,
        perDay: Math.max(1, Math.round(minutes / 365)),
        artist,
        album,
        genres: (d.topGenres || []).slice(0, 3).map(function (g) { return g.name; }),
        bgm: secondTrack,
      },
    ];
    if (artist) {
      slides.push({ type: 'artist', tone: 'plain', artist, bgm: artistBgm || secondTrack });
    }
    slides.push({
      type: 'months',
      tone: 'plain',
      months: Array.isArray(d.monthlyArtists) ? d.monthlyArtists : [],
      bgm: monthBgm,
    });
    if (topTrack) {
      slides.push({ type: 'song', tone: 'plain', track: topTrack, bgm: topTrack });
    }
    if (album) {
      slides.push({ type: 'album', tone: 'plain', album, bgm: albumBgm || topTrack });
    }
    slides.push({
      type: 'milestones',
      tone: 'plain',
      minutes,
      tracks: d.uniqueTracks,
      artists: d.uniqueArtists,
      plays: d.totalPlays,
      bgm: thirdTrack,
    });
    slides.push({
      type: 'final',
      tone: 'accent',
      artists: (d.topArtists || []).slice(0, 3).map(function (a) { return a.name; }),
      album,
      songs: _topTracks.slice(0, 3).map(function (t) { return t.title; }),
      year: d.year,
      bgm: topTrack,
    });
    return slides;
  }

  /** 从后端给的每幕配乐表里取曲目；没有匹配时由调用方回退到年度 Top 曲。 */
  function _bgmTrack(kind, match) {
    const list = (_data && _data.bgmTracks && _data.bgmTracks[kind]) || [];
    for (const item of list) {
      if (item && item.track && match(item)) return item.track;
    }
    return null;
  }

  /** 短片内的信息行统一走全局 .md-seglist / .settings-row。 */
  function _replayListRow(label, value, valueClass) {
    return `
      <div class="settings-row" role="listitem">
        <div class="settings-row-body"><span class="settings-row-label">${_esc(label)}</span></div>
        <div class="settings-row-trailing">
          <span class="yr-rp-list-value${valueClass ? ' ' + valueClass : ''}">${_esc(value)}</span>
        </div>
      </div>
    `;
  }

  /** Material Shapes 的裁剪路径；坐标是 0..1，随容器缩放。 */
  function _replayShapeDefs() {
    const clipNames = ['sunny', 'cookie9', 'cookie12', 'clover4', 'flower'];
    return `
      <svg class="yr-shape-defs" aria-hidden="true" focusable="false">
        <defs>
          ${clipNames.map(function (name) {
            return `<clipPath id="yr-shape-${name}" clipPathUnits="objectBoundingBox"><path d="${REPLAY_SHAPES[name]}"/></clipPath>`;
          }).join('')}
        </defs>
      </svg>
    `;
  }

  function _storyActHTML(slide, index) {
    let body = '';
    const collageShapes = ['cookie12', 'clover4', 'sunny', 'flower'];

    if (slide.type === 'welcome') {
      body = `
        <div class="yr-rp-collage">
          ${slide.albums.map(function (album, i) {
            const shape = collageShapes[i % collageShapes.length];
            return `<span class="yr-rp-collage-tile yr-shape-${shape}">${
              album.cover_track_id
                ? `<img src="${_esc(window.coverUrl(album.cover_track_id, 512))}" alt="" onerror="this.remove()">`
                : ''
            }</span>`;
          }).join('')}
        </div>
        <div class="yr-rp-body yr-rp-welcome">
          <p class="yr-rp-kicker">${_esc(_t('replay.welcome'))}</p>
          <h2 class="yr-rp-title">${_esc(_t('yearlyReport.footerTitle'))}<span class="yr-rp-year">'${_esc(slide.year)}</span></h2>
          <button type="button" class="yr-rp-pill" data-story-next>${_esc(_t('replay.start'))}</button>
        </div>
      `;
    } else if (slide.type === 'summary') {
      body = `
        <div class="yr-rp-body yr-rp-summary">
          <p class="yr-rp-kicker">${_esc(_t('replay.yourYear', { year: _data.year }))}</p>
          <div class="yr-rp-bignum">${_esc(_fmtInt(slide.minutes))}<span>${_esc(_t('replay.minutes'))}</span></div>
          <p class="yr-rp-note">${_esc(_t('replay.perDay', { minutes: _fmtInt(slide.perDay) }))}</p>
          <div class="md-seglist yr-rp-list" role="list">
            ${slide.artist ? _replayListRow(_t('replay.topArtist'), slide.artist.name) : ''}
            ${slide.album ? _replayListRow(_t('replay.topAlbum'), slide.album.name) : ''}
            ${slide.genres.length ? _replayListRow(_t('replay.topGenres'), slide.genres.join(_t('yearlyReport.artistSeparator'))) : ''}
          </div>
        </div>
      `;
    } else if (slide.type === 'artist') {
      body = slide.artist ? `
        <div class="yr-rp-body yr-rp-artist">
          <p class="yr-rp-kicker">${_esc(_t('replay.topArtist'))}</p>
          <h2 class="yr-rp-name">${_esc(slide.artist.name)}</h2>
          <p class="yr-rp-note">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(slide.artist.play_count) }))} · ${_esc(_fmtInt(_minutes(slide.artist.duration_ms)))} ${_esc(_t('replay.minutes'))}</p>
          <div class="yr-rp-portrait yr-shape-flower">
            <span class="yr-rp-initial">${_esc(App.utils.initial(slide.artist.name))}</span>
            <img src="${_esc(window.artistImageUrl(slide.artist.name))}" alt="" onerror="this.remove()">
          </div>
        </div>
      ` : '';
    } else if (slide.type === 'months') {
      body = `
        <div class="yr-rp-body yr-rp-months-body">
          <p class="yr-rp-kicker">${_esc(_t('replay.monthly'))}</p>
          ${slide.months.length ? `
            <div class="md-seglist yr-rp-list is-dense" role="list">
              ${slide.months.map(function (m) {
                return _replayListRow(_monthLabel(m.month), m.name);
              }).join('')}
            </div>
          ` : `<p class="yr-rp-note">${_esc(_t('replay.noMonthly'))}</p>`}
        </div>
      `;
    } else if (slide.type === 'song') {
      body = slide.track ? `
        <div class="yr-rp-body yr-rp-art-slide">
          <p class="yr-rp-kicker">${_esc(_t('replay.topSong'))}</p>
          <div class="yr-rp-cover yr-shape-sunny">
            <img src="${_esc(window.coverUrl(slide.track.id, 512))}" alt="" onerror="this.remove()">
          </div>
          <h2 class="yr-rp-name">${_esc(slide.track.title)}</h2>
          <p class="yr-rp-sub">${_esc(slide.track.artist)}</p>
          <p class="yr-rp-note">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(slide.track.play_count) }))}</p>
        </div>
      ` : '';
    } else if (slide.type === 'album') {
      body = slide.album ? `
        <div class="yr-rp-body yr-rp-art-slide">
          <p class="yr-rp-kicker">${_esc(_t('replay.topAlbum'))}</p>
          <div class="yr-rp-cover yr-shape-cookie9">
            ${slide.album.cover_track_id
              ? `<img src="${_esc(window.coverUrl(slide.album.cover_track_id, 512))}" alt="" onerror="this.remove()">`
              : ''}
          </div>
          <h2 class="yr-rp-name">${_esc(slide.album.name)}</h2>
          <p class="yr-rp-sub">${_esc(slide.album.artist)}</p>
          <p class="yr-rp-note">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(slide.album.play_count) }))}</p>
        </div>
      ` : '';
    } else if (slide.type === 'milestones') {
      body = `
        <div class="yr-rp-body yr-rp-milestone-body">
          <p class="yr-rp-kicker">${_esc(_t('replay.milestones'))}</p>
          <div class="md-seglist yr-rp-list is-stats" role="list">
            ${_replayListRow(_t('replay.minutes'), _fmtInt(slide.minutes), 'is-lead')}
            ${_replayListRow(_t('replay.songs'), _fmtInt(slide.tracks))}
            ${_replayListRow(_t('replay.artists'), _fmtInt(slide.artists))}
          </div>
          <p class="yr-rp-note">${_esc(_t('yearlyReport.playCount', { count: _fmtInt(slide.plays) }))}</p>
        </div>
      `;
    } else if (slide.type === 'final') {
      const sep = _t('yearlyReport.artistSeparator');
      body = `
        <div class="yr-rp-body">
          <div class="yr-rp-final-main">
            <p class="yr-rp-kicker">${_esc(_t('replay.yourYear', { year: slide.year }))}</p>
            <div class="md-seglist yr-rp-list" role="list">
              ${slide.artists && slide.artists.length ? _replayListRow(_t('replay.topArtist'), slide.artists.join(sep)) : ''}
              ${slide.album ? _replayListRow(_t('replay.topAlbum'), slide.album.name) : ''}
              ${slide.songs && slide.songs.length ? _replayListRow(_t('replay.topSong'), slide.songs.join(sep)) : ''}
            </div>
          </div>
          <div class="yr-rp-actions">
            <button type="button" class="yr-rp-btn" data-replay-open-playlist>${_esc(_t('replay.openPlaylist'))}</button>
            <button type="button" class="yr-rp-btn is-ghost" data-replay-close>${_esc(_t('replay.done'))}</button>
          </div>
        </div>
      `;
    }

    return `
      <section class="yr-story-act${index === 0 ? ' is-active' : ''}"
               data-tone="${slide.tone === 'accent' ? 'accent' : 'plain'}"
               data-act="${index}"
               aria-hidden="${index === 0 ? 'false' : 'true'}">
        <div class="yr-story-act-inner">${body}</div>
      </section>
    `;
  }

  function _scheduleReplay() {
    clearTimeout(_replayTimer);
    _replayTimer = null;
    if (!_replaySlides || _replayIndex >= _replaySlides.length - 1) return;
    _replayTimer = setTimeout(function () {
      _goToStoryAct(_replayIndex + 1);
    }, REPLAY_INTERVAL);
  }

  // ─── 短片配乐 ─────────────────────────────────────────────────
  // 每一幕的配乐都交给主播放器从「过渡点」起播：底栏、正在播放面板、
  // 进度、媒体会话和音量拿到的都是真实播放状态，而不再是旁路镜像。

  function _bgmInit() {
    if (_bgm) return;
    _bgm = {
      trackId: '',
      profiles: Object.create(null),
      transitionPoints: Object.create(null),
      pending: Object.create(null),
    };
  }

  /**
   * 解析可播地址（远端曲目由主进程转成本地代理），并取分析档案。
   * 档案只用于选段落起点，失败时回退到曲目 28% 处。
   */
  function _bgmPrepare(track) {
    const id = track && track.id;
    if (!id) return Promise.resolve(null);
    if (_bgm.pending[id]) return _bgm.pending[id];
    const resolving = App.utils.call('resolve_playable_path', track).then(function (path) {
      const playable = path || track.path || '';
      if (!playable) return null;
      const resolved = Object.assign({}, track, { path: playable, filePath: playable });
      const ensure = App.profileClient && App.profileClient.ensure
        ? App.profileClient.ensure(resolved, { retain: false })
        : Promise.resolve(null);
      return ensure.then(function (profile) {
        if (profile && _bgm && _bgm.pending[id] === resolving) {
          _bgm.profiles[id] = profile;
          _bgmComputePlans(_replaySlides);
        }
        return profile || null;
      });
    }).catch(function () {
      return null;
    });
    _bgm.pending[id] = resolving;
    resolving.then(function () { _bgm.pending[id] = null; }, function () { _bgm.pending[id] = null; });
    return resolving;
  }

  /**
   * 相邻两幕的曲目都用自动混音的过渡规划，拿到 A 的 transitionStartMs。
   * 这正是播放器进度条上标记的「过渡点」，比按段落猜更贴近用户预期。
   */
  function _bgmComputePlans(slides) {
    const planner = window.AutoMixPlanner;
    if (!planner || !planner.plan || !slides) return;
    for (let i = 0; i < slides.length - 1; i++) {
      const a = slides[i].bgm;
      const b = slides[i + 1].bgm;
      if (!a || !b || !a.id || !b.id || a.id === b.id) continue;
      const profileA = _bgm.profiles[a.id];
      const profileB = _bgm.profiles[b.id];
      if (!profileA || !profileB) continue;
      try {
        const plan = planner.plan(profileA, profileB, {
          fallbackDurationMs: 5000,
          radical: false,
          nextStreaming: false,
          albumSequence: false,
          albumGapless: false,
          tempoMatch: true,
          autoTransition: true,
        });
        if (plan && isFinite(plan.transitionStartMs) && plan.transitionStartMs >= 0) {
          _bgm.transitionPoints[a.id] = plan.transitionStartMs;
        }
      } catch {  }
    }
  }

  /** 取第一个 chorus/drop 段落作为过渡点；没有结构信息就取 28% 处。 */
  function _bgmOffset(track, profile) {
    const duration = Number(track && track.duration_ms) || 0;
    let start = duration > 0 ? Math.round(duration * 0.28) : 0;
    let aligned = false;
    const transition = _bgm && _bgm.transitionPoints[track && track.id];
    if (isFinite(transition) && transition > 0) {
      // 让过渡点落在本幕结束前 0.8s：画面切到下一幕时，音乐刚好完成过渡。
      start = Math.max(0, transition - (REPLAY_INTERVAL - 800));
      aligned = true;
    } else {
      const segments = (profile && profile.segments) || [];
      let hook = null;
      let fallback = null;
      for (const seg of segments) {
        if (!seg || !isFinite(seg.startMs)) continue;
        if (seg.startMs < duration * 0.12 || seg.startMs > duration * 0.85) continue;
        if (seg.type === 'chorus' || seg.type === 'drop') {
          if (!hook || seg.startMs < hook.startMs) hook = seg;
        } else if (!fallback) {
          fallback = seg;
        }
      }
      const picked = hook || fallback;
      if (picked) start = Math.max(0, picked.startMs - BGM_LEAD_MS);
    }
    if (duration > 0 && !aligned) {
      start = Math.min(start, Math.max(0, duration - 8000));
    }
    return Math.round(start);
  }

  /** 当前幕配乐：主播放器从过渡点起播，整条播放状态都是真的。 */
  function _bgmPlay(slide) {
    if (!_bgm) return;
    const track = slide && slide.bgm;
    if (!track || !track.id) return;
    if (track.id === _bgm.trackId) return;
    _bgm.trackId = track.id;
    const offset = _bgmOffset(track, _bgm.profiles[track.id]);
    if (App.backend && App.backend.play_tracks_at) {
      App.backend.play_tracks_at(JSON.stringify([track]), 0, offset, false);
    }
  }

  /** 取滚动容器里离顶部最近的一幕，作为当前幕。 */
  function _storyActiveIndex() {
    if (!_replayEl) return 0;
    const scroll = _replayEl.querySelector('[data-story-scroll]');
    if (!scroll) return 0;
    const top = scroll.getBoundingClientRect().top;
    let best = 0;
    let bestDist = Infinity;
    scroll.querySelectorAll('.yr-story-act').forEach(function (act, i) {
      const dist = Math.abs(act.getBoundingClientRect().top - top);
      if (dist < bestDist) {
        best = i;
        bestDist = dist;
      }
    });
    return best;
  }

  /** 同步当前幕的视觉状态、计数、右侧竖向导航与配乐。 */
  function _storySyncActive(index) {
    if (!_replayEl || !_replaySlides) return;
    if (index !== _replaySlides.length - 1) _clearRecapCountdown();
    _replayEl.querySelectorAll('.yr-story-act').forEach(function (act, i) {
      act.classList.toggle('is-active', i === index);
      act.setAttribute('aria-hidden', i === index ? 'false' : 'true');
    });
    _replayEl.querySelectorAll('[data-story-dot]').forEach(function (dot, i) {
      dot.classList.toggle('is-active', i === index);
      dot.setAttribute('aria-current', i === index ? 'step' : 'false');
    });
    _bgmPlay(_replaySlides[index]);
  }

  /** 跳到某一幕；轮播用平滑滚动，点右侧导航用即时滚动避免穿越中间幕。 */
  function _goToStoryAct(index, opts) {
    if (!_replayEl || !_replaySlides) return;
    const next = Math.max(0, Math.min(_replaySlides.length - 1, index));
    if (next !== _replayIndex) {
      _replayIndex = next;
      _storySyncActive(next);
    }
    if (!opts || opts.scroll !== false) {
      const scroll = _replayEl.querySelector('[data-story-scroll]');
      const act = _replayEl.querySelector('.yr-story-act[data-act="' + next + '"]');
      if (scroll && act) {
        const top = act.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
        if (opts && opts.instant) {
          // 直接赋值，绕开 CSS 的 smooth，章节导航可以立即到位。
          scroll.scrollTop = top;
        } else {
          scroll.scrollTo({ top, behavior: 'smooth' });
        }
      }
    }
    _scheduleReplay();
  }

  function _onStoryScroll() {
    if (_replayScrollRaf) return;
    _replayScrollRaf = requestAnimationFrame(function () {
      _replayScrollRaf = 0;
      if (!_replayEl) return;
      const next = _storyActiveIndex();
      if (next !== _replayIndex) {
        _replayIndex = next;
        _storySyncActive(next);
      }
      _scheduleReplay();
    });
  }

  function _closeReplay() {
    if (!_replayEl) return;
    clearTimeout(_replayTimer);
    _replayTimer = null;
    _clearRecapCountdown();
    if (_replayScrollRaf) {
      cancelAnimationFrame(_replayScrollRaf);
      _replayScrollRaf = 0;
    }
    if (_bgm) _bgm.trackId = '';
    if (_storyObserver) {
      _storyObserver.disconnect();
      _storyObserver = null;
    }
    if (_replayKeyHandler) {
      document.removeEventListener('keydown', _replayKeyHandler);
      _replayKeyHandler = null;
    }
    if (_replayResizeHandler) {
      window.removeEventListener('resize', _replayResizeHandler);
      _replayResizeHandler = null;
    }
    const page = _replayEl.closest('.yr-page');
    // 若是导航离开（页面容器被整体替换），就别再回写已经不在文档里的滚动位置。
    const inDom = !!(page && document.body.contains(page));
    if (page) page.classList.remove('is-story');
    _replayEl.remove();
    _replayEl = null;
    document.body.classList.remove('yr-story-open');
    _restorePlayerAfterStory();
    const pane = document.getElementById('content-pane');
    if (inDom && pane) pane.scrollTop = _replayReturnScroll;
    if (_replayReturnFocus && typeof _replayReturnFocus.focus === 'function') {
      try { _replayReturnFocus.focus(); } catch {  }
    }
    _replayReturnFocus = null;
  }

  /** 关闭故事后还原进入前的真实播放现场（队列、歌曲、进度、暂停态）。 */
  function _restorePlayerAfterStory() {
    const prev = _storyPrev;
    _storyPrev = null;
    if (_storySkipRestore) {
      _storySkipRestore = false;
      return;
    }
    const state = prev && prev.state;
    if (!state || !state.current_track) {
      if (App.backend && App.backend.pause) App.backend.pause();
      return;
    }
    const queue = (prev.queue && Array.isArray(prev.queue.queue) && prev.queue.queue.length)
      ? prev.queue.queue
      : [state.current_track];
    let index = (prev.queue && Number(prev.queue.current_index) >= 0)
      ? Number(prev.queue.current_index) : 0;
    if (index >= queue.length) index = 0;
    const wasPlaying = state.state === 'playing' || state.state === 'loading';
    if (App.backend && App.backend.play_tracks_at) {
      App.backend.play_tracks_at(
        JSON.stringify(queue),
        index,
        Math.max(0, Number(state.position) || 0),
        !wasPlaying
      );
    }
  }

  /** 最后一幕：按下「打开歌单」后倒计时 3 秒，再自动进入歌单并开播。 */
  function _startRecapCountdown(btn) {
    if (_recapCountdownTimer || !btn) return;
    let remaining = 3;
    const tick = function () {
      _recapCountdownTimer = 0;
      if (!_replayEl) return;
      if (remaining <= 0) {
        // 接下来要直接开播年度歌单，不再还原进入故事前的旧队列。
        _storySkipRestore = true;
        _closeReplay();
        _openRecapPlaylist(true);
        return;
      }
      btn.textContent = _t('replay.openingIn', { seconds: remaining });
      remaining--;
      _recapCountdownTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  function _clearRecapCountdown() {
    if (_recapCountdownTimer) {
      clearTimeout(_recapCountdownTimer);
      _recapCountdownTimer = 0;
    }
    const btn = _replayEl && _replayEl.querySelector('[data-replay-open-playlist]');
    if (btn) btn.textContent = _t('replay.openPlaylist');
  }

  function _bindStory(el) {
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-replay-close]')) {
        _closeReplay();
        return;
      }
      const dot = e.target.closest('[data-story-dot]');
      if (dot) {
        _goToStoryAct(Number(dot.dataset.storyDot), { instant: true });
        return;
      }
      if (e.target.closest('[data-story-next]')) {
        _goToStoryAct(_replayIndex + 1);
        return;
      }
      const openPlaylist = e.target.closest('[data-replay-open-playlist]');
      if (openPlaylist) {
        _startRecapCountdown(openPlaylist);
      }
    });

    const scroll = el.querySelector('[data-story-scroll]');
    if (scroll) scroll.addEventListener('scroll', _onStoryScroll, { passive: true });

    _replayKeyHandler = function (e) {
      if (e.key === 'Escape') { _closeReplay(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        _goToStoryAct(_replayIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        _goToStoryAct(_replayIndex - 1);
      }
    };
    document.addEventListener('keydown', _replayKeyHandler);

    _replayResizeHandler = function () {
      const scroll = el.querySelector('[data-story-scroll]');
      const act = el.querySelector('.yr-story-act[data-act="' + _replayIndex + '"]');
      if (scroll && act) scroll.scrollTop = act.offsetTop;
    };
    window.addEventListener('resize', _replayResizeHandler);
  }

  function _openReplay() {
    if (!_data || !_data.totalPlays || _replayEl) return;
    const body = document.getElementById('yr-report-body');
    const page = body && body.closest('.yr-page');
    if (!body || !page) return;

    _replaySlides = _buildReplaySlides(_data);
    _replayIndex = 0;
    _replayReturnFocus = document.activeElement;
    const pane = document.getElementById('content-pane');
    _replayReturnScroll = pane ? pane.scrollTop : 0;
    if (pane) pane.scrollTop = 0;
    // 记下进入前的真实播放现场；配乐会接管主播放器，关闭或离开时再还原。
    _storyPrev = {};
    _storySkipRestore = false;
    App.utils.call('get_player_state').then(function (raw) {
      let state = null;
      try { state = JSON.parse(raw); } catch {  }
      if (state && _storyPrev) _storyPrev.state = state;
    }).catch(function () {  });
    App.utils.call('get_queue').then(function (raw) {
      let queue = null;
      try { queue = JSON.parse(raw); } catch {  }
      if (queue && _storyPrev) _storyPrev.queue = queue;
    }).catch(function () {  });
    _bgmInit();
    // 提前把每一幕的档案排进分析队列，后续幕次才能用到真正的段落过渡点。
    _replaySlides.forEach(function (slide) {
      if (slide.bgm) _bgmPrepare(slide.bgm);
    });

    const total = _replaySlides.length;
    const el = document.createElement('div');
    el.className = 'yr-story';
    el.innerHTML = `
      ${_replayShapeDefs()}
      <div class="yr-story-scroll" data-story-scroll>
        ${_replaySlides.map(_storyActHTML).join('')}
      </div>
      <nav class="yr-story-rail" aria-label="${_esc(_t('yearlyReport.footerTitle'))}">
        ${_replaySlides.map(function (_, i) {
          return `<button type="button" data-story-dot="${i}" aria-current="${i === 0 ? 'step' : 'false'}" aria-label="${i + 1} / ${total}"></button>`;
        }).join('')}
      </nav>
    `;
    body.appendChild(el);
    page.classList.add('is-story');
    document.body.classList.add('yr-story-open');
    _replayEl = el;

    _bindStory(el);
    _goToStoryAct(0, { instant: true });
    _storySyncActive(0);

    // 从标题栏返回或任何导航离开都会整体替换页容器：这时自动收尾，
    // 否则 body 上的 yr-story-open（overflow:hidden）会一直挂着。
    const host = document.getElementById('page-container');
    if (host && typeof MutationObserver !== 'undefined') {
      _storyObserver = new MutationObserver(function () {
        if (_replayEl && !document.body.contains(_replayEl)) _closeReplay();
      });
      _storyObserver.observe(host, { childList: true });
    }
  }

  function _bind(host) {
    host.querySelectorAll('[data-replay-start]').forEach(function (el) {
      el.addEventListener('click', function () { _openReplay(); });
    });

    host.querySelectorAll('.yr-artist-list .artist-row[data-artist]').forEach(function (el) {
      const open = function () {
        App.navigate('artists', { artist: el.dataset.artist });
      };
      el.addEventListener('click', open);
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });

    host.querySelectorAll('.yr-album-grid [data-album]').forEach(function (el) {
      const open = function () {
        App.navigate('albums', {
          album: el.dataset.album,
          album_artist: el.dataset.albumArtist || '',
        });
      };
      el.addEventListener('click', open);
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });

    host.querySelectorAll('[data-recap-playlist]').forEach(function (el) {
      el.addEventListener('click', function () { _openRecapPlaylist(false); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          _openRecapPlaylist(false);
        }
      });
    });
  }
})();
