'use strict';

// ── 窗口半透明材质（Windows 11 22H2+ Acrylic / macOS Vibrancy）──────────
// 材质由系统合成器画在窗口内容「之下」，所以两件事必须成对：
//   1. Windows: setBackgroundMaterial('acrylic' | 'none')；macOS: setVibrancy('under-window' | null)
//   2. 窗口底色带 alpha（#00000000 / 回到不透明色）
// 只做 1 不做 2，网页再透明也只能露出窗口自己的底色——这是最常见的「开了没效果」。
// 网页侧（web/style.css 的 html.acrylic-window）只负责让出底色并铺 Tinted 层。
//
// 注：这里刻意不启用 BrowserWindow 的 transparent: true —— 那个走的是逐像素 alpha
// 的另一条路，代价是不可靠的最大化/缩放行为；系统材质只靠「材质 + 0 alpha 底色」。

const MIN_BUILD = 22621;   // Windows 11 22H2 起才有 DWMWA_SYSTEMBACKDROP_TYPE

function isSupported() {
  if (process.platform === 'darwin') return true;
  if (process.platform !== 'win32') return false;
  try {
    // process.getSystemVersion() 形如 '10.0.22621'
    const parts = String(process.getSystemVersion() || '').split('.');
    const build = parseInt(parts[2], 10);
    return Number.isFinite(build) && build >= MIN_BUILD;
  } catch {
    return false;
  }
}

// on=true 时把窗口底色改成全透明让材质透出来；on=false 时回填 fallbackColor，
// 否则关闭材质的那一瞬间窗口会短暂露出桌面。
function apply(win, on, fallbackColor) {
  if (!win || win.isDestroyed()) return false;
  if (!isSupported()) return false;
  const active = !!on;
  try {
    if (process.platform === 'darwin') {
      win.setVibrancy(active ? 'under-window' : null);
    } else {
      win.setBackgroundMaterial(active ? 'acrylic' : 'none');
    }
    win.setBackgroundColor(active ? '#00000000' : (fallbackColor || '#111318'));
  } catch (e) {
    console.warn('[window-material] 应用窗口材质失败:', e && e.message);
    return false;
  }
  return active;
}

module.exports = { isSupported, apply, MIN_BUILD };
