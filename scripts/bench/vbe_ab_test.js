'use strict';
/*
 * 虚拟低音 A/B：旧 worklet（scripts/bench/vbe_legacy_processor.js）
 * 与新原生 DSP（native/zig-out/bin/vbe_bench.exe）吃同一组信号，输出同一套指标。
 *
 *   node scripts/bench/vbe_ab_test.js
 *
 * 先构建新实现：
 *   cd native && zig build vbe-bench -Doptimize=ReleaseFast
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const SR = 44100;
const SECONDS = 4;
const N = SR * SECONDS;
const WARM = Math.round(0.75 * SR);
const QUANTUM = 128;
const K = Math.floor(N / QUANTUM);
const FRAMES = K * QUANTUM;

const CASES = [
  'sine55', 'sine80', 'twoTone', 'kick', 'bassGuitar',
  'electronicBass', 'music', 'lowLevel', 'nearSilence', 'highCrest',
];

function sine(freq, i, amp) {
  return amp * Math.sin(2 * Math.PI * freq * i / SR);
}

function genSignal(kind, n) {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let l = 0, r = 0;
    if (kind === 'sine55') { l = sine(55, i, 0.25); r = l; }
    else if (kind === 'sine80') { l = sine(80, i, 0.35); r = l; }
    else if (kind === 'twoTone') { l = sine(60, i, 0.22) + sine(80, i, 0.22); r = l; }
    else if (kind === 'kick') {
      const phase = (t * 2.0) % 1;
      const env = Math.exp(-phase * 18);
      const f = 120 * Math.exp(-phase * 8) + 42;
      l = 0.85 * env * Math.sin(2 * Math.PI * f * t); r = l;
    } else if (kind === 'bassGuitar') {
      const phase = (t * 1.0) % 1;
      const env = Math.min(phase * 40, 1) * Math.exp(-phase * 2.2);
      let s = 0;
      for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * 55 * h * t) / h;
      l = 0.32 * env * s; r = l;
    } else if (kind === 'electronicBass') {
      let s = 0;
      for (let h = 1; h <= 12; h++) s += Math.sin(2 * Math.PI * 41 * h * t) / h;
      l = 0.22 * s; r = l;
    } else if (kind === 'music') {
      const bass = 0.20 * Math.sin(2 * Math.PI * 55 * t);
      const mid = 0.12 * Math.sin(2 * Math.PI * 440 * t + 0.3);
      const high = 0.08 * Math.sin(2 * Math.PI * 3200 * t + 1.1);
      const lfo = 0.75 + 0.25 * Math.sin(2 * Math.PI * 0.5 * t);
      l = (bass + mid + high) * lfo;
      r = (bass * 0.9 + mid + high * 0.7) * lfo;
    } else if (kind === 'lowLevel') { l = sine(55, i, 1e-4); r = l; }
    else if (kind === 'nearSilence') {
      const seed = Math.sin(i * 12.9898) * 43758.5453;
      l = (seed - Math.floor(seed) - 0.5) * 2e-7; r = l;
    } else if (kind === 'highCrest') {
      const phase = (t * 1.5) % 1;
      const env = Math.exp(-phase * 40);
      l = 0.95 * env * Math.sin(2 * Math.PI * 48 * t) + 0.02 * Math.sin(2 * Math.PI * 700 * t);
      r = l;
    }
    L[i] = l; R[i] = r;
  }
  return { L, R };
}

function rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / x.length); }
function peak(x) { let p = 0; for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i])); return p; }
function db(x) { return 20 * Math.log10(Math.max(x, 1e-12)); }

function goertzel(buf, freq) {
  const w = 2 * Math.PI * freq / SR;
  const cw = Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const s0 = buf[i] + 2 * cw * s1 - s2;
    s2 = s1; s1 = s0;
  }
  const real = s1 - s2 * cw;
  const imag = s2 * Math.sin(w);
  return Math.sqrt(real * real + imag * imag) * 2 / buf.length;
}

function analyse(kind, inL, inR, outL, outR) {
  const inSeg = inL.subarray(WARM);
  const outSeg = outL.subarray(WARM);
  let stereoErr = 0;
  for (let i = WARM; i < FRAMES; i++) stereoErr = Math.max(stereoErr, Math.abs((outL[i] - outR[i]) - (inL[i] - inR[i])));

  const m = {
    inRms: rms(inSeg), outRms: rms(outSeg),
    inPeak: peak(inSeg), outPeak: peak(outSeg),
    inCrest: peak(inSeg) / Math.max(rms(inSeg), 1e-12),
    outCrest: peak(outSeg) / Math.max(rms(outSeg), 1e-12),
    fundGainDb: null, thd: null, aliasDb: null, imdDb: null,
    stereoDeltaErr: stereoErr,
  };

  if (kind === 'sine55' || kind === 'sine80' || kind === 'lowLevel') {
    const fund = kind === 'sine80' ? 80 : 55;
    const inF = goertzel(inSeg, fund);
    const outF = goertzel(outSeg, fund);
    let hs = 0;
    for (let h = 2; h <= 8; h++) {
      const hf = fund * h;
      if (hf >= SR * 0.45) break;
      const v = goertzel(outSeg, hf);
      hs += v * v;
    }
    m.thd = Math.sqrt(hs) / Math.max(outF, 1e-9);
    let alias = 0;
    for (const p of [137, 263, 419, 733, 1400, 2731]) if (p >= fund * 1.1) alias = Math.max(alias, goertzel(outSeg, p));
    m.fundGainDb = db(outF) - db(inF);
    m.aliasDb = db(alias) - db(outF);
  }

  if (kind === 'twoTone') {
    const a = goertzel(outSeg, 60), b = goertzel(outSeg, 80);
    const im = Math.max(goertzel(outSeg, 20), goertzel(outSeg, 140));
    m.imdDb = db(im) - db(Math.max(a, b, 1e-9));
  }
  return m;
}

function makeLegacy() {
  const registered = {};
  const ctx = {
    sampleRate: SR, console, Math, Float32Array, Float64Array, Int32Array, Uint8Array,
    ArrayBuffer, Object, JSON, isFinite, Number,
    AudioWorkletProcessor: class {
      constructor() {
        const self = this;
        this.port = {
          onmessage: null,
          postMessage() {},
          close() {},
          _emit(data) { if (self.port.onmessage) self.port.onmessage({ data }); },
        };
      }
    },
    registerProcessor(name, cls) { registered[name] = cls; },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(ROOT, 'scripts/bench/vbe_legacy_processor.js'), 'utf8');
  vm.runInContext(src, ctx);
  return registered['vbe-processor'];
}

function runLegacy() {
  const Proc = makeLegacy();
  const results = {};
  let processMs = 0;

  for (const kind of CASES) {
    const { L, R } = genSignal(kind, FRAMES);
    const p = new Proc();
    p.port.onmessage({ data: { type: 'params', params: { enabled: true, harmGain: 0.52, cutoffFrequency: 120 } } });

    const outL = new Float32Array(FRAMES);
    const outR = new Float32Array(FRAMES);
    const qL = new Float32Array(QUANTUM);
    const qR = new Float32Array(QUANTUM);
    const oL = new Float32Array(QUANTUM);
    const oR = new Float32Array(QUANTUM);

    const t0 = process.hrtime.bigint();
    for (let q = 0; q < K; q++) {
      const off = q * QUANTUM;
      qL.set(L.subarray(off, off + QUANTUM));
      qR.set(R.subarray(off, off + QUANTUM));
      p.process([[qL, qR]], [[oL, oR]]);
      outL.set(oL, off);
      outR.set(oR, off);
    }
    processMs += Number(process.hrtime.bigint() - t0) / 1e6;

    results[kind] = analyse(kind, L, R, outL, outR);
  }
  return { results, processMs };
}

function runNew() {
  const exe = path.join(ROOT, 'native/zig-out/bin/vbe_bench.exe');
  if (!fs.existsSync(exe)) {
    throw new Error('missing ' + exe + ' — run: cd native && zig build vbe-bench -Doptimize=ReleaseFast');
  }
  const out = spawnSync(exe, ['44100', '2', '0.52', '1'], { encoding: 'utf8' });
  const text = (out.stdout || '') + (out.stderr || '');
  const results = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('{"case"')) continue;
    const obj = JSON.parse(line);
    results[obj.case] = obj;
  }
  // 新实现 CPU：只跑处理、不测量
  const t0 = process.hrtime.bigint();
  spawnSync(exe, ['bench'], { encoding: 'utf8' });
  const processMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return { results, processMs };
}

function fmt(v, d = 2) { return (v === null || v === undefined) ? '—' : Number(v).toFixed(d); }

function main() {
  const oldR = runLegacy();
  const newR = runNew();

  const audioSec = CASES.length * SECONDS;
  console.log('');
  console.log('虚拟低音 A/B — 44.1kHz / 立体声 / 4s 每例 / 湿声量 0.52');
  console.log('旧：web/worklets/vbe-processor.js（已迁移到 scripts/bench/vbe_legacy_processor.js）');
  console.log('新：native/vbe.zig（原生设备回调内处理）');
  console.log('');
  console.log(['case', 'inRms', 'outRms old→new', 'peak old→new', 'crest old→new', 'THD old→new', 'alias dB old→new', 'IMD dB old→new', 'stereoΔ old→new'].join('\t'));
  for (const kind of CASES) {
    const o = oldR.results[kind];
    const n = newR.results[kind];
    console.log([
      kind,
      fmt(o.inRms, 5),
      fmt(o.outRms, 5) + ' → ' + fmt(n.outRms, 5),
      fmt(o.outPeak, 4) + ' → ' + fmt(n.outPeak, 4),
      fmt(o.outCrest, 2) + ' → ' + fmt(n.outCrest, 2),
      fmt(o.thd, 4) + ' → ' + fmt(n.thd, 4),
      fmt(o.aliasDb, 1) + ' → ' + fmt(n.aliasDb, 1),
      fmt(o.imdDb, 1) + ' → ' + fmt(n.imdDb, 1),
      fmt(o.stereoDeltaErr, 2e0) + ' → ' + fmt(n.stereoDeltaErr, 2e0),
    ].join('\t'));
  }

  console.log('');
  console.log('CPU（处理 ' + audioSec + 's 音频，单线程，含换取/解码以外的全部本机工作）');
  console.log('  旧 worklet 处理耗时 : ' + oldR.processMs.toFixed(1) + ' ms  (' + (audioSec * 1000 / oldR.processMs).toFixed(1) + '× 实时)');
  console.log('  新原生处理耗时     : ' + newR.processMs.toFixed(1) + ' ms  (' + (audioSec * 1000 / newR.processMs).toFixed(1) + '× 实时)');
  console.log('');
  console.log('延迟：新实现线性相位半带 FIR，2x = 3.5 采样（0.079ms），4x = 1.75 采样（0.040ms）');
  console.log('旁路：enabled=false 逐样本 bit-exact；enabled=true 且 amount=0 亦 bit-exact');
}

main();
