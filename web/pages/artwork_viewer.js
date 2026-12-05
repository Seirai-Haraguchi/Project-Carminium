(function () {
  'use strict';

  window.App = window.App || {};
  var viewer = {};
  App.artworkViewer = viewer;

  var layer = null;
  var img = null;
  var fallbackEl = null;
  var loadingEl = null;
  var titleEl = null;
  var subEl = null;
  var isOpen = false;
  var seq = 0;

  function ensure() {
    if (layer) return;

    layer = document.createElement('div');
    layer.className = 'artwork-viewer-layer';
    layer.style.display = 'none';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');

    var frame = document.createElement('div');
    frame.className = 'artwork-viewer-frame';

    var stage = document.createElement('div');
    stage.className = 'artwork-viewer-stage';

    fallbackEl = document.createElement('div');
    fallbackEl.className = 'artwork-viewer-fallback';
    fallbackEl.style.display = 'none';

    img = document.createElement('img');
    img.className = 'artwork-viewer-img';
    img.alt = '';
    img.draggable = false;
    img.style.display = 'none';

    loadingEl = document.createElement('div');
    loadingEl.className = 'artwork-viewer-loading';
    loadingEl.innerHTML = '<span class="material-symbols-rounded">progress_activity</span>';
    loadingEl.style.display = 'none';

    stage.appendChild(fallbackEl);
    stage.appendChild(img);
    stage.appendChild(loadingEl);

    var caption = document.createElement('div');
    caption.className = 'artwork-viewer-caption';
    titleEl = document.createElement('p');
    titleEl.className = 'artwork-viewer-title';
    subEl = document.createElement('p');
    subEl.className = 'artwork-viewer-sub';
    caption.appendChild(titleEl);
    caption.appendChild(subEl);

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'artwork-viewer-close';
    closeBtn.title = App.i18n.t('common.close');
    closeBtn.setAttribute('aria-label', App.i18n.t('common.close'));
    closeBtn.innerHTML = '<span class="material-symbols-rounded">close</span>';
    closeBtn.addEventListener('click', close);

    frame.appendChild(closeBtn);
    frame.appendChild(stage);
    frame.appendChild(caption);
    layer.appendChild(frame);
    document.body.appendChild(layer);

    layer.addEventListener('click', function (e) {
      if (e.target === layer) close();
    });

    document.addEventListener('keydown', function (e) {
      if (!isOpen || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }, true);
  }

  function hideStates() {
    img.style.display = 'none';
    fallbackEl.style.display = 'none';
    loadingEl.style.display = 'none';
  }

  function showFallback(opts) {
    fallbackEl.style.background = opts.color || 'var(--md-surface-container-high)';
    fallbackEl.textContent = opts.initial || '?';
    fallbackEl.style.display = 'flex';
  }

  function showImage() {
    loadingEl.style.display = 'none';
    fallbackEl.style.display = 'none';
    img.style.display = 'block';
  }

  function open(opts) {
    ensure();
    opts = opts || {};
    seq++;
    var mySeq = seq;

    titleEl.textContent = opts.title || '';
    subEl.textContent = opts.subtitle || '';
    titleEl.style.display = opts.title ? '' : 'none';
    subEl.style.display = opts.subtitle ? '' : 'none';
    layer.setAttribute('aria-label', opts.title || '');

    hideStates();

    var urls = (opts.urls || (opts.url ? [opts.url] : [])).filter(Boolean);
    var idx = 0;

    function loadNext() {
      if (mySeq !== seq) return;
      if (idx >= urls.length) { showFallback(opts); return; }
      var url = urls[idx++];
      if (img.getAttribute('src') === url && img.complete && img.naturalWidth > 0) {
        showImage();
        return;
      }
      img.src = url;
    }

    img.onload = function () {
      if (mySeq !== seq) return;
      showImage();
    };
    img.onerror = function () {
      if (mySeq !== seq) return;
      img.style.display = 'none';
      loadNext();
    };

    if (urls.length) {
      loadingEl.style.display = 'flex';
      loadNext();
    } else {
      showFallback(opts);
    }

    isOpen = true;
    layer.style.display = 'flex';
    requestAnimationFrame(function () {
      layer.classList.add('open');
    });
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    layer.classList.remove('open');
    setTimeout(function () {
      if (!isOpen) layer.style.display = 'none';
    }, 180);
  }

  function hdCoverUrl(trackId) {
    return window.coverUrl(trackId, /^s\d+_/.test(String(trackId)) ? 1200 : 'max');
  }

  viewer.open = open;
  viewer.close = close;

  viewer.openTrack = function (track) {
    if (!track) return;
    var albumName = track.album || track.title || App.i18n.t('common.unknownAlbum');
    open({
      title: albumName,
      subtitle: track.album_artist || track.artist || '',
      url: track.has_cover ? hdCoverUrl(track.id) : '',
      color: App.utils.hashColor(albumName),
      initial: App.utils.initial(albumName),
    });
  };

  viewer.openAlbum = function (album) {
    if (!album) return;
    var albumName = album.album || album.name || App.i18n.t('common.unknownAlbum');
    open({
      title: albumName,
      subtitle: album.album_artist || album.artist || '',
      url: album.cover_track_id ? hdCoverUrl(album.cover_track_id) : '',
      color: App.utils.hashColor(albumName),
      initial: App.utils.initial(albumName),
    });
  };

  viewer.openArtist = function (artist, preferredUrl) {
    if (!artist) return;
    var name = typeof artist === 'string' ? artist : (artist.name || '');
    if (!name) return;
    var urls = [];
    if (preferredUrl) urls.push(preferredUrl);
    if (window.artistImageUrl) {
      var artistUrl = window.artistImageUrl(name);
      if (artistUrl && urls.indexOf(artistUrl) === -1) urls.push(artistUrl);
    }
    if (typeof window.__coverBase === 'string' && window.__coverBase) {
      var banner = window.__coverBase + '/artist-banner/' + encodeURIComponent(name);
      var version = window.__artistImageVersions && window.__artistImageVersions[name];
      if (version) banner += '?v=' + encodeURIComponent(String(version));
      if (urls.indexOf(banner) === -1) urls.push(banner);
    }
    open({
      title: name,
      subtitle: App.i18n.t('artists.title'),
      urls: urls,
      color: App.utils.hashColor(name),
      initial: App.utils.initial(name),
    });
  };

})();
