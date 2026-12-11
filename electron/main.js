'use strict';

try {
  const _fs = require('fs');
  const _path = require('path');
  const _os = require('os');
  const _logDir = _path.join(process.env.APPDATA || _os.homedir(), 'Project Carminium', 'logs');
  _fs.mkdirSync(_logDir, { recursive: true });
  global.__bootLog = (m) => {
    try { _fs.appendFileSync(_path.join(_logDir, 'boot.log'), `${new Date().toISOString()} [${process.arch}] ${m}\n`); } catch {  }
  };
  __bootLog(`boot start: electron=${process.versions.electron} node=${process.versions.node} packaged=${!!process.defaultApp ? 'no' : 'yes'}`);
  process.on('uncaughtException', (e) => {
    __bootLog(`uncaughtException: ${(e && e.stack) || e}`);
    if (!global.__bootDone) process.exit(1);
  });
  process.on('exit', (c) => __bootLog(`process exit code=${c}`));
} catch {  }

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const electron = require('electron');
const { app, BrowserWindow, Menu, nativeImage, shell, dialog, nativeTheme } = electron;
const path = require('path');
const fs = require('fs');
const { getInstance: getMemoryManager } = require('./memory_manager');
const WindowMaterial = require('./window_material');

const _BASE_ENABLE_FEATURES = 'HardwareMediaKeyHandling,MediaSessionService';

function _readMemOptLevel() {
  try {
    const os = require('os');
    let configDir;
    if (process.platform === 'win32') {
      configDir = path.join(process.env.APPDATA || os.homedir(), 'Carminium');
    } else if (process.platform === 'darwin') {
      configDir = path.join(os.homedir(), 'Library', 'Application Support', 'Carminium');
    } else {
      configDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Carminium');
    }
    const settingsPath = path.join(configDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf-8');
      const data = JSON.parse(raw);
      const lvl = data.memory_optimization;
      if (lvl === 'off' || lvl === 'normal' || lvl === 'aggressive') return lvl;
    }
  } catch (_) {}
  return 'normal';
}
const _memOptLevel = _readMemOptLevel();
console.log('[main] Memory optimization level:', _memOptLevel);


const _DISABLE_FEATURES_NORMAL = [
  'MediaSessionSegmentation',
  'Translate',
  'MediaRouter',
  'OptimizationHints',
  'AutofillServerCommunication',
  'SpeechRecognitionOnDevice',
  'VoiceTranscription',
  'SitePerProcess',
  'IsolateOrigins',
  'SpareRenderer',
  'RendererCodeIntegrity',
  'SharedDictionary',
  'CompressionDictionaryTransport',
  'PrivacySandbox',
  'FirstPartySets',
  'CookieDeprecationLabel',
  'FileSystemAccess',
  'WebBluetooth',
  'WebUSB',
  'WebHID',
  'WebMIDI',
  'Serial',
  'WebNFC',
  'Vulkan',
  'HeavyAdPrivacy',
  'WebRtc',
  'WebCodecs',
  'WebLocks',
  'WebShare',
  'IdleDetection',
  'KeyboardLock',
  'Presentation',
  'RemotePlayback',
  'PaymentRequest',
  'WebOTP',
  'SmsReceiver',
  'ContentIndex',
  'BackgroundSync',
  'BackgroundFetch',
  'PeriodicBackgroundSync',
  'SharedWorker',
  'Notifications',
  'DesktopPWAs',
  'IsolatedWebApps',
  'WebAppStartup',
  'WebAppLinkHandling',
  'ChromeWhatsNewUI',
  'ReaderMode',
  'PreloadMediaEngagementData',
  'MediaEngagementBypassAutoplayPolicies',
  'NoStatePrefetch',
  'LoadingPredictor',
  'OptimizationGuidePredictionModels',
  'OptimizationGuidePushNotifications',
  'PageInfoAboutThisSite',
  'TextFragmentAnchor',
  'ScrollToTextFragment',
  'IntentPicker',
  'HatsOff',
  'CaptivePortal',
  'NetworkTimeService',
  'SafeBrowsing',
  'PasswordManager',
  'Autofill',
  'PushMessaging',
  'SendTabToSelf',
  'TabRestore',
  'LinkPreview',
  'FormPrediction',
  'FillingAssistance',
  'ExportTaggedPDF',
  'ExpectCT',
  'CertificateTransparency',
  'TrustTokens',
  'Reporting',
  'DocumentReport',
  'MediaDrm',
  'UserMediaCaptureAllOrigins',
  'PictureInPicture',
  'DocumentPictureInPicture',
  'ContactsPicker',
  'InstalledApp',
  'WebAppProvider',
  'WebAppInstallService',
  'WebAppDatabase',
].join(',');

const _DISABLE_FEATURES_AGGRESSIVE = [
  'FedCm',
  'ConversionMeasurement',
  'Fledge',
  'AdInterestGroupAPI',
  'TopicsApi',
  'ThirdPartyStoragePartitioning',
  'ThirdPartyCookies',
  'SharedStorage',
  'SharedHeaders',
  'StorageAccessAPI',
  'PrivateAggregationApi',
  'PrivateNetworkAccessSendPreflights',
  'PrivateNetworkAccessRespectPreflight',
  'DragDropCrossOriginIframe',
  'CrossOriginOpenerPolicyAccessReporting',
  'CrossOriginAccessChecks',
  'CookieControlsRedescription',
  'RelatedSiteSet',
  'WebGPU',
  'WebNN',
  'SanitizerAPI',
  'ViewTransition',
  'SpellCheck',
  'DigitalGoods',
  'ClickToCall',
  'Tts',
  'GenericSensor',
  'GenericSensorExtraClasses',
  'CdmDocumentStorage',
  'ScreenTime',
  'DeviceTrust',
  'AppBoundEncryption',
  'BluetoothPairingPermission',
  'ClientHintsDeviceModel',
  'AutoWebThemeColor',
  'DataUrlInCssRegistration',
  'DecodeJxl',
  'DeprecateUnload',
  'BeforeunloadEventV8',
  'DelayAsyncScriptExecution',
  'Prerender2',
  'PrerenderSinglePageAppNavigation',
  'SpeculationRules',
  'OptimizationGuide',
  'PreviewsOptHints',
  'ServiceWorkerImportedScriptBypassMainResourceCache',
  'SetIdleStatus',
  'ShareBundle',
  'SelfReportingApi',
  'StaleCacheValidity',
  'Snippets',
  'SystemAnimations',
  'CompositedSelectionBounds',
  'FluentScrollbar',
  'TabletMode',
  'V8VmFuture',
  'SidePanel',
  'SideSearch',
  'TabGroups',
  'TabHoverCards',
  'PinnedTab',
  'ChromeTips',
  'AhsFeedbackDialog',
  'HideOldFeedbackSurvey',
  'ProfilePicker',
  'IncognitoBrandConsistencyForDesktopShowsIncognito',
  'IncognitoDownloads',
  'Suggest',
  'SuggestDialog',
  'NtpCustomize',
  'Instant',
  'WebFeed',
  'ShoppingInsightsApi',
  'LensStub',
  'ContextualSearch',
  'SearchAdditionalParams',
  'SearchInCjk',
  'SyncInvalidations',
  'DropSync',
  'ExtensionContentVerification',
  'ExtensionForceInstall',
  'ManagedExtensions',
  'StrictExtensionIsolation',
  'ManagedConfiguration',
  'PdfPluginProxy',
  'PdfOcr',
  'PdfXfa',
  'PdfPluginSave',
  'PdfPluginUnresponsiveTimeout',
  'AlwaysOpenPdfExternally',
  'PreferHtmlOverPdf',
  'LongScreenshot',
  'Screenshot',
  'DebugHistory',
  'CriticalPathPersistedTrace',
  'AsyncStackFramesForInspector',
  'V8InspectorDeepStack',
  'ConsolidatedSiteStorageReset',
  'ContentSettingsAPI',
  'SiteData',
  'SiteDetails',
  'SiteEngagement',
  'SiteSettings',
  'SiteSettingsDataModel',
  'TopChromeUI',
].join(',');

const _ENABLE_FEATURES_MEM = [
  'MemoryStoragePressureTracking',
  'LowEffortMemoryPressure',
  'TabFreezing',
  'CalculateNativeWinOcclusion',
  'ReduceAcceptLanguage',
  'BackForwardCache',
  'LazyFrameLoading',
  'LazyImageLoading',
  'SkipOOMKill',
  'PartiallySkipEarlyMainResourceLoading',
  'MemoryCachePruning',
  'ReduceViewportIntersectionCheck',
  'FreezeBackgroundTabs',
  'ProcessSharingForCFM',
  'UnfreezableFeatureGate',
  'WebAudioGaplessPlaybackOptimization',
].join(',');

if (_memOptLevel === 'off') {
  app.commandLine.appendSwitch('enable-features', _BASE_ENABLE_FEATURES);
  app.commandLine.appendSwitch('disable-features', 'MediaSessionSegmentation');

} else {
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-domain-reliability');
  app.commandLine.appendSwitch('disable-extensions');
  app.commandLine.appendSwitch('disable-plugins');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('disable-default-apps');
  app.commandLine.appendSwitch('disable-hang-monitor');
  app.commandLine.appendSwitch('disable-client-side-phishing-detection');
  app.commandLine.appendSwitch('disable-print-preview');
  app.commandLine.appendSwitch('disable-prompt-on-repost');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-notifications');
  app.commandLine.appendSwitch('disable-presentation-api');
  app.commandLine.appendSwitch('disable-remote-playback');
  app.commandLine.appendSwitch('disable-speech-api');
  app.commandLine.appendSwitch('renderer-process-limit', '1');
  app.commandLine.appendSwitch('disable-gpu-watchdog');
  const cacheBytes = process.platform === 'darwin' ? 64 * 1024 * 1024 : 16 * 1024 * 1024;
  app.commandLine.appendSwitch('disk-cache-size', String(cacheBytes));
  app.commandLine.appendSwitch('media-cache-size', String(cacheBytes));

  if (_memOptLevel === 'aggressive') {
    app.commandLine.appendSwitch('disable-features',
      _DISABLE_FEATURES_NORMAL + ',' + _DISABLE_FEATURES_AGGRESSIVE);
  } else {
    app.commandLine.appendSwitch('disable-features', _DISABLE_FEATURES_NORMAL);
  }

  app.commandLine.appendSwitch('enable-features', _BASE_ENABLE_FEATURES + ',' + _ENABLE_FEATURES_MEM);

  if (_memOptLevel === 'aggressive' && process.platform !== 'darwin') {
    app.commandLine.appendSwitch('disable-accelerated-video-decode');
    app.commandLine.appendSwitch('disable-accelerated-mjpeg-decode');
    app.commandLine.appendSwitch('disable-frame-rate-overlay');
  }
}

if (process.env.CARMINIUM_IN_PROCESS_GPU === '1') {
  app.commandLine.appendSwitch('in-process-gpu');
  console.log('[main] in-process-gpu enabled');
}

if (_memOptLevel === 'aggressive') {
  require('v8').setFlagsFromString(
    process.platform === 'darwin'
      ? '--max-old-space-size=256'
      : '--max-old-space-size=192 --max-semi-space-size=8 --reuse-registers'
  );
} else if (_memOptLevel === 'normal') {
  require('v8').setFlagsFromString(
    process.platform === 'darwin'
      ? '--max-old-space-size=512'
      : '--max-old-space-size=256'
  );
}

if (_memOptLevel === 'normal' || _memOptLevel === 'aggressive') {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
}

app._memOptLevel = _memOptLevel;

process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err);
  try { dialog.showErrorBox('Carminium 错误', String(err && err.stack || err)); } catch {  }
});

const AUMID = 'Yunofactory.ProjectCarminium.Player';
const APP_DISPLAY_NAME = 'Project Carminium';

app.setName(APP_DISPLAY_NAME);

app.commandLine.appendSwitch('app-user-model-id', AUMID);

if (app && process.platform === 'win32') {
  app.setAppUserModelId(AUMID);
  if (!process.env.CARMINIUM_MEM_PROBE) {

  let _shell32 = null;
  try {
    const koffi = require('koffi');
    _shell32 = koffi.load('shell32.dll');

    const SetCurrentProcessExplicitAppUserModelID = _shell32.func(
      'int32 SetCurrentProcessExplicitAppUserModelID(str16 appID)'
    );
    const hr = SetCurrentProcessExplicitAppUserModelID(AUMID);
    if (hr !== 0) {
      console.warn('[main] SetCurrentProcessExplicitAppUserModelID failed, HRESULT:', hr);
    } else {
      console.log('[main] Process AUMID set to:', AUMID);
    }
  } catch (e) {
    console.warn('[main] Failed to set process AUMID via koffi:', e.message);
  }

  const _probeLog = process.env.CARMINIUM_MEM_PROBE
    ? (s) => console.log('[main][probe-step]', s) : () => {};
  _probeLog('after-process-aumid');

  const _regApi = (() => {
    try {
      const koffi = require('koffi');
      const adv = koffi.load('advapi32.dll');
      const U32P = koffi.pointer('uint32');
      const U16P = koffi.pointer('uint16');
      const U8P = koffi.pointer('uint8');
      const UPTRP = koffi.pointer('uintptr');
      const api = {
        HKCU: 0x80000001,
        KEY_READ: 0x20019,
        KEY_WRITE: 0x20006,
        REG_SZ: 1,
        ERROR_FILE_NOT_FOUND: 2,
        createKey: adv.func('RegCreateKeyExW', 'int32',
          ['uintptr', 'str16', 'uint32', 'uintptr', 'uint32', 'uint32', 'uintptr', UPTRP, 'uintptr']),
        openKey: adv.func('RegOpenKeyExW', 'int32',
          ['uintptr', 'str16', 'uint32', 'uint32', UPTRP]),
        setValue: adv.func('RegSetValueExW', 'int32',
          ['uintptr', 'str16', 'uint32', 'uint32', U8P, 'uint32']),
        deleteValue: adv.func('RegDeleteValueW', 'int32', ['uintptr', 'str16']),
        queryValue: adv.func('RegQueryValueExW', 'int32',
          ['uintptr', 'str16', 'uintptr', U32P, U8P, U32P]),
        queryInfo: adv.func('RegQueryInfoKeyW', 'int32',
          ['uintptr', 'uintptr', 'uintptr', 'uintptr', U32P, 'uintptr', 'uintptr',
           U32P, 'uintptr', 'uintptr', 'uintptr', 'uintptr']),
        enumKey: adv.func('RegEnumKeyExW', 'int32',
          ['uintptr', 'uint32', U16P, U32P, 'uintptr', 'uintptr', 'uintptr', 'uintptr']),
        enumValue: adv.func('RegEnumValueW', 'int32',
          ['uintptr', 'uint32', U16P, U32P, 'uintptr', U32P, U8P, U32P]),
        deleteTree: adv.func('RegDeleteTreeW', 'int32', ['uintptr', 'str16']),
        close: adv.func('RegCloseKey', 'int32', ['uintptr']),
      };
      api.openOrCreate = (subPath, sam) => {
        const h = Buffer.alloc(8);
        let hr = api.openKey(api.HKCU, subPath, 0, sam, h);
        if (hr !== 0) hr = api.createKey(api.HKCU, subPath, 0, 0, 0, sam, 0, h, 0);
        return hr === 0 ? Number(h.readBigUInt64LE(0)) : null;
      };
      api.handleOf = (buf) => Number(buf.readBigUInt64LE(0));
      return api;
    } catch (e) {
      console.warn('[main] koffi registry init failed:', e.message);
      return null;
    }
  })();

  function _splitRegPath(fullKey) {
    const m = /^(?:HKCU|HKEY_CURRENT_USER)\\(.+)$/i.exec(String(fullKey || ''));
    return m ? m[1] : null;
  }

  function _reg(args) {
    if (process.env.CARMINIUM_MEM_PROBE) return { ok: false, output: '', error: 'probe-skip' };
    const A = _regApi;
    if (!A) return { ok: false, output: '', error: 'registry api unavailable' };
    const op = String(args[0] || '').toUpperCase();
    const fullKey = String(args[1] || '');
    try {
      const subPath = _splitRegPath(fullKey);
      if (!subPath) return { ok: false, output: '', error: 'unsupported root key: ' + fullKey };

      if (op === 'ADD') {
        const vi = args.indexOf('/v');
        const di = args.indexOf('/d');
        if (vi === -1 || di === -1 || di <= vi) {
          return { ok: false, output: '', error: 'bad ADD args' };
        }
        const name = String(args[vi + 1] || '');
        const data = String(args[di + 1] ?? '');
        const h = A.openOrCreate(subPath, A.KEY_WRITE);
        if (h === null) return { ok: false, output: '', error: 'open/create failed: ' + subPath };
        try {
          const buf = Buffer.from(data + '\0', 'utf16le');
          const hr = A.setValue(h, name, 0, A.REG_SZ, buf, buf.length);
          return hr === 0 ? { ok: true, output: '' }
                          : { ok: false, output: '', error: 'RegSetValueExW hr=' + hr };
        } finally { A.close(h); }
      }

      if (op === 'DELETE') {
        const vi = args.indexOf('/v');
        if (vi !== -1) {
          const name = String(args[vi + 1] || '');
          const h = A.openOrCreate(subPath, A.KEY_WRITE);
          if (h === null) return { ok: true, output: '' };
          try {
            const hr = A.deleteValue(h, name);
            return (hr === 0 || hr === A.ERROR_FILE_NOT_FOUND)
              ? { ok: true, output: '' } : { ok: false, output: '', error: 'hr=' + hr };
          } finally { A.close(h); }
        }
        const cut = subPath.lastIndexOf('\\');
        if (cut <= 0) return { ok: false, output: '', error: 'cannot delete root-level key' };
        const parent = subPath.slice(0, cut);
        const leaf = subPath.slice(cut + 1);
        const h = A.openOrCreate(parent, A.KEY_WRITE);
        if (h === null) return { ok: true, output: '' };
        try {
          const hr = A.deleteTree(h, leaf);
          return (hr === 0 || hr === A.ERROR_FILE_NOT_FOUND)
            ? { ok: true, output: '' } : { ok: false, output: '', error: 'hr=' + hr };
        } finally { A.close(h); }
      }

      if (op === 'QUERY') {
        const h = A.openOrCreate(subPath, A.KEY_READ);
        if (h === null) return { ok: false, output: '', error: 'open failed: ' + subPath };
        const lines = [];
        try {
          const subCnt = Buffer.alloc(4);
          const valCnt = Buffer.alloc(4);
          if (A.queryInfo(h, 0, 0, 0, subCnt, 0, 0, valCnt, 0, 0, 0, 0) === 0) {
            for (let i = 0; i < subCnt.readUInt32LE(0); i++) {
              const nameBuf = Buffer.alloc(512);
              const nameLen = Buffer.alloc(4); nameLen.writeUInt32LE(256);
              if (A.enumKey(h, i, nameBuf, nameLen, 0, 0, 0, 0) === 0) {
                const name = nameBuf.toString('utf16le', 0, nameLen.readUInt32LE(0) * 2);
                lines.push(fullKey + '\\' + name);
              }
            }
            for (let i = 0; i < valCnt.readUInt32LE(0); i++) {
              const nameBuf = Buffer.alloc(512);
              const nameLen = Buffer.alloc(4); nameLen.writeUInt32LE(256);
              const typeBuf = Buffer.alloc(4);
              const dataBuf = Buffer.alloc(2048);
              const dataSize = Buffer.alloc(4); dataSize.writeUInt32LE(2048);
              if (A.enumValue(h, i, nameBuf, nameLen, 0, typeBuf, dataBuf, dataSize) === 0) {
                const vName = nameBuf.toString('utf16le', 0, nameLen.readUInt32LE(0) * 2);
                const vType = typeBuf.readUInt32LE(0);
                const vLen = dataSize.readUInt32LE(0);
                const vData = vType === A.REG_SZ
                  ? dataBuf.toString('utf16le', 0, Math.max(0, vLen - 2))
                  : '(binary)';
                lines.push('    ' + vName + '    REG_SZ    ' + vData);
              }
            }
          }
        } finally { A.close(h); }
        return { ok: true, output: lines.join('\n') };
      }

      return { ok: false, output: '', error: 'unsupported op: ' + op };
    } catch (e) {
      console.warn('[main] registry op failed:', args.join(' '), e.message);
      return { ok: false, output: '', error: e.message };
    }
  }

  function _sanitizeShortcutName(name) {
    const normalized = String(name || '')
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return normalized || APP_DISPLAY_NAME;
  }

  function _ensureStartMenuShortcut(aumid, displayName, targetPath, iconPath) {
    if (!aumid || !displayName || !targetPath) return null;
    const appDataDir = process.env.APPDATA;
    if (!appDataDir) return null;
    const shortcutName = _sanitizeShortcutName(displayName);
    const programsDir = path.join(appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const shortcutPath = path.join(programsDir, shortcutName + '.lnk');
    try {
      const operation = fs.existsSync(shortcutPath) ? 'update' : 'create';
      const ok = shell.writeShortcutLink(shortcutPath, operation, {
        target: targetPath,
        cwd: path.dirname(targetPath),
        description: displayName,
        icon: iconPath || targetPath,
        iconIndex: 0,
        appUserModelId: aumid,
      });
      return ok ? shortcutPath : null;
    } catch (e) {
      console.warn('[main] Failed to create Start Menu shortcut:', e.message);
      return null;
    }
  }

  let iconUriValue = null;
  let iconPathForLog = null;
  const appDataDir = process.env.APPDATA;

  // 打包时就生成好的多尺寸 ICO（scripts/gen_app_icon.js，16~256 七档，亮/暗各一份）。
  // 便携版的 execPath 落在 %TEMP% 里，AUMID 的 IconResource / IconUri 只能指向固定路径，
  // 所以必须把它落到 userData 旁边。
  // 🔴 别再「把原图 PNG 直接塞进 ICO」：1073×1073 的 PNG 配上 256×256 的头是非法结构，
  //    资源管理器解不出来就回落成 Electron 默认图标。单张 256 也够用但小尺寸会糊。
  const SHIPPED_ICO = path.join(__dirname, '..', 'build', 'app-icon.ico');
  const SHIPPED_ICO_DARK = path.join(__dirname, '..', 'build', 'app-icon-dark.ico');

  function _shippedIco(isDark) {
    const p = isDark ? SHIPPED_ICO_DARK : SHIPPED_ICO;
    return fs.existsSync(p) ? p : (fs.existsSync(SHIPPED_ICO) ? SHIPPED_ICO : null);
  }

  // 兜底：没有预生成 ICO 时，用 nativeImage 缩一张 256 的图，按规范打包成单条 PNG 条目的 ICO。
  function _generateIcoFromPngSync(pngPath, icoPath) {
    const img = nativeImage.createFromPath(pngPath);
    if (img.isEmpty()) throw new Error('nativeImage 读不出 ' + pngPath);
    const pngBuffer = img.resize({ width: 256, height: 256, quality: 'best' }).toPNG();

    const icoBuffer = Buffer.alloc(22);
    icoBuffer.writeUInt16LE(0, 0);              // reserved
    icoBuffer.writeUInt16LE(1, 2);              // type = icon
    icoBuffer.writeUInt16LE(1, 4);              // count
    icoBuffer.writeUInt8(0, 6);                 // width 0 => 256
    icoBuffer.writeUInt8(0, 7);                 // height 0 => 256
    icoBuffer.writeUInt8(0, 8);                 // 调色板
    icoBuffer.writeUInt8(0, 9);                 // reserved
    icoBuffer.writeUInt16LE(1, 10);             // planes
    icoBuffer.writeUInt16LE(32, 12);            // bit count
    icoBuffer.writeUInt32LE(pngBuffer.length, 14);
    icoBuffer.writeUInt32LE(22, 18);

    fs.writeFileSync(icoPath, Buffer.concat([icoBuffer, pngBuffer]));
    return icoPath;
  }

  _probeLog('before-ico');
  if (process.env.CARMINIUM_MEM_PROBE) {
    _probeLog('skip-ico');
  } else if (appDataDir) {
    const stableDir = path.join(appDataDir, 'Carminium');
    const stableIcoPath = path.join(stableDir, 'app-icon.ico');
    const sourceIconPath = path.join(__dirname, '..', 'build', 'icon.png');

    try {
      if (!fs.existsSync(stableDir)) {
        fs.mkdirSync(stableDir, { recursive: true });
      }
      // 每次启动都覆盖：机器上可能还留着旧版本生成的那个坏 ICO。
      const shipped = _shippedIco(nativeTheme.shouldUseDarkColors);
      if (shipped) {
        fs.copyFileSync(shipped, stableIcoPath);
        console.log('[main] Copied multi-size ICO:', shipped, '->', stableIcoPath);
      } else if (fs.existsSync(sourceIconPath)) {
        try {
          _generateIcoFromPngSync(sourceIconPath, stableIcoPath);
          console.log('[main] Generated ICO file:', stableIcoPath);
        } catch (icoErr) {
          console.warn('[main] Failed to generate ICO:', icoErr.message);
        }
      }
      if (fs.existsSync(stableIcoPath)) {
        iconUriValue = stableIcoPath;
        iconPathForLog = stableIcoPath;
      } else if (fs.existsSync(sourceIconPath)) {
        iconUriValue = sourceIconPath;
        iconPathForLog = sourceIconPath;
      }
    } catch (e) {
      console.warn('[main] Failed to copy icon to stable path:', e.message);
    }
  }

  if (!iconUriValue) {
    const sourceIconPath = path.join(__dirname, '..', 'build', 'icon.png');
    const shipped = _shippedIco(nativeTheme.shouldUseDarkColors);
    if (shipped) {
      // 打包内的 asar 是只读的，这里只读不写。
      iconUriValue = shipped;
      iconPathForLog = shipped;
    } else if (fs.existsSync(sourceIconPath)) {
      try {
        _generateIcoFromPngSync(sourceIconPath, path.join(__dirname, '..', 'build', 'app-icon.ico'));
        iconUriValue = path.join(__dirname, '..', 'build', 'app-icon.ico');
        iconPathForLog = iconUriValue;
      } catch (icoErr) {
        iconUriValue = sourceIconPath;
        iconPathForLog = sourceIconPath;
      }
    }
  }

  try {
    const regParent = 'HKCU\\Software\\Classes\\AppUserModelId';
    const result = _reg(['QUERY', regParent]);
    if (result.ok && result.output) {
      const lines = result.output.split('\n').map(l => l.trim());
      for (const line of lines) {
        if (!line.startsWith(regParent + '\\')) continue;
        const subAumid = line.substring(regParent.length + 1);
        if (subAumid !== AUMID &&
            (subAumid.includes('Carminium') || subAumid.includes('Yunofactory'))) {
          _reg(['DELETE', line, '/f']);
          console.log('[main] Cleaned up old AUMID registry entry:', subAumid);
        }
      }
    }
  } catch {  }

  const regKey = `HKCU\\Software\\Classes\\AppUserModelId\\${AUMID}`;

  const dnResult = _reg(['ADD', regKey, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', APP_DISPLAY_NAME, '/f']);
  if (dnResult.ok) {
    console.log('[main] AUMID DisplayName registered:', APP_DISPLAY_NAME);
  }

  const iconExePath = process.execPath || '';
  let iconResourceValue = null;
  let iconResourceSource = 'direct';

  if (iconExePath) {
    const isPortable = iconExePath.toLowerCase().includes('\\temp\\') ||
                       iconExePath.toLowerCase().includes('\\tmp\\');

    if (isPortable && iconUriValue) {
      iconResourceValue = `${iconUriValue},0`;
      iconResourceSource = 'stable-ico';
    } else {
      iconResourceValue = `${iconExePath},0`;
    }

    if (iconResourceValue) {
      _reg(['DELETE', regKey, '/v', 'IconResource', '/f']);
      const irResult = _reg(['ADD', regKey, '/v', 'IconResource', '/t', 'REG_SZ', '/d', iconResourceValue, '/f']);
      if (irResult.ok) {
        console.log('[main] AUMID IconResource registered (' + iconResourceSource + '):', iconResourceValue);
      } else {
        console.warn('[main] AUMID IconResource registration FAILED');
      }
    }
  } else {
    console.warn('[main] No execPath available — IconResource will not be set');
  }

  _reg(['DELETE', regKey, '/v', 'TaskManagerAppId', '/f']);
  const tmaResult = _reg(['ADD', regKey, '/v', 'TaskManagerAppId', '/t', 'REG_SZ', '/d', AUMID, '/f']);
  if (tmaResult.ok) {
    console.log('[main] AUMID TaskManagerAppId registered:', AUMID);
  } else {
    console.warn('[main] AUMID TaskManagerAppId registration FAILED');
  }

  const appDataLocal = process.env.LOCALAPPDATA;
  if (appDataLocal) {
    const destListDir = path.join(appDataLocal, 'Microsoft', 'Windows', 'Recent', 'CustomDestinations');
    let destListFile = '';
    try {
      let hash = 0;
      for (let i = 0; i < AUMID.length; i++) {
        hash = ((hash << 5) - hash + AUMID.charCodeAt(i)) | 0;
      }
      destListFile = Math.abs(hash).toString(16).padStart(8, '0') + '.autorel';
    } catch {  }
    if (destListFile) {
      const customDestListValue = path.join(destListDir, destListFile);
      _reg(['DELETE', regKey, '/v', 'CustomDestList', '/f']);
      const cdlResult = _reg(['ADD', regKey, '/v', 'CustomDestList', '/t', 'REG_SZ', '/d', customDestListValue, '/f']);
      if (cdlResult.ok) {
        console.log('[main] AUMID CustomDestList registered:', customDestListValue);
      }
    }
  }

  if (iconUriValue) {
    _reg(['DELETE', regKey, '/v', 'IconUri', '/f']);
    const iuResult = _reg(['ADD', regKey, '/v', 'IconUri', '/t', 'REG_SZ', '/d', iconUriValue, '/f']);
    if (iuResult.ok) {
      console.log('[main] AUMID IconUri registered (absolute path):', iconUriValue);
    } else {
      console.warn('[main] AUMID IconUri registration FAILED');
    }
  } else {
    console.warn('[main] No icon path available — IconUri will not be set');
  }

  // 🔴 抢注 AUMID 的残留快捷方式必须清掉：shell 解析「这坨进程是谁」时，拿的是
  //    「同 AUMID 的快捷方式」的名字和图标。dev 跑一次会在开始菜单留下 Electron.lnk
  //    （目标 node_modules\electron\dist\electron.exe、icon 为空），之后媒体控制卡、
  //    任务栏、通知里全都显示成 Electron + 原子标 —— exe 自己的图标再对也没用。
  function _purgeStaleAumidShortcuts(aumid, keepDisplayName) {
    const roots = [
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(process.env.APPDATA || '', 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
    ];
    const keep = (keepDisplayName + '.lnk').toLowerCase();
    const removed = [];
    const walk = (dir, depth) => {
      if (depth < 0) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full, depth - 1); continue; }
        if (!entry.name.toLowerCase().endsWith('.lnk')) continue;
        if (entry.name.toLowerCase() === keep) continue;
        let info = null;
        try { info = shell.readShortcutLink(full); } catch { continue; }
        if (!info || String(info.appUserModelId || '') !== aumid) continue;
        try {
          fs.unlinkSync(full);
          removed.push(full);
        } catch (e) {
          console.warn('[main] Failed to remove stale shortcut:', full, e.message);
        }
      }
    };
    for (const root of roots) walk(root, 2);
    return removed;
  }

  const staleShortcuts = _purgeStaleAumidShortcuts(AUMID, APP_DISPLAY_NAME);
  if (staleShortcuts.length) {
    console.log('[main] Removed stale AUMID shortcuts:', staleShortcuts.join(' | '));
  }

  const startMenuShortcut = _ensureStartMenuShortcut(
    AUMID,
    APP_DISPLAY_NAME,
    process.execPath,
    iconUriValue
  );
  _probeLog('after-reg-section');
  if (startMenuShortcut) {
    console.log('[main] Start Menu shortcut ensured:', startMenuShortcut);
  }

  const verifyResult = _reg(['QUERY', regKey]);
  if (verifyResult.ok && verifyResult.output) {
    console.log('[main] AUMID registry verification:\n' + verifyResult.output.trim());
  } else {
    console.warn('[main] AUMID registry verification FAILED — values may not be set');
  }

  const exePath = process.execPath;
  if (exePath && exePath.toLowerCase().includes('electron')) {
    try {
      const ifeoKey = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\' + exePath.replace(/\\/g, '\\');
      _reg(['ADD', ifeoKey, '/v', 'AppUserModelId', '/t', 'REG_SZ', '/d', AUMID, '/f']);
      console.log('[main] IFEO AUMID registered for:', exePath);
    } catch (e) {
      console.warn('[main] Failed to set IFEO AUMID:', e.message);
    }
  }

  if (_shell32) {
    try {
      const SHChangeNotify = _shell32.func(
        'void SHChangeNotify(int32 wEventId, int32 uFlags, void *dwItem1, void *dwItem2)'
      );
      _probeLog('before-shchangenotify');
      SHChangeNotify(0x08000000, 0x0000, null, null);
      _probeLog('after-shchangenotify');
      console.log('[main] SHChangeNotify(SHCNE_ASSOCCHANGED) sent — Shell cache refreshed');
    } catch (e) {
      console.warn('[main] SHChangeNotify failed:', e.message);
    }
  }

  console.log('[main] === AUMID registration complete ===');
  console.log('[main]   AUMID:', AUMID);
  console.log('[main]   DisplayName:', APP_DISPLAY_NAME);
  console.log('[main]   IconResource:', iconResourceValue || '(none)');
  console.log('[main]   TaskManagerAppId:', AUMID);
  console.log('[main]   IconUri:', iconPathForLog || '(none)');
  console.log('[main]   Icon format:', iconPathForLog && iconPathForLog.endsWith('.ico') ? 'ICO' : 'PNG');

  function _updateAumidIconIco(isDark) {
    if (process.env.CARMINIUM_MEM_PROBE) return;
    const appDataDir = process.env.APPDATA;
    if (!appDataDir) return;
    const stableDir = path.join(appDataDir, 'Carminium');
    const stableIcoPath = path.join(stableDir, 'app-icon.ico');
    const sourceName = isDark ? 'icon-dark.png' : 'icon.png';
    const sourceIconPath = path.join(__dirname, '..', 'build', sourceName);
    try {
      if (!fs.existsSync(stableDir)) fs.mkdirSync(stableDir, { recursive: true });
      // 🔴 这里以前无条件用 PNG 现生成单张 256 的 ICO，会把启动时复制过来的多尺寸版本覆盖掉。
      const shipped = _shippedIco(isDark);
      if (shipped) {
        fs.copyFileSync(shipped, stableIcoPath);
      } else {
        if (!fs.existsSync(sourceIconPath)) {
          console.warn('[main] Missing source icon for theme:', sourceIconPath);
          return;
        }
        _generateIcoFromPngSync(sourceIconPath, stableIcoPath);
      }
      const regKey = 'HKCU\\Software\\Classes\\AppUserModelId\\' + AUMID;
      _reg(['DELETE', regKey, '/v', 'IconUri', '/f']);
      _reg(['ADD', regKey, '/v', 'IconUri', '/t', 'REG_SZ', '/d', stableIcoPath, '/f']);
      if (_shell32) {
        try {
          const SHChangeNotify = _shell32.func(
            'void SHChangeNotify(int32 wEventId, int32 uFlags, void *dwItem1, void *dwItem2)'
          );
          SHChangeNotify(0x08000000, 0x0000, null, null);
        } catch (e) {  }
      }
      console.log('[main] AUMID IconUri updated to', isDark ? 'dark' : 'light', '->', stableIcoPath);
    } catch (e) {
      console.warn('[main] Failed to update AUMID IconUri:', e.message);
    }
  }

  _updateAumidIconIco(nativeTheme.shouldUseDarkColors);

  nativeTheme.on('updated', () => {
    _updateAumidIconIco(nativeTheme.shouldUseDarkColors);
  });
  }
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 托盘常驻时主窗可能只是被隐藏：这里统一走「唤起」而不是新建
    showMainWindow();
  });
}

let mainWindow = null;
let settings = null;
// true 以后 close 不再被拦成「收进托盘」，shutdown 也只跑一次
let _quitRequested = false;
const _probeLogTray = process.env.CARMINIUM_TRAY_PROBE === '1';
let library = null;
let player = null;
let coverServer = null;
let streamCache = null;
let bridge = null;
let smtc = null;
let discordRpc = null;
let thumbar = null;
let trayController = null;
let trackNotify = null;
let taskbarLyrics = null;
let wasapi = null;


function _getMainWindow() {
  return mainWindow;
}


function _setupMacApplicationMenu() {
  if (process.platform !== 'darwin') return;
  const template = [
    {
      label: 'Project Carminium',
      submenu: [
        { role: 'about', label: '关于 Project Carminium' },
        { type: 'separator' },
        {
          label: '设置…',
          accelerator: 'Cmd+,',
          click: () => showMainWindow('settings'),
        },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Project Carminium' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        {
          label: '退出 Project Carminium',
          accelerator: 'Cmd+Q',
          click: () => {
            _quitRequested = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '播放',
      submenu: [
        {
          label: '播放 / 暂停',
          accelerator: 'Cmd+P',
          click: () => {
            if (!player) return;
            if (player.isPlaying) player.pause();
            else player.play();
          },
        },
        {
          label: '上一首',
          accelerator: 'Cmd+Left',
          click: () => { if (player) player.prevTrack(); },
        },
        {
          label: '下一首',
          accelerator: 'Cmd+Right',
          click: () => { if (player) player.nextTrack(); },
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '进入全屏幕' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '关闭窗口' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function _updateMacDockMenu() {
  if (process.platform !== 'darwin' || !app.dock || !app.dock.setMenu) return;
  const track = player && player.currentTrack;
  const isPlaying = !!(player && player.isPlaying);
  const items = [];
  if (track && (track.title || track.artist)) {
    const label = track.artist ? `${track.title || '未知曲目'} — ${track.artist}` : track.title;
    items.push({ label, enabled: false });
    items.push({ type: 'separator' });
  }
  items.push(
    {
      label: isPlaying ? '暂停' : '播放',
      click: () => {
        if (!player) return;
        if (player.isPlaying) player.pause();
        else player.play();
      },
    },
    {
      label: '上一首',
      click: () => { if (player) player.prevTrack(); },
    },
    {
      label: '下一首',
      click: () => { if (player) player.nextTrack(); },
    }
  );
  try {
    app.dock.setMenu(Menu.buildFromTemplate(items));
  } catch {  }
}

// 统一唤起入口：托盘单击/双击、菜单里的「显示主界面」、单实例二次启动、macOS dock 都走这里。
// 窗口只是被隐藏（托盘常驻）时不能重建 —— 重建会丢掉渲染侧状态和播放界面。
function showMainWindow(page) {
  if (_shutdownDone) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    if (bridge) bridge.setMainWindow(mainWindow);
    if (smtc) smtc.setMainWindow(mainWindow);
    if (thumbar) thumbar.setWindow(mainWindow);
    if (trackNotify) trackNotify.setWindow(mainWindow);
    if (taskbarLyrics && taskbarLyrics.setMainWindow) taskbarLyrics.setMainWindow(mainWindow);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  if (page && bridge) {
    try { bridge._emit('tray_navigate', JSON.stringify({ page })); } catch {  }
  }
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showMainWindow();
    return;
  }
  if (mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }
  showMainWindow();
}


function _loadAppIcon(isDark) {
  const candidates = process.platform === 'darwin'
    ? (isDark
        ? ['icon-mac-dark.png', 'icon-mac.png', 'icon-dark.png', 'icon.png']
        : ['icon-mac.png', 'icon-mac-dark.png', 'icon.png', 'icon-dark.png'])
    : (isDark
        ? ['icon-dark.png', 'icon.png']
        : ['icon.png', 'icon-dark.png']);
  for (const name of candidates) {
    const iconPath = path.join(__dirname, '..', 'build', name);
    try {
      if (fs.existsSync(iconPath)) {
        const img = nativeImage.createFromPath(iconPath);
        if (!img.isEmpty()) return img;
      }
    } catch {  }
  }
  // 最后兜到多尺寸 ICO：再往回退一步就是 Electron 默认图（任务栏上的原子标）。
  for (const name of [isDark ? 'app-icon-dark.ico' : 'app-icon.ico', 'app-icon.ico']) {
    try {
      const icoPath = path.join(__dirname, '..', 'build', name);
      if (fs.existsSync(icoPath)) {
        const img = nativeImage.createFromPath(icoPath);
        if (!img.isEmpty()) return img;
      }
    } catch {  }
  }
  return null;
}

function createMainWindow() {
  const appIcon = _loadAppIcon(nativeTheme.shouldUseDarkColors);

  // 亚克力背景：材质 + 0 alpha 底色必须在创建时就给上，否则首帧会是一块不透明底，
  // 之后运行期再切（set_window_acrylic）也只会看到「材质开了但透不出来」。
  // 不支持的系统（非 Win11 22H2+）直接走原来的不透明窗口。
  const isMac = process.platform === 'darwin';
  const acrylicOn = WindowMaterial.isSupported() &&
    settings.get('acrylic_background', false) === true;

  const materialOpts = acrylicOn
    ? (isMac
        ? { backgroundColor: '#00000000', vibrancy: 'under-window', visualEffectState: 'followWindow' }
        : { backgroundColor: '#00000000', backgroundMaterial: 'acrylic' })
    : {};

  mainWindow = new BrowserWindow({
    width: 1152,
    height: 864,
    minWidth: 960,
    minHeight: 520,
    title: 'Project Carminium',
    icon: appIcon,
    show: false,
    autoHideMenuBar: true,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
      : { frame: false }),
    ...materialOpts,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  const indexPath = path.join(__dirname, '..', 'web', 'index.html');
  mainWindow.loadFile(indexPath);

  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    console.error('[main] 页面加载失败:', errorCode, errorDescription, validatedURL);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    _pushMaximizedState();
  });

  mainWindow.on('maximize', () => _pushMaximizedState());
  mainWindow.on('unmaximize', () => _pushMaximizedState());

  mainWindow.on('enter-full-screen', () => _pushFullscreenState(true));
  mainWindow.on('leave-full-screen', () => _pushFullscreenState(false));

  // 前台/后台只按变化通知一次：最小化会连着触发 blur + minimize，
  // 重复下发会让渲染侧多做一次状态对齐。
  // 🔴 这里不再「后台即挂起」（以前会 suspendDecoders、渲染侧还会冻结更新）：
  // 托盘常驻之后隐藏窗口是常态，一挂起进度/歌词/曲目信息就停在那一刻，
  // 回到前台再对齐也容易漏项。现在只通知，渲染侧照常运行。
  let lastVisibility = 'foreground';
  function pushVisibility(state) {
    if (lastVisibility === state) return;
    lastVisibility = state;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('bridge:event', 'app:visibility', state);
  }

  mainWindow.on('blur', () => pushVisibility('background'));
  mainWindow.on('focus', () => pushVisibility('foreground'));

  // 最小化/隐藏时窗口不一定失焦（被其他窗口盖住时也不失焦），
  // 这几条一起兜住，保证后台期间的状态变化能在回前台时被对齐。
  mainWindow.on('minimize', () => pushVisibility('background'));
  mainWindow.on('restore', () => pushVisibility('foreground'));
  mainWindow.on('hide', () => pushVisibility('background'));
  mainWindow.on('show', () => pushVisibility('foreground'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (bridge && bridge.isFloatingWindowUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: bridge.floatingWindowOptions() };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (child, details) => {
    if (bridge) bridge.adoptFloatingWindow(child, details);
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' && input.type === 'keyDown') {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow.webContents.openDevTools({ mode: 'detach' });
      }
    }
  });

  mainWindow.on('close', (e) => {
    if (_probeLogTray) console.log('[main] mainWindow close: quitRequested=', _quitRequested, 'trayEnabled=', !!(trayController && trayController.isEnabled()));
    // 托盘常驻：关闭按钮＝收进托盘，播放继续。真正的退出只从托盘菜单/系统退出走。
    if (_quitRequested) return;
    if (!trayController || !trayController.isEnabled()) return;
    e.preventDefault();
    trayController.hideToTray(mainWindow);
  });

  mainWindow.on('closed', () => {
    if (_probeLogTray) console.log('[main] mainWindow closed');
    mainWindow = null;
    if (process.platform === 'darwin' && !_quitRequested) {
      return;
    }
    if (bridge) bridge.close();
    // 任务栏歌词/小窗都是独立的 BrowserWindow，只要它们还活着
    // window-all-closed 就永远不会触发：主窗一关必须自己走退出流程，
    // 否则进程留在后台，歌词继续挂在任务栏上，而且再点图标会被单实例锁吞掉。
    shutdown();
    app.quit();
  });

  return mainWindow;
}


function _pushMaximizedState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const isMaximized = mainWindow.isMaximized();
    mainWindow.webContents.executeJavaScript(
      'window.__updateMaximizedState && window.__updateMaximizedState(' + isMaximized + ')'
    ).catch(() => {  });
  }
}

function _pushFullscreenState(isFullscreen) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.executeJavaScript(
      'window.__updateFullscreenState && window.__updateFullscreenState(' + isFullscreen + ')'
    ).catch(() => {  });
  }
}


function restorePlaybackState() {
  const state = settings.get('playback_state', {});
  if (!state || !state.track_id) return;

  const trackId = state.track_id;
  const positionMs = parseInt(state.position_ms, 10) || 0;
  const wasPlaying = !!state.was_playing;

  const track = library.getTrack(trackId);
  if (!track) return;

  if (track.source !== 'subsonic' && track.path) {
    if (!fs.existsSync(track.path)) return;
  }

  player.restoreState(track, positionMs, wasPlaying);
}

function savePlaybackState() {
  if (!player) return;
  const state = player.getPersistentState();
  if (state && state.track_id) {
    settings.set('playback_state', state);
  }
}


async function initializeApp() {
  try {
    const memMgr = getMemoryManager();
    memMgr.setOptimizationLevel(_memOptLevel);
    memMgr.start();

    const { AppSettings } = require('./settings');
    const { MusicLibrary } = require('./library');
    const { MusicPlayer } = require('./player');
    const { CoverHTTPServer } = require('./cover-server');
    const { StreamCache } = require('./stream_cache');
    const { resolveCacheDir } = require('./cache_dir');
    const { Bridge } = require('./bridge');
    const { SmtcController } = require('./smtc');
    const { DiscordRpcController } = require('./discord_rpc');
    const { ThumbarController } = require('./thumbar');
    const { TrackNotifyController } = require('./track_notify');
    const { TaskbarLyricsController } = require('./taskbar_lyrics');

    let NativeRenderer = null;
    try {
      ({ NativeRenderer } = require('./wasapi'));
    } catch (e) {
      console.warn('[main] Native audio module not available:', e.message);
    }

    settings = new AppSettings();
    library = new MusicLibrary(settings);

    library.backfillMetadata()
      .then((n) => { if (n > 0 && bridge) bridge._emitLibraryUpdated(); })
      .catch(e => console.warn('[main] metadata backfill failed:', e.message));

    try {
      wasapi = NativeRenderer ? new NativeRenderer() : null;
    } catch (e) {
      console.warn('[main] Native renderer not available:', e.message);
      wasapi = null;
    }

    player = new MusicPlayer(settings, library, wasapi);
    streamCache = new StreamCache(settings, resolveCacheDir(settings));
    coverServer = new CoverHTTPServer(library, streamCache);
    await coverServer.start();

    player.setMediaBaseUrl(coverServer.baseUrl);

    const vol = settings.get('volume', 80);
    player.setVolume(parseInt(vol, 10) || 80);

    bridge = new Bridge(library, player, settings, coverServer, wasapi);
    bridge.registerIpcHandlers();

    smtc = new SmtcController(player, library, settings);
    smtc.setBridge(bridge);

    thumbar = new ThumbarController(player, settings);
    thumbar.setBridge(bridge);

    trackNotify = new TrackNotifyController(player, library, settings, bridge);
    trackNotify.setBridge(bridge);

    taskbarLyrics = new TaskbarLyricsController(player, library, settings);
    taskbarLyrics.setBridge(bridge);
    taskbarLyrics.start();

    discordRpc = new DiscordRpcController(player, settings);
    discordRpc.setBridge(bridge);
    discordRpc.start();

    createMainWindow();
    bridge.setMainWindow(mainWindow);
    smtc.setMainWindow(mainWindow);
    if (thumbar) thumbar.setWindow(mainWindow);
    if (trackNotify) trackNotify.setWindow(mainWindow);
    if (taskbarLyrics) taskbarLyrics.setMainWindow(mainWindow);

    // 托盘常驻：窗口关闭后进程继续跑，播放不中断。
    // 菜单自身是自绘的 M3E 面板（electron/tray.js + web/tray_menu.*）。
    const { TrayController } = require('./tray');
    trayController = new TrayController(player, settings, {
      getWindow: () => mainWindow,
      showMain: (page) => showMainWindow(page),
      toggleMain: () => toggleMainWindow(),
      quit: () => {
        _quitRequested = true;
        shutdown();
        app.quit();
      },
      coverBase: () => (coverServer ? coverServer.baseUrl : ''),
    });
    trayController.setBridge(bridge);
    trayController.start();

    // 取色主题（跟随封面）由渲染进程推过来：托盘菜单要用同一套 --md-* 令牌
    try {
      const { ipcMain } = require('electron');
      ipcMain.on('theme_palette', (_e, json) => {
        if (!trayController) return;
        let data = null;
        try { data = JSON.parse(json); } catch { return; }
        trayController.setPalette(data);
      });
    } catch (e) {
      console.warn('[main] 主题调色板通道注册失败:', e.message);
    }

    {
      const APP_TITLE = 'Project Carminium';
      let _titleTimer = null;

      function _formatTime(ms) {
        const totalSec = Math.floor((ms || 0) / 1000);
        const h = Math.floor(totalSec / 3600);
        const m = Math.floor((totalSec % 3600) / 60);
        const s = totalSec % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${m}:${String(s).padStart(2, '0')}`;
      }

      function _updateWindowTitle() {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const track = player.currentTrack;
        if (!track || player.state === 'stopped') {
          mainWindow.setTitle(APP_TITLE);
          return;
        }
        const title = track.title || '';
        const artist = track.artist || track.album_artist || '';
        let songInfo = title;
        if (artist) songInfo = `${title} - ${artist}`;
        if (process.platform === 'darwin') {
          mainWindow.setTitle(`${songInfo} | ${APP_TITLE}`);
          return;
        }
        const pos = _formatTime(player.position);
        mainWindow.setTitle(`${pos} ${songInfo} | ${APP_TITLE}`);
      }

      player.on('track_changed', _updateWindowTitle);
      player.on('state_changed', _updateWindowTitle);
      if (process.platform !== 'darwin') {
        player.on('position_changed', () => {
          if (_titleTimer) return;
          _titleTimer = setTimeout(() => {
            _titleTimer = null;
            _updateWindowTitle();
          }, 1000);
        });
      }
    }

    if (process.platform === 'darwin') {
      _setupMacApplicationMenu();
      _updateMacDockMenu();
      player.on('track_changed', _updateMacDockMenu);
      player.on('state_changed', _updateMacDockMenu);
      const dockIcon = _loadAppIcon(nativeTheme.shouldUseDarkColors);
      if (dockIcon && app.dock && app.dock.setIcon) {
        try { app.dock.setIcon(dockIcon); } catch {  }
      }
    }

    nativeTheme.on('updated', () => {
      const icon = _loadAppIcon(nativeTheme.shouldUseDarkColors);
      if (!icon) return;
      if (process.platform === 'darwin') {
        if (app.dock && app.dock.setIcon) {
          try { app.dock.setIcon(icon); } catch {  }
        }
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setIcon(icon);
      }
    });

    bridge.startAutoRefresh();

    bridge.once('renderer-ready', () => {
      try {
        player.emit('audio_control', JSON.stringify({
          action: 'set_output_sink',
          nullSink: player.isExclusive,
        }));
      } catch {  }
      restorePlaybackState();
    });
  } catch (err) {
    console.error('[main] 初始化失败:', err);
    try { dialog.showErrorBox('Carminium 启动失败', String(err && err.stack || err)); } catch {  }
    app.quit();
  }
}


// before-quit / window-all-closed / 主窗 closed 都会走到这里，只允许执行一次：
// 第二次进来时 player/library 已经 close，重复收尾会抛错。
let _shutdownDone = false;

function shutdown() {
  if (_shutdownDone) return;
  _shutdownDone = true;
  try {
    const { getInstance: getMemoryManager } = require('./memory_manager');
    getMemoryManager().stop();
  } catch {  }
  // 先拆附加窗口再停播放：任务栏歌词/缩略图都挂在 player 事件上，
  // 反过来会先被 stop 的 state_changed 推一次状态。
  try {
    if (taskbarLyrics) taskbarLyrics.dispose();
  } catch {  }
  // 托盘先拆：它的菜单窗口和 player 事件都还挂着，晚拆会往已关闭的窗口推状态
  try {
    if (trayController) trayController.dispose();
  } catch {  }
  try {
    if (thumbar) thumbar.dispose();
  } catch {  }
  try {
    if (trackNotify) trackNotify.dispose();
  } catch {  }
  try {
    if (player) player.stop();
  } catch {  }
  savePlaybackState();
  try {
    if (discordRpc) discordRpc.stop();
  } catch {  }
  try {
    if (bridge) bridge.close();
  } catch {  }
  try {
    if (coverServer) coverServer.stop();
  } catch {  }
  try {
    if (streamCache) streamCache.close();
  } catch {  }
  try {
    if (library) library.close();
  } catch {  }
  try {
    if (player) player.close();
  } catch {  }
  if (process.platform === 'win32') {
    try {
      const { execFileSync: _regExec } = require('child_process');
      const exePath = process.execPath;
      if (exePath && exePath.toLowerCase().includes('electron')) {
        const ifeoKey = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\' + exePath.replace(/\\/g, '\\');
        _regExec('reg', ['DELETE', ifeoKey, '/v', 'AppUserModelId', '/f'], {
          stdio: 'ignore', windowsHide: true,
        }).catch(() => {});
      }
    } catch {  }
  }
}


app.whenReady().then(async () => {
  // Portable builds unpack into a temp dir that another instance's NSIS
  // wrapper may delete. Mirror the decoder binaries into userData early so
  // playback survives that wipe. Fire-and-forget, never blocks startup.
  try { require('./bin_mirror').ensureMirror(); } catch { /* best effort */ }
  await initializeApp();
});

app.on('window-all-closed', () => {
  if (_probeLogTray) console.log('[main] window-all-closed');
  if (process.platform !== 'darwin') {
    shutdown();
    app.quit();
  }
});

app.on('before-quit', () => {
  if (_probeLogTray) console.log('[main] before-quit');
  // 用户/系统要求退出：此后 close 不再被托盘拦截
  _quitRequested = true;
  shutdown();
});

app.on('activate', () => {
  showMainWindow();
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (event, url) => {
    const parsed = new URL(url);
    const allowed = parsed.protocol === 'file:';
    if (!allowed) event.preventDefault();
  });
});

global.__bootDone = true;
