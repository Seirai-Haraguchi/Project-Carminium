(function () {
  'use strict';

  window.App = window.App || {};
  const page = {};
  window.App.pages.folders = page;

  let allFolders = [];
  let filterStr = '';
  let searchText = '';

page.render = function (container) {
container.innerHTML = `
      <div class="page-top">
        <div class="page-header">
          <div class="page-header-left">
            <h1 class="page-title" data-i18n="folders.title">媒体库</h1>
            <p class="page-subtitle" id="library-count" data-i18n="folders.hint">添加本地音乐文件夹，将其中的曲目纳入媒体库。</p>
          </div>
          <div class="page-actions">
            <button class="btn-filled" id="btn-add-library">
              <span class="material-symbols-rounded">add</span><span data-i18n="folders.addLibrary">添加媒体库</span>
            </button>
          </div>
        </div>
        <div class="search-bar">
          <span class="material-symbols-rounded">search</span>
          <input type="text" id="folder-search" data-i18n-placeholder="folders.searchPlaceholder" placeholder="搜索文件夹或流媒体库…" data-i18n-aria-label="common.search" aria-label="搜索">
        </div>
      </div>
      <div class="folder-list" id="folder-list"></div>
    `;

    const searchInput = document.getElementById('folder-search');
    searchInput.value = searchText;
    var _searchDebounceTimer = null;
    searchInput.addEventListener('input', function (e) {
      searchText = e.target.value;
      filterStr = searchText.trim().toLowerCase();
      if (_searchDebounceTimer) clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(function () {
        _searchDebounceTimer = null;
        _renderList();
      }, 180);
    });

    document.getElementById('btn-add-library').addEventListener('click', function () {
      _promptAddLibrary();
    });

    _loadFolders();
    _renderList();
  };

  page.promptAddSubsonic = function () {
    _promptAddLibrary('streaming');
  };

  page.promptAddLibrary = function (tab) {
    _promptAddLibrary(tab);
  };

  /**
   * 选本地文件夹：先关对话框，再弹系统目录选择，选中后直接进入扫描。
   * expectKind：选了不符合预期的目录时提示（osu! 入口选了普通音乐目录等）。
   */
  function _pickLocalFolder(opts) {
    opts = opts || {};
    App.utils.call('open_folder_dialog').then(function (path) {
      if (!path) return;
      if (opts.onPicked) opts.onPicked();
      document.getElementById('folder-list').innerHTML = `
        <div class="empty-state">
          <span class="material-symbols-rounded empty-icon" style="animation: pulse 2s infinite;">sync</span>
          <h2 class="empty-title" data-i18n="folders.scanning">扫描中</h2>
          <p class="empty-sub">${App.i18n.t('folders.scanningPath')} ${App.utils.esc(path)}</p>
        </div>
      `;
      App.utils.call('add_folder', path).then(function (res) {
        if (!opts.expectKind) return;
        var info = null;
        try { info = JSON.parse(res); } catch (e) {  }
        if (info && info.kind !== opts.expectKind) {
          App.utils.toast(App.i18n.t('folders.osuNotFound'));
        }
      }).catch(function (err) {
        _loadFolders();
      });
    });
  }

  function _loadFolders() {
    allFolders = (App.state && App.state.allFolders) ? App.state.allFolders : [];
    _renderList();
  }

  function _renderList() {
    const listEl = document.getElementById('folder-list');
    if (!listEl) return;

    const servers = (App.state && App.state.allRemoteServers && App.state.allRemoteServers.length > 0)
      ? App.state.allRemoteServers
      : ((App.state && App.state.allSubsonicServers) ? App.state.allSubsonicServers : []);

    let entries = [];
    allFolders.forEach(f => entries.push({ kind: 'folder', data: f }));
    servers.forEach(s => entries.push({ kind: 'server', data: s }));

    if (filterStr) {
      entries = entries.filter(e => {
        if (e.kind === 'folder') {
          return e.data.path && e.data.path.toLowerCase().includes(filterStr);
        }
        const s = e.data;
        return (s.name && s.name.toLowerCase().includes(filterStr)) ||
               (s.server_url && s.server_url.toLowerCase().includes(filterStr));
      });
    }

    const countEl = document.getElementById('library-count');
    const total = allFolders.length + servers.length;
    if (countEl) {
      countEl.textContent = filterStr
        ? App.i18n.t('folders.filteredShort', { shown: entries.length, total: total })
        : (total === 0 ? App.i18n.t('folders.hint') : App.i18n.t('folders.sourceCount', { count: total }));
    }

    if (entries.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <span class="material-symbols-rounded empty-icon">folder_open</span>
          <h2 class="empty-title">${filterStr ? App.i18n.t('common.noResults') : App.i18n.t('folders.empty')}</h2>
        </div>
      `;
      return;
    }

    listEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    entries.forEach(e => {
      const row = e.kind === 'folder' ? _buildFolderRow(e.data) : _buildServerRow(e.data);
      if (row) frag.appendChild(row);
    });
    listEl.appendChild(frag);
    if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(listEl);
  }

  function _buildFolderRow(folder) {
    const row = document.createElement('div');
    const isOsu = folder.kind === 'osu';
    row.className = 'folder-row' + (isOsu ? ' folder-row--osu' : '');

    const scanDate = App.utils.formatDate(folder.last_scan);
    const osuChip = isOsu
      ? `<span class="folder-chip folder-chip--osu">${App.i18n.t('folders.osuLibrary')}</span>`
      : '';
    row.innerHTML = `
      <span class="folder-icon-badge${isOsu ? ' folder-icon-badge--osu' : ''}">${isOsu
        ? (App.osuMarkSvg || '')
        : '<span class="material-symbols-rounded folder-icon">folder</span>'}</span>
      <div class="folder-info">
        <p class="folder-path" title="${App.utils.esc(folder.path)}">${App.utils.esc(folder.path)}</p>
        <div class="folder-meta">
          ${osuChip}
          <span class="folder-chip"><span class="material-symbols-rounded">music_note</span>${App.i18n.t('music.trackCount', { count: folder.track_count })}</span>
          <span class="folder-chip"><span class="material-symbols-rounded">schedule</span>${App.i18n.t('folders.lastScan', { date: scanDate })}</span>
        </div>
      </div>
      <div class="folder-actions">
        <button class="icon-btn btn-rescan" data-i18n-aria-label="folders.rescan" data-i18n-title="folders.rescan">
          <span class="material-symbols-rounded">sync</span>
        </button>
        <button class="icon-btn btn-remove" data-i18n-aria-label="folders.remove" data-i18n-title="folders.removeFolder" style="color:var(--md-error)">
          <span class="material-symbols-rounded">delete</span>
        </button>
      </div>
    `;

    row.querySelector('.btn-rescan').addEventListener('click', function () {
      const btn = this;
      const icon = btn.querySelector('.material-symbols-rounded');
      icon.style.animation = 'pulse 1s infinite';
      btn.disabled = true;
      App.utils.call('rescan_folder', folder.path).catch(function () {
        icon.style.animation = '';
        btn.disabled = false;
      });
    });
    row.querySelector('.btn-remove').addEventListener('click', function () {
      if (confirm(App.i18n.t('folders.removeConfirm', { path: folder.path }))) {
        App.utils.call('remove_folder', folder.path).then(() => _loadFolders());
      }
    });
    return row;
  }

  function _buildServerRow(srv) {
    const row = document.createElement('div');
    const serverType = srv.type || 'subsonic';
    row.className = 'folder-row subsonic-server-row remote-server-row--' + serverType;
    row.setAttribute('data-server-id', srv.id);
    row.setAttribute('data-server-type', serverType);

    const lastSync = srv.last_sync ? App.utils.formatDate(srv.last_sync) : App.i18n.t('folders.notSynced');

    let iconSymbol = 'cloud';
    let typeLabel = 'Subsonic';
    let typeIcon = 'api';
    /* ⚠️ 图标名必须落在 material-symbols-rounded 的子集里（scripts/subset_fonts.py
       的图标清单 + 源码可提取项）。dns / nas_storage 不在子集里，会整块渲染成
       英文字面量并溢出徽章 —— 用 link / computer 代替。 */
    if (serverType === 'webdav') {
      iconSymbol = 'link';
      typeLabel = App.i18n.t('folders.webdavServer');
      typeIcon = 'link';
    } else if (serverType === 'smb') {
      iconSymbol = 'computer';
      typeLabel = App.i18n.t('folders.smbServer');
      typeIcon = 'computer';
    } else {
      typeLabel = srv.protocol_mode === 'opensubsonic' ? 'OpenSubsonic' : 'Subsonic';
      typeIcon = 'api';
    }

    const pending = _pendingSync[srv.id];
    const isSyncing = !!pending;
    const metaHtml = isSyncing
      ? _formatSyncingMeta(pending.lastStats)
      : `<span class="folder-chip folder-chip--url" title="${App.utils.esc(srv.server_url || '')}"><span class="material-symbols-rounded">language</span>${App.utils.esc(srv.server_url || '')}</span>`
        + `<span class="folder-chip"><span class="material-symbols-rounded">music_note</span>${App.i18n.t('music.trackCount', { count: srv.track_count || 0 })}</span>`
        + `<span class="folder-chip"><span class="material-symbols-rounded">${typeIcon}</span>${typeLabel}</span>`
        + `<span class="folder-chip"><span class="material-symbols-rounded">sync</span>${App.i18n.t('folders.lastSync', { date: lastSync })}</span>`;

    row.innerHTML = `
      <span class="folder-icon-badge folder-icon-badge--cloud"><span class="material-symbols-rounded folder-icon">${iconSymbol}</span></span>
      <div class="folder-info">
        <p class="folder-path" title="${App.utils.esc(srv.name + ' — ' + (srv.server_url || ''))}">${App.utils.esc(srv.name)}</p>
        <div class="folder-meta">${metaHtml}</div>
      </div>
      <div class="folder-actions">
        <button class="icon-btn btn-subsonic-sync" data-server-id="${srv.id}" data-i18n-aria-label="folders.sync" data-i18n-title="folders.sync"${isSyncing ? ' disabled' : ''}>
          <span class="material-symbols-rounded"${isSyncing ? ' style="animation:pulse 1s infinite"' : ''}>sync</span>
        </button>
        <button class="icon-btn btn-subsonic-edit" data-server-id="${srv.id}" data-i18n-aria-label="folders.edit" data-i18n-title="folders.editServer">
          <span class="material-symbols-rounded">edit</span>
        </button>
        <button class="icon-btn btn-subsonic-remove" data-server-id="${srv.id}" data-i18n-aria-label="folders.remove" data-i18n-title="folders.remove" style="color:var(--md-error)">
          <span class="material-symbols-rounded">delete</span>
        </button>
      </div>
    `;

    if (isSyncing) {
      pending.icon = row.querySelector('.btn-subsonic-sync .material-symbols-rounded');
      pending.metaEl = row.querySelector('.folder-meta');
    }

    row.querySelector('.btn-subsonic-sync').addEventListener('click', function () {
      if (this.disabled) return;
      _startSyncWithOverlay(srv.id, srv.name, serverType);
    });
    row.querySelector('.btn-subsonic-edit').addEventListener('click', function () {
      if (serverType === 'webdav') {
        _promptEditWebDAV(srv);
      } else if (serverType === 'smb') {
        _promptEditSMB(srv);
      } else {
        _promptEditSubsonic(srv);
      }
    });
    row.querySelector('.btn-subsonic-remove').addEventListener('click', function () {
      App.utils.confirmDialog({
        title: App.i18n.t('folders.removeServerTitleGeneric'),
        body: App.i18n.t('folders.removeServerBodyGeneric', { name: srv.name }),
        confirmText: App.i18n.t('folders.remove'),
        cancelText: App.i18n.t('common.cancel'),
      }).then(function (ok) {
        if (ok) {
          if (serverType === 'webdav') {
            App.utils.call('remove_webdav_server', srv.id);
          } else if (serverType === 'smb') {
            App.utils.call('remove_smb_server', srv.id);
          } else {
            App.utils.call('remove_subsonic_server', srv.id);
          }
        }
      });
    });

    return row;
  }

  page.onFoldersUpdated = function (_jsonStr) {
    if (document.getElementById('folder-list')) {
      allFolders = (App.state && App.state.allFolders) ? App.state.allFolders : [];
      _renderList();
    }
  };

  page.onRemoteServersUpdated = function () {
    if (document.getElementById('folder-list')) {
      _renderList();
    }
  };

  page.onSubsonicServersUpdated = function () {
    if (document.getElementById('folder-list')) {
      _renderList();
    }
  };

  function _formatSyncingMeta(lastStats) {
    if (!lastStats) {
      return '<span style="color:var(--md-primary)">' + App.i18n.t('folders.syncingBg') + '</span>';
    }
    return '<span style="color:var(--md-primary)">' + App.i18n.t('folders.syncingProgress', { tracks: lastStats.tracks || 0, albums: lastStats.albums || 0 }) + '</span>';
  }

  var _pendingSync = {};

  page.onSubsonicSyncResult = function (data) {
    if (_syncOverlay && data && _syncOverlay.serverId === data.server_id) {
      _syncOverlay.onResult(data);
      return;
    }
    if (!_pendingSync[data.server_id]) return;
    delete _pendingSync[data.server_id];
    _renderList();

    if (data.ok) {
      var stats = data.stats || {};
      var msg = App.i18n.t('folders.syncComplete', { artists: stats.artists || 0, albums: stats.albums || 0, tracks: stats.tracks || 0 });
      console.log('[subsonic]', msg);
      if (stats.tracks === 0) {
        var warns = (stats.warnings || []).slice(0, 3).join('\n');
        alert(App.i18n.t('folders.syncNoTracks') + '\n' + msg + (warns ? '\n\n' + App.i18n.t('folders.diagnostics') + ':\n' + warns : ''));
      } else {
        App.utils.confirmDialog({
          title: App.i18n.t('folders.syncCompleteTitle'),
          body: msg + '\n\n' + App.i18n.t('folders.restartHint'),
          confirmText: App.i18n.t('folders.restartApp'),
          cancelText: App.i18n.t('folders.later'),
        }).then(function (ok) {
          if (ok) App.utils.call('restart_app');
        });
      }
    } else {
      var err = data.error || App.i18n.t('folders.unknownError');
      var warns2 = (data.warnings || []).slice(0, 5).join('\n');
      alert(App.i18n.t('folders.syncFailed', { error: err }) + (warns2 ? '\n\n' + App.i18n.t('folders.diagnostics') + ':\n' + warns2 : ''));
    }
  };

  page.onSubsonicSyncProgress = function (data) {
    if (!data || data.server_id == null) return;
    if (_syncOverlay && _syncOverlay.serverId === data.server_id) {
      _syncOverlay.onProgress(data);
    }
    var pending = _pendingSync[data.server_id];
    if (!pending) return;
    if (data.stage === 'progress') {
      pending.lastStats = {
        tracks: data.tracks || 0,
        albums: data.albums || 0,
        artists: data.artists || 0,
      };
      var row = document.querySelector(
        '.subsonic-server-row[data-server-id="' + data.server_id + '"]'
      );
      var metaEl = row ? row.querySelector('.folder-meta') : null;
      if (metaEl) {
        metaEl.innerHTML = _formatSyncingMeta(pending.lastStats);
      }
    }
  };

  var _syncOverlay = null;

  var _PHASE_LABELS = {
    'artists': App.i18n.t('folders.phaseArtists'),
    'albums': App.i18n.t('folders.phaseAlbums'),
    'tracks': App.i18n.t('folders.phaseTracks'),
  };

  function _showSyncOverlay(serverId, serverName) {
    if (_syncOverlay) { _syncOverlay.close(); }

    var overlay = document.createElement('div');
    overlay.className = 'sync-overlay';
    overlay.innerHTML = `
      <div class="sync-overlay-card">
        <div class="sync-overlay-head">
          <h2 class="sync-overlay-title" id="so-title">正在同步</h2>
          <p class="sync-overlay-server" id="so-server">${App.utils.esc(serverName || '')}</p>
        </div>
        <div class="sync-overlay-body" id="so-body">
          <div class="sync-progress-track">
            <div class="sync-progress-bar" id="so-bar-wrap">
              <div class="sync-progress-fill" id="so-bar-fill" style="width:0%"></div>
            </div>
            <p class="sync-progress-label" id="so-phase-text">正在连接服务器…</p>
          </div>
          <p class="sync-current-item" id="so-current"></p>
        </div>
        <div class="sync-overlay-actions" id="so-actions"></div>
      </div>
    `;
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var titleEl = overlay.querySelector('#so-title');
    var bodyEl = overlay.querySelector('#so-body');
    var phaseTextEl = overlay.querySelector('#so-phase-text');
    var barWrap = overlay.querySelector('#so-bar-wrap');
    var barFill = overlay.querySelector('#so-bar-fill');
    var currentEl = overlay.querySelector('#so-current');
    var actionsEl = overlay.querySelector('#so-actions');

    var finished = false;

    function setProgress(done, total) {
      if (total > 0) {
        barWrap.style.display = '';
        var pct = Math.min(100, Math.round((done / total) * 100));
        barFill.style.width = pct + '%';
        barWrap.style.setProperty('--progress-val', pct + '%');
      }
    }

    function setCurrentItem(artist, album) {
      var text = '';
      if (album && artist) text = artist + ' — ' + album;
      else if (album) text = album;
      else if (artist) text = artist;
      if (text) {
        currentEl.style.display = '';
        currentEl.textContent = text;
      } else {
        currentEl.style.display = 'none';
      }
    }

    function showDoneButton(label) {
      actionsEl.innerHTML = '<button class="btn-filled" id="so-done">' + label + '</button>';
      overlay.querySelector('#so-done').addEventListener('click', close);
    }

    function showDoneWithRestart(label) {
      actionsEl.innerHTML =
        '<button class="btn-outlined" id="so-done">' + label + '</button>' +
        '<button class="btn-filled" id="so-restart">' + App.i18n.t('folders.restartApp') + '</button>';
      overlay.querySelector('#so-done').addEventListener('click', close);
      overlay.querySelector('#so-restart').addEventListener('click', function () {
        App.utils.call('restart_app');
      });
    }

    var api = {
      serverId: serverId,
      onProgress: function (data) {
        if (finished) return;
        var phase = data.phase || 'tracks';
        var label = _PHASE_LABELS[phase] || App.i18n.t('folders.syncing');
        var done = data.done || 0;
        var total = data.total || 0;

        if (phase === 'artists') done = data.artists || done;
        if (phase === 'tracks') done = data.albums || done;

        setProgress(done, total);
        phaseTextEl.textContent = label + (total > 0 ? '  ' + done + ' / ' + total : '…');
        setCurrentItem(data.current_artist || '', data.current_album || '');
      },
      onResult: function (data) {
        if (finished) return;
        finished = true;
        if (data.ok) {
          var stats = data.stats || {};
          titleEl.textContent = App.i18n.t('folders.syncCompleteTitle');
          var t = stats.tracks || 0;
          phaseTextEl.textContent = (t === 0)
            ? App.i18n.t('folders.syncNoTracksHint')
            : App.i18n.t('folders.indexedTracks', { count: t });
          barFill.style.width = '100%';
          barWrap.style.setProperty('--progress-val', '100%');
          currentEl.style.display = 'none';
          var restartHint = document.createElement('p');
          restartHint.className = 'sync-restart-hint';
          restartHint.textContent = App.i18n.t('folders.restartHintShort');
          actionsEl.parentNode.insertBefore(restartHint, actionsEl);
          showDoneWithRestart(App.i18n.t('folders.done'));
        } else {
          var err = data.error || App.i18n.t('folders.unknownError');
          titleEl.textContent = App.i18n.t('folders.syncFailedTitle');
          bodyEl.style.display = 'none';
          var errBox = document.createElement('div');
          errBox.className = 'sync-overlay-error';
          var warns = (data.warnings || []).slice(0, 5).join('\n');
          errBox.textContent = err + (warns ? '\n\n' + App.i18n.t('folders.diagnostics') + ':\n' + warns : '');
          actionsEl.parentNode.insertBefore(errBox, actionsEl);
          showDoneButton(App.i18n.t('common.close'));
        }
      },
      close: close,
    };

    function close() {
      if (_syncOverlay === api) _syncOverlay = null;
      overlay.classList.remove('open');
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 200);
    }


    _syncOverlay = api;
    return api;
  }

  function _startSyncWithOverlay(serverId, serverName, serverType) {
    _showSyncOverlay(serverId, serverName);
    var syncCall = 'sync_subsonic_server';
    if (serverType === 'webdav') syncCall = 'sync_webdav_server';
    else if (serverType === 'smb') syncCall = 'sync_smb_server';

    App.utils.call(syncCall, serverId).then(function (syncRes) {
      try {
        var data = JSON.parse(syncRes);
        if (!data.ok && _syncOverlay && _syncOverlay.serverId === serverId) {
          _syncOverlay.onResult({
            ok: false,
            server_id: serverId,
            error: data.error || App.i18n.t('folders.syncStartFailed'),
          });
        }
      } catch (e) {  }
    }).catch(function (err) {
      if (_syncOverlay && _syncOverlay.serverId === serverId) {
        _syncOverlay.onResult({
          ok: false,
          server_id: serverId,
          error: App.i18n.t('folders.syncRequestFailed', { error: (err && err.message ? err.message : err) }),
        });
      }
    });
  }

  /* 统一入口：本地文件夹 / 流媒体库 两个主标签，流媒体库内再分子标签（Subsonic / WebDAV / SMB） */
  function _promptAddLibrary(initialMainTab) {
    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    const dlg = document.createElement('div');
    dlg.className = 'cmd-dialog subsonic-add-dialog streaming-add-dialog add-library-dialog';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">${App.i18n.t('folders.addLibraryTitle')}</div>
      <div class="add-lib-seg" role="tablist">
        <button class="add-lib-seg-btn" data-main="local" role="tab" aria-selected="true">
          <span class="material-symbols-rounded">folder</span><span>${App.i18n.t('folders.tabLocal')}</span>
        </button>
        <button class="add-lib-seg-btn" data-main="streaming" role="tab" aria-selected="false">
          <span class="material-symbols-rounded">cloud</span><span>${App.i18n.t('folders.tabStreaming')}</span>
        </button>
      </div>

      <!-- 本地文件夹面板 -->
      <div class="cmd-dialog-body add-lib-panel active" data-main-panel="local">
        <p class="add-lib-hint">${App.i18n.t('folders.localHint')}</p>
        <div class="md-seglist">
          <button type="button" class="settings-row add-lib-row" id="add-osu-library">
            ${App.osuMarkSvg || ''}
            <span class="settings-row-body">
              <span class="settings-row-label">${App.i18n.t('folders.osuEntryTitle')}</span>
              <span class="settings-row-sub">${App.i18n.t('folders.osuEntryHint')}</span>
            </span>
            <span class="settings-row-trailing">
              <span class="material-symbols-rounded">chevron_right</span>
            </span>
          </button>
        </div>
      </div>

      <!-- 流媒体库面板 -->
      <div class="add-lib-panel" data-main-panel="streaming" style="display:none;">
        <div class="streaming-pivot np-pivot">
          <button class="np-pivot-tab active" data-tab="subsonic">Subsonic</button>
          <button class="np-pivot-tab" data-tab="webdav">WebDAV</button>
          <button class="np-pivot-tab" data-tab="smb">NAS / SMB</button>
        </div>

      <!-- Subsonic 面板 -->
      <div class="cmd-dialog-body streaming-panel active" data-panel="subsonic">
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-name" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-url" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverUrl')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-user" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="password" id="ss-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.password')}</label>
        </div>
        <div class="cmd-text-field">
          <select id="ss-protocol" class="cmd-text-field__input">
            <option value="subsonic">Subsonic 1.16</option>
            <option value="opensubsonic">OpenSubsonic</option>
          </select>
          <label class="cmd-text-field__label">${App.i18n.t('folders.protocol')}</label>
        </div>
      </div>

      <!-- WebDAV 面板 -->
      <div class="cmd-dialog-body streaming-panel" data-panel="webdav" style="display:none;">
        <p class="add-lib-hint">${App.i18n.t('folders.webdavHint')}</p>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-name" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-url" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverUrl')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-user" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field">
          <input type="password" id="wd-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.password')}</label>
        </div>
      </div>

      <!-- NAS / SMB 面板 -->
      <div class="cmd-dialog-body streaming-panel" data-panel="smb" style="display:none;">
        <p class="add-lib-hint">${App.i18n.t('folders.smbHint')}</p>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-name" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-host" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.host')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-share" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.shareName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-user" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="password" id="smb-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.password')}</label>
        </div>
        <div class="cmd-text-field">
          <input type="text" id="smb-domain" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.domainOptional')}</label>
        </div>
      </div>
      </div>

      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">${App.i18n.t('common.cancel')}</button>
        <button class="cmd-dialog-btn" id="stream-btn-test">${App.i18n.t('folders.test')}</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">${App.i18n.t('folders.chooseFolder')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    let mainTab = (initialMainTab === 'streaming') ? 'streaming' : 'local';
    let currentTab = 'subsonic';
    const mainTabs = dlg.querySelectorAll('.add-lib-seg-btn');
    const mainPanels = dlg.querySelectorAll('.add-lib-panel');
    const tabs = dlg.querySelectorAll('.np-pivot-tab');
    const panels = dlg.querySelectorAll('.streaming-panel');
    const testBtn = dlg.querySelector('#stream-btn-test');
    const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');

    function applyMainTab(tab) {
      mainTab = tab;
      mainTabs.forEach(t => {
        t.setAttribute('aria-selected', t.dataset.main === tab ? 'true' : 'false');
      });
      mainPanels.forEach(p => {
        const on = p.dataset.mainPanel === tab;
        p.style.display = on ? '' : 'none';
        p.classList.toggle('active', on);
      });
      const isLocal = tab === 'local';
      testBtn.style.display = isLocal ? 'none' : '';
      confirmBtn.textContent = App.i18n.t(isLocal ? 'folders.chooseFolder' : 'folders.add');
    }

    mainTabs.forEach(t => {
      t.addEventListener('click', function () {
        if (mainTab === this.dataset.main) return;
        applyMainTab(this.dataset.main);
        if (this.dataset.main === 'streaming') {
          const activePanel = dlg.querySelector('.streaming-panel.active');
          const inp = activePanel && activePanel.querySelector('input, select');
          if (inp) setTimeout(() => inp.focus(), 30);
        }
      });
    });

    function switchTab(tab) {
      currentTab = tab;
      tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
      panels.forEach(p => {
        const match = p.dataset.panel === tab;
        p.style.display = match ? '' : 'none';
        p.classList.toggle('active', match);
      });
      const activePanel = dlg.querySelector('.streaming-panel.active');
      if (activePanel) {
        const inp = activePanel.querySelector('input, select');
        if (inp) setTimeout(() => inp.focus(), 30);
      }
    }
    tabs.forEach(t => {
      t.addEventListener('click', function () { switchTab(this.dataset.tab); });
    });

    applyMainTab(mainTab);
    const ssName = dlg.querySelector('#ss-name');
    setTimeout(() => {
      if (mainTab === 'streaming') ssName.focus();
      else confirmBtn.focus();
    }, 50);

    let done = false;
    let adding = false;
    function close() {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onDocKey, true);
      overlay.classList.remove('open');
      setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
    }

    /* 本地文件夹面板没有输入框，Esc 得靠 document 兜住 */
    function onDocKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    }
    document.addEventListener('keydown', onDocKey, true);

    function collectSubsonic() {
      return {
        name: (dlg.querySelector('#ss-name').value || '').trim(),
        url: (dlg.querySelector('#ss-url').value || '').trim(),
        user: (dlg.querySelector('#ss-user').value || '').trim(),
        pass: dlg.querySelector('#ss-pass').value || '',
        protocol: dlg.querySelector('#ss-protocol').value || 'subsonic',
      };
    }
    function validateSubsonic(d) {
      if (!d.name) { dlg.querySelector('#ss-name').focus(); return App.i18n.t('folders.errName'); }
      if (!d.url) { dlg.querySelector('#ss-url').focus(); return App.i18n.t('folders.errUrl'); }
      if (!d.user) { dlg.querySelector('#ss-user').focus(); return App.i18n.t('folders.errUser'); }
      if (!d.pass) { dlg.querySelector('#ss-pass').focus(); return App.i18n.t('folders.errPass'); }
      return null;
    }

    function collectWebDAV() {
      return {
        name: (dlg.querySelector('#wd-name').value || '').trim(),
        url: (dlg.querySelector('#wd-url').value || '').trim(),
        user: (dlg.querySelector('#wd-user').value || '').trim(),
        pass: dlg.querySelector('#wd-pass').value || '',
      };
    }
    function validateWebDAV(d) {
      if (!d.name) { dlg.querySelector('#wd-name').focus(); return App.i18n.t('folders.errName'); }
      if (!d.url) { dlg.querySelector('#wd-url').focus(); return App.i18n.t('folders.errUrl'); }
      return null;
    }

    function collectSMB() {
      return {
        name: (dlg.querySelector('#smb-name').value || '').trim(),
        host: (dlg.querySelector('#smb-host').value || '').trim(),
        share: (dlg.querySelector('#smb-share').value || '').trim(),
        user: (dlg.querySelector('#smb-user').value || '').trim(),
        pass: dlg.querySelector('#smb-pass').value || '',
        domain: (dlg.querySelector('#smb-domain').value || '').trim(),
      };
    }
    function validateSMB(d) {
      if (!d.name) { dlg.querySelector('#smb-name').focus(); return App.i18n.t('folders.errName'); }
      if (!d.host) { dlg.querySelector('#smb-host').focus(); return App.i18n.t('folders.errHost'); }
      if (!d.share) { dlg.querySelector('#smb-share').focus(); return App.i18n.t('folders.errShare'); }
      return null;
    }

    function getConfig() {
      if (currentTab === 'webdav') {
        return {
          collect: collectWebDAV, validate: validateWebDAV,
          addCall: function (d) { return App.utils.call('add_webdav_server', d.name, d.url, d.user, d.pass); },
          testCall: function (id) { return App.utils.call('test_webdav_server', id); },
          syncCall: function (id) { return App.utils.call('sync_webdav_server', id); },
          serverType: 'webdav', versionLabel: 'WebDAV',
        };
      }
      if (currentTab === 'smb') {
        return {
          collect: collectSMB, validate: validateSMB,
          addCall: function (d) { return App.utils.call('add_smb_server', d.name, d.host, d.share, d.user, d.pass, d.domain); },
          testCall: function (id) { return App.utils.call('test_smb_server', id); },
          syncCall: function (id) { return App.utils.call('sync_smb_server', id); },
          serverType: 'smb', versionLabel: 'SMB/CIFS',
        };
      }
      return {
        collect: collectSubsonic, validate: validateSubsonic,
        addCall: function (d) { return App.utils.call('add_subsonic_server', d.name, d.url, d.user, d.pass, d.protocol); },
        testCall: function (id) { return App.utils.call('test_subsonic_server', id); },
        syncCall: function (id) { return App.utils.call('sync_subsonic_server', id); },
        serverType: 'subsonic', versionLabel: null,
      };
    }

    function add() {
      if (adding) return;
      const cfg = getConfig();
      const d = cfg.collect();
      const err = cfg.validate(d);
      if (err) { alert(err); return; }
      adding = true;
      const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
      confirmBtn.disabled = true;
      cfg.addCall(d).then(function (res) {
        var srvId = null;
        try { srvId = JSON.parse(res).id; } catch (e) {  }
        close();
        if (srvId) {
          _startSyncWithOverlay(srvId, d.name, cfg.serverType);
        } else {
          alert(App.i18n.t('folders.addFailed'));
        }
      }).catch(function (err) {
        console.error('[' + cfg.serverType + '] 添加服务器失败:', err);
        adding = false;
        confirmBtn.disabled = false;
        alert(App.i18n.t('folders.addFailed'));
      });
    }

    function test() {
      if (adding) return;
      const cfg = getConfig();
      const d = cfg.collect();
      const err = cfg.validate(d);
      if (err) { alert(err); return; }
      const testBtn = dlg.querySelector('#stream-btn-test');
      const origText = testBtn.textContent;
      testBtn.textContent = App.i18n.t('folders.testing');
      testBtn.disabled = true;
      cfg.addCall(d).then(function (res) {
        let srvId = null;
        try { srvId = JSON.parse(res).id; } catch (e) {  }
        if (!srvId) {
          testBtn.textContent = origText;
          testBtn.disabled = false;
          alert(App.i18n.t('folders.addFailedShort'));
          return;
        }
        cfg.testCall(srvId).then(function (testRes) {
          testBtn.textContent = origText;
          testBtn.disabled = false;
          let data;
          try { data = JSON.parse(testRes); } catch (e) { data = null; }
          if (data && data.ok) {
            var ver = data.version || cfg.versionLabel || '';
            var osFlag = '';
            if (cfg.serverType === 'subsonic' && data.openSubsonic) osFlag = ' (OpenSubsonic)';
            alert(App.i18n.t('folders.connectSuccess', { version: ver, osFlag: osFlag }));
            close();
            cfg.syncCall(srvId);
          } else {
            var errMsg = (data && data.error) ? data.error : App.i18n.t('folders.unknownError');
            alert(App.i18n.t('folders.connectFailed', { error: errMsg }));
            close();
            _renderList();
          }
        });
      }).catch(function (err) {
        console.error('[' + cfg.serverType + '] 测试服务器失败:', err);
        testBtn.textContent = origText;
        testBtn.disabled = false;
        alert(App.i18n.t('folders.testFailed'));
      });
    }

    function doLocal() {
      close();
      _pickLocalFolder();
    }

    // osu! 曲库：走同一个「本地文件夹」流程，后端按目录结构自动识别成 osu 库
    const osuBtn = dlg.querySelector('#add-osu-library');
    if (osuBtn) {
      osuBtn.addEventListener('click', function () {
        close();
        _pickLocalFolder({ expectKind: 'osu' });
      });
    }

    function primaryAction() {
      if (mainTab === 'local') doLocal();
      else add();
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    confirmBtn.addEventListener('click', primaryAction);
    testBtn.addEventListener('click', test);

    dlg.querySelectorAll('.streaming-panel input, .streaming-panel select').forEach(function (inp) {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') primaryAction();
        else if (e.key === 'Escape') close();
      });
    });

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
  }

  function _promptEditSubsonic(srv) {
    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    const dlg = document.createElement('div');
    dlg.className = 'cmd-dialog subsonic-add-dialog';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">${App.i18n.t('folders.editServerTitle')}</div>
      <div class="cmd-dialog-body">
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-name" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.name)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-url" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.server_url)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverUrl')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="ss-user" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.username)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="password" id="ss-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.passwordOptional')}</label>
        </div>
        <div class="cmd-text-field">
          <select id="ss-protocol" class="cmd-text-field__input">
            <option value="subsonic"${srv.protocol_mode !== 'opensubsonic' ? ' selected' : ''}>Subsonic 1.16</option>
            <option value="opensubsonic"${srv.protocol_mode === 'opensubsonic' ? ' selected' : ''}>OpenSubsonic</option>
          </select>
          <label class="cmd-text-field__label">${App.i18n.t('folders.protocol')}</label>
        </div>
      </div>
      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">${App.i18n.t('common.cancel')}</button>
        <button class="cmd-dialog-btn" id="ss-btn-test">${App.i18n.t('folders.test')}</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">${App.i18n.t('common.confirm')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    const nameInput = dlg.querySelector('#ss-name');
    setTimeout(() => nameInput.focus(), 50);

    let done = false;
    let saving = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(() => {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function collect() {
      const name = (nameInput.value || '').trim();
      const url = (dlg.querySelector('#ss-url').value || '').trim();
      const user = (dlg.querySelector('#ss-user').value || '').trim();
      const pass = dlg.querySelector('#ss-pass').value || '';
      const protocol = dlg.querySelector('#ss-protocol').value || 'subsonic';
      return { name: name, url: url, user: user, pass: pass, protocol: protocol };
    }

    function validate(d) {
      if (!d.name) { nameInput.focus(); return App.i18n.t('folders.errName'); }
      if (!d.url) { dlg.querySelector('#ss-url').focus(); return App.i18n.t('folders.errUrl'); }
      if (!d.user) { dlg.querySelector('#ss-user').focus(); return App.i18n.t('folders.errUser'); }
      return null;
    }

    function save() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      saving = true;
      const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
      confirmBtn.disabled = true;
      App.utils.call('update_subsonic_server', srv.id, d.name, d.url, d.user, d.pass, d.protocol).then(function (res) {
        confirmBtn.textContent = App.i18n.t('folders.saved');
        confirmBtn.classList.add('cmd-dialog-btn--confirm');
        setTimeout(function () {
          close();
        }, 600);
      }).catch(function (err) {
        console.error('[subsonic] 更新服务器失败:', err);
        saving = false;
        confirmBtn.disabled = false;
        alert(App.i18n.t('folders.saveFailed'));
      });
    }

    function test() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      const testBtn = dlg.querySelector('#ss-btn-test');
      const origText = testBtn.textContent;
      testBtn.textContent = App.i18n.t('folders.testing');
      testBtn.disabled = true;
      App.utils.call('update_subsonic_server', srv.id, d.name, d.url, d.user, d.pass, d.protocol).then(function () {
        return App.utils.call('test_subsonic_server', srv.id);
      }).then(function (testRes) {
        testBtn.textContent = origText;
        testBtn.disabled = false;
        let data;
        try { data = JSON.parse(testRes); } catch (e) { data = null; }
        if (data && data.ok) {
          const ver = data.version || '';
          const osFlag = data.openSubsonic ? ' (OpenSubsonic)' : '';
          alert(App.i18n.t('folders.connectSuccess', { version: ver, osFlag: osFlag }));
          close();
        } else {
          const errMsg = (data && data.error) ? data.error : App.i18n.t('folders.unknownError');
            alert(App.i18n.t('folders.connectFailedSaved', { error: errMsg }));
          close();
        }
      }).catch(function (err) {
        console.error('[subsonic] 测试服务器失败:', err);
        testBtn.textContent = origText;
        testBtn.disabled = false;
        alert(App.i18n.t('folders.testFailed'));
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    dlg.querySelector('.cmd-dialog-btn--confirm').addEventListener('click', save);
    dlg.querySelector('#ss-btn-test').addEventListener('click', test);
    [nameInput, dlg.querySelector('#ss-url'), dlg.querySelector('#ss-user'), dlg.querySelector('#ss-pass')].forEach(inp => {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') save();
        else if (e.key === 'Escape') close();
      });
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
  }

  function _promptEditWebDAV(srv) {
    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    const dlg = document.createElement('div');
    dlg.className = 'cmd-dialog subsonic-add-dialog';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">${App.i18n.t('folders.editWebDAVTitle')}</div>
      <div class="cmd-dialog-body">
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-name" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.name)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-url" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.server_url)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverUrl')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="wd-user" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.username || '')}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field">
          <input type="password" id="wd-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.passwordOptional')}</label>
        </div>
      </div>
      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">${App.i18n.t('common.cancel')}</button>
        <button class="cmd-dialog-btn" id="wd-btn-test">${App.i18n.t('folders.test')}</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">${App.i18n.t('common.confirm')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    const nameInput = dlg.querySelector('#wd-name');
    setTimeout(() => nameInput.focus(), 50);

    let done = false;
    let saving = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
    }

    function collect() {
      return {
        name: (nameInput.value || '').trim(),
        url: (dlg.querySelector('#wd-url').value || '').trim(),
        user: (dlg.querySelector('#wd-user').value || '').trim(),
        pass: dlg.querySelector('#wd-pass').value || '',
      };
    }

    function validate(d) {
      if (!d.name) { nameInput.focus(); return App.i18n.t('folders.errName'); }
      if (!d.url) { dlg.querySelector('#wd-url').focus(); return App.i18n.t('folders.errUrl'); }
      return null;
    }

    function save() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      saving = true;
      const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
      confirmBtn.disabled = true;
      App.utils.call('update_webdav_server', srv.id, d.name, d.url, d.user, d.pass).then(function () {
        confirmBtn.textContent = App.i18n.t('folders.saved');
        setTimeout(function () { close(); }, 600);
      }).catch(function (err) {
        console.error('[webdav] 更新服务器失败:', err);
        saving = false;
        confirmBtn.disabled = false;
        alert(App.i18n.t('folders.saveFailed'));
      });
    }

    function test() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      const testBtn = dlg.querySelector('#wd-btn-test');
      const origText = testBtn.textContent;
      testBtn.textContent = App.i18n.t('folders.testing');
      testBtn.disabled = true;
      App.utils.call('update_webdav_server', srv.id, d.name, d.url, d.user, d.pass).then(function () {
        return App.utils.call('test_webdav_server', srv.id);
      }).then(function (testRes) {
        testBtn.textContent = origText;
        testBtn.disabled = false;
        let data;
        try { data = JSON.parse(testRes); } catch (e) { data = null; }
        if (data && data.ok) {
          alert(App.i18n.t('folders.connectSuccess', { version: data.version || 'WebDAV', osFlag: '' }));
          close();
        } else {
          const errMsg = (data && data.error) ? data.error : App.i18n.t('folders.unknownError');
          alert(App.i18n.t('folders.connectFailedSaved', { error: errMsg }));
          close();
        }
      }).catch(function (err) {
        console.error('[webdav] 测试服务器失败:', err);
        testBtn.textContent = origText;
        testBtn.disabled = false;
        alert(App.i18n.t('folders.testFailed'));
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    dlg.querySelector('.cmd-dialog-btn--confirm').addEventListener('click', save);
    dlg.querySelector('#wd-btn-test').addEventListener('click', test);
    [nameInput, dlg.querySelector('#wd-url'), dlg.querySelector('#wd-user'), dlg.querySelector('#wd-pass')].forEach(inp => {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') save();
        else if (e.key === 'Escape') close();
      });
    });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  }

  function _promptEditSMB(srv) {
    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    const dlg = document.createElement('div');
    dlg.className = 'cmd-dialog subsonic-add-dialog';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">${App.i18n.t('folders.editSMBTitle')}</div>
      <div class="cmd-dialog-body">
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-name" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.name)}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.serverName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-host" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.host || '')}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.host')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-share" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.share_name || '')}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.shareName')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="text" id="smb-user" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.username || '')}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.username')}</label>
        </div>
        <div class="cmd-text-field" style="margin-bottom:12px;">
          <input type="password" id="smb-pass" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">${App.i18n.t('folders.passwordOptional')}</label>
        </div>
        <div class="cmd-text-field">
          <input type="text" id="smb-domain" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="${App.utils.esc(srv.domain || '')}">
          <label class="cmd-text-field__label">${App.i18n.t('folders.domainOptional')}</label>
        </div>
      </div>
      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">${App.i18n.t('common.cancel')}</button>
        <button class="cmd-dialog-btn" id="smb-btn-test">${App.i18n.t('folders.test')}</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">${App.i18n.t('common.confirm')}</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    const nameInput = dlg.querySelector('#smb-name');
    setTimeout(() => nameInput.focus(), 50);

    let done = false;
    let saving = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
    }

    function collect() {
      return {
        name: (nameInput.value || '').trim(),
        host: (dlg.querySelector('#smb-host').value || '').trim(),
        share: (dlg.querySelector('#smb-share').value || '').trim(),
        user: (dlg.querySelector('#smb-user').value || '').trim(),
        pass: dlg.querySelector('#smb-pass').value || '',
        domain: (dlg.querySelector('#smb-domain').value || '').trim(),
      };
    }

    function validate(d) {
      if (!d.name) { nameInput.focus(); return App.i18n.t('folders.errName'); }
      if (!d.host) { dlg.querySelector('#smb-host').focus(); return App.i18n.t('folders.errHost'); }
      if (!d.share) { dlg.querySelector('#smb-share').focus(); return App.i18n.t('folders.errShare'); }
      return null;
    }

    function save() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      saving = true;
      const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');
      confirmBtn.disabled = true;
      App.utils.call('update_smb_server', srv.id, d.name, d.host, d.share, d.user, d.pass, d.domain).then(function () {
        confirmBtn.textContent = App.i18n.t('folders.saved');
        setTimeout(function () { close(); }, 600);
      }).catch(function (err) {
        console.error('[smb] 更新服务器失败:', err);
        saving = false;
        confirmBtn.disabled = false;
        alert(App.i18n.t('folders.saveFailed'));
      });
    }

    function test() {
      if (saving) return;
      const d = collect();
      const err = validate(d);
      if (err) { alert(err); return; }
      const testBtn = dlg.querySelector('#smb-btn-test');
      const origText = testBtn.textContent;
      testBtn.textContent = App.i18n.t('folders.testing');
      testBtn.disabled = true;
      App.utils.call('update_smb_server', srv.id, d.name, d.host, d.share, d.user, d.pass, d.domain).then(function () {
        return App.utils.call('test_smb_server', srv.id);
      }).then(function (testRes) {
        testBtn.textContent = origText;
        testBtn.disabled = false;
        let data;
        try { data = JSON.parse(testRes); } catch (e) { data = null; }
        if (data && data.ok) {
          alert(App.i18n.t('folders.connectSuccess', { version: data.version || 'SMB/CIFS', osFlag: '' }));
          close();
        } else {
          const errMsg = (data && data.error) ? data.error : App.i18n.t('folders.unknownError');
          alert(App.i18n.t('folders.connectFailedSaved', { error: errMsg }));
          close();
        }
      }).catch(function (err) {
        console.error('[smb] 测试服务器失败:', err);
        testBtn.textContent = origText;
        testBtn.disabled = false;
        alert(App.i18n.t('folders.testFailed'));
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    dlg.querySelector('.cmd-dialog-btn--confirm').addEventListener('click', save);
    dlg.querySelector('#smb-btn-test').addEventListener('click', test);
    [nameInput, dlg.querySelector('#smb-host'), dlg.querySelector('#smb-share'), dlg.querySelector('#smb-user'), dlg.querySelector('#smb-pass')].forEach(inp => {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') save();
        else if (e.key === 'Escape') close();
      });
    });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  }

})();
