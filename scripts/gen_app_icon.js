'use strict';

// 生成 build/app-icon.ico —— 真正合法的多尺寸 ICO。
//
// 为什么需要它：Windows 任务栏/开始菜单在「便携版」下拿不到进程 exe 的稳定路径
// （execPath 在 %TEMP% 里），只能靠 AUMID 注册表里的 IconResource / IconUri 指向一个
// 落在固定位置的 .ico。原先 main.js 里的 `_generateIcoFromPngSync` 把一张 1073×1073 的
// PNG 直接塞进 ICO，头里却写着 256×256 —— 结构非法，资源管理器/任务栏拿不到图，
// 最后回落成 Electron 默认图标。
//
// 这里按尺寸拆开：≤64 用 BMP（DIB）条目（兼容性最好），128/256 用 PNG 条目（体积小）。
// 用法：npm run gen:icon

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const SOURCES = [
  { src: path.join(ROOT, 'build', 'icon.png'), out: path.join(ROOT, 'build', 'app-icon.ico') },
  { src: path.join(ROOT, 'build', 'icon-dark.png'), out: path.join(ROOT, 'build', 'app-icon-dark.ico') },
];

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_SIZES = new Set([128, 256]);

function dibFromRgba(rgba, size) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);           // biSize
  header.writeInt32LE(size, 4);          // biWidth
  header.writeInt32LE(size * 2, 8);      // biHeight = XOR + AND
  header.writeUInt16LE(1, 12);           // biPlanes
  header.writeUInt16LE(32, 14);          // biBitCount
  header.writeUInt32LE(0, 16);           // biCompression = BI_RGB
  header.writeUInt32LE(size * size * 4, 20);

  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;         // DIB 自下而上
    for (let x = 0; x < size; x++) {
      const s = (srcRow * size + x) * 4;
      const d = (y * size + x) * 4;
      xor[d] = rgba[s + 2];
      xor[d + 1] = rgba[s + 1];
      xor[d + 2] = rgba[s];
      xor[d + 3] = rgba[s + 3];
    }
  }

  const maskRowBytes = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRowBytes * size);
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const alpha = rgba[(srcRow * size + x) * 4 + 3];
      if (alpha === 0) {
        const byteIdx = y * maskRowBytes + (x >> 3);
        mask[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, xor, mask]);
}

async function buildIco(src, out) {
  if (!fs.existsSync(src)) throw new Error(`source icon not found: ${src}`);

  const entries = [];
  for (const size of SIZES) {
    const resized = sharp(src).resize(size, size, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
      kernel: 'lanczos3',
    });
    const payload = PNG_SIZES.has(size)
      ? await resized.png({ compressionLevel: 9 }).toBuffer()
      : dibFromRgba(await resized.ensureAlpha().raw().toBuffer(), size);
    entries.push({ size, payload });
  }

  const dirBytes = 6 + entries.length * 16;
  let offset = dirBytes;
  const dir = Buffer.alloc(dirBytes);
  dir.writeUInt16LE(0, 0);              // reserved
  dir.writeUInt16LE(1, 2);              // type = icon
  dir.writeUInt16LE(entries.length, 4);

  entries.forEach((entry, i) => {
    const o = 6 + i * 16;
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o + 1);
    dir.writeUInt8(0, o + 2);           // color count
    dir.writeUInt8(0, o + 3);           // reserved
    dir.writeUInt16LE(1, o + 4);        // planes
    dir.writeUInt16LE(32, o + 6);       // bit count
    dir.writeUInt32LE(entry.payload.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += entry.payload.length;
  });

  fs.writeFileSync(out, Buffer.concat([dir, ...entries.map((e) => e.payload)]));
  console.log(
    `[gen:icon] ${path.relative(ROOT, out)}  ${entries.length} entries  ${fs.statSync(out).size} bytes`
  );
}

async function main() {
  for (const { src, out } of SOURCES) await buildIco(src, out);
  console.log('[gen:icon] sizes: ' + SIZES.join(', '));
}

main().catch((e) => {
  console.error('[gen:icon] failed:', e.message);
  process.exit(1);
});
