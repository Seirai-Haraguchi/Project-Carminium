'use strict';

/**
 * 歌词文本解析（任务栏歌词 / 桌面歌词共用）。
 *
 * 输出结构：{ time, end, text, words, translation?, translationWords? }[]
 * - words: [{ start, end, text }] 词级时间，用于逐字高亮；无词级标签时为 null。
 * - 同一时间戳（±30ms）的多行按惯例依次是原文 / 翻译。
 *
 * ⚠️ 这是主进程侧唯一实现：改解析规则请改这里，不要在两个 controller 里各写一份。
 */

const LRC_TIME_REGEX = /\[(\d{2}):(\d{2})(?:[.:](\d{2,3}))?\]/g;
const WORD_TIME_REGEX = /<(\d{2}):(\d{2})[.:](\d{2,3})>([^<]*)/g;
const LEADING_TAG_REGEX = /^\[(?:s:([^\]]*)|bg)\]\s*/;

const CLUSTER_MS = 30;
const FALLBACK_LINE_MS = 6000;

function _timeOf(mm, ss, frac) {
  let ms = 0;
  if (frac !== undefined) {
    ms = parseInt(frac, 10);
    if (frac.length === 2) ms *= 10;
  }
  return parseInt(mm, 10) * 60000 + parseInt(ss, 10) * 1000 + ms;
}

function _parseWords(rawText, lineTime) {
  const words = [];
  let m;
  let firstIndex = -1;
  WORD_TIME_REGEX.lastIndex = 0;
  while ((m = WORD_TIME_REGEX.exec(rawText)) !== null) {
    if (firstIndex < 0) firstIndex = m.index;
    words.push({ start: _timeOf(m[1], m[2], m[3]), text: m[4] });
  }
  if (words.length === 0) return { text: rawText, words: null };

  // 首个时间标签之前的文字没有自己的时间点，归到行首。
  const leading = firstIndex > 0 ? rawText.slice(0, firstIndex) : '';
  if (leading.trim()) {
    words.unshift({ start: Number(lineTime) || 0, text: leading });
  }

  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1];
    words[i].end = next ? next.start : null;
  }
  const last = words[words.length - 1];
  if (last.end === null) last.end = last.start;
  if (!last.text && words.length > 1) {
    words[words.length - 2].end = last.start;
    words.pop();
  }
  const text = words.map((w) => w.text).join('');
  return { text, words };
}

/**
 * 解析歌词为行结构。
 * @param {string} lrcText
 * @returns {Array<{time:number,end:number,text:string,words:Array|null,translation?:string,translationWords?:Array}>}
 */
function parseLyricLines(lrcText) {
  if (!lrcText) return [];
  const entries = [];

  for (const raw of String(lrcText).split('\n')) {
    const line = raw.trim();
    if (!line) continue;

    const times = [];
    let lastIdx = 0;
    let m;
    LRC_TIME_REGEX.lastIndex = 0;
    while ((m = LRC_TIME_REGEX.exec(line)) !== null) {
      times.push(_timeOf(m[1], m[2], m[3]));
      lastIdx = m.index + m[0].length;
    }
    if (times.length === 0) continue;

    let body = line.slice(lastIdx).trim();
    let isBg = false;
    let tag;
    LEADING_TAG_REGEX.lastIndex = 0;
    while ((tag = LEADING_TAG_REGEX.exec(body)) !== null) {
      if (tag[0].charAt(1) === 'b') isBg = true;
      body = body.slice(tag[0].length);
    }

    const parsed = _parseWords(body, times[0]);
    if (!parsed.text) continue;

    for (const t of times) {
      entries.push({ time: t, text: parsed.text, words: parsed.words, isBg });
    }
  }

  entries.sort((a, b) => a.time - b.time);

  const lines = [];
  let k = 0;
  while (k < entries.length) {
    const cluster = [entries[k]];
    let j = k + 1;
    while (j < entries.length && Math.abs(entries[j].time - entries[k].time) <= CLUSTER_MS) {
      cluster.push(entries[j]);
      j++;
    }
    const normal = cluster.filter((e) => !e.isBg);
    const pool = normal.length > 0 ? normal : cluster;
    const head = pool[0];
    const item = { time: head.time, text: head.text, words: head.words };
    if (pool.length >= 2) {
      item.translation = pool[1].text;
      item.translationWords = pool[1].words;
    }
    lines.push(item);
    k = j;
  }

  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    lines[i].end = next ? next.time : lines[i].time + FALLBACK_LINE_MS;
  }
  return lines;
}

/**
 * 组装当前要显示的两行（主行 + 副行）。
 * 副行优先翻译，没有翻译就取下一句；无歌词时退回「歌名 / 艺术家」。
 * @param {Array} lines parseLyricLines 的结果
 * @param {number} lineIdx 当前行下标（-1 表示还没到第一句）
 * @param {object|null} track
 * @param {{doubleLine:boolean, showTranslation:boolean}} opts
 */
function buildLineItems(lines, lineIdx, track, opts) {
  const doubleLine = !!(opts && opts.doubleLine);
  const showTranslation = !(opts && opts.showTranslation === false);
  const items = [];

  if (track && lines.length > 0 && lineIdx >= 0 && lineIdx < lines.length) {
    const line = lines[lineIdx];
    items.push({
      role: 'primary',
      kind: 'line',
      text: line.text,
      words: line.words || null,
      start: line.time,
      end: line.end,
    });

    if (doubleLine) {
      const trans = showTranslation ? line.translation : '';
      if (trans) {
        items.push({
          role: 'secondary',
          // 渲染侧要按「翻译」与「下一句」用不同的色角色（主窗里两者也不同色）。
          kind: 'translation',
          text: trans,
          words: null,
          start: line.time,
          end: line.end,
        });
      } else {
        const next = lines[lineIdx + 1];
        if (next) {
          items.push({
            role: 'secondary',
            kind: 'next',
            text: next.text,
            words: null,
            start: next.time,
            end: next.end,
          });
        }
      }
    }
    return items;
  }

  if (!track) return items;

  items.push({ role: 'primary', kind: 'meta', text: String(track.title || ''), words: null, start: 0, end: 0 });
  if (doubleLine) {
    items.push({
      role: 'secondary',
      kind: 'meta',
      text: String(track.artist || track.album_artist || ''),
      words: null,
      start: 0,
      end: 0,
    });
  }
  return items;
}

module.exports = { parseLyricLines, buildLineItems };
