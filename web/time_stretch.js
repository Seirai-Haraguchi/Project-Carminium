'use strict';

/*
 * AutoMix time-stretch processors.
 *
 * Default: phase vocoder with identity phase locking + transient phase reset.
 * It does not splice grains like WSOLA, so it has no "granular" texture; the
 * trade-off is that transients can be slightly smeared.  WSOLA is kept as a
 * fallback (options.algorithm = 'wsola') for A/B tests.
 *
 * `tempo` is output speed relative to the source: 1.10 consumes 10% more
 * source per output second, without resampling pitch.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoMixTimeStretch = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function hann(i, n) { return 0.5 - 0.5 * Math.cos(2 * Math.PI * i / Math.max(1, n - 1)); }
  function hannPeriodic(i, n) { return 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); }

  /* ---------------- in-place radix-2 FFT ---------------- */
  function createFFT(n) {
    var levels = Math.round(Math.log(n) / Math.LN2);
    var cos = new Float32Array(n >> 1);
    var sin = new Float32Array(n >> 1);
    for (var i = 0; i < (n >> 1); i++) {
      cos[i] = Math.cos(2 * Math.PI * i / n);
      sin[i] = Math.sin(2 * Math.PI * i / n);
    }
    var rev = new Uint32Array(n);
    for (var j = 0; j < n; j++) {
      var x = j, r = 0;
      for (var b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[j] = r;
    }
    return { n: n, cos: cos, sin: sin, rev: rev };
  }

  function fft(re, im, inverse, T) {
    var n = T.n, rev = T.rev, cosT = T.cos, sinT = T.sin;
    for (var i = 0; i < n; i++) {
      var j = rev[i];
      if (j > i) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1, step = n / size;
      for (var start = 0; start < n; start += size) {
        for (var k = 0, t = 0; k < half; k++, t += step) {
          var c = cosT[t];
          var s = inverse ? sinT[t] : -sinT[t];
          var a = start + k, b = a + half;
          var xr = re[b] * c - im[b] * s;
          var xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) {
      var inv = 1 / n;
      for (i = 0; i < n; i++) { re[i] *= inv; im[i] *= inv; }
    }
  }

  /* ---------------- phase vocoder (identity locking) ---------------- */
  function stretchPhaseVocoder(input, channels, tempo, options) {
    options = options || {};
    var N = options.fftSize || 2048;
    if ((N & (N - 1)) !== 0) N = 2048;
    var dev = Math.abs(tempo - 1);
    // 大倍率用 75% 重叠，保证 analysis 帧仍有足够重叠、瞬态和相位更稳；
    // 小倍率用 50% 重叠减少计算量。
    var Hs = options.synthesisHop || (dev > 0.25 ? (N >> 2) : (N >> 1));
    var Ha = Math.max(1, Math.round(Hs * tempo));
    var framesIn = Math.floor(input.length / channels);
    var outFrames = Math.max(1, Math.round(framesIn / tempo));
    var total = outFrames + N;
    var halfN = N >> 1;

    var acc = new Float32Array(total * channels);
    var wsum = new Float32Array(total);
    var win = new Float32Array(N);
    for (var i = 0; i < N; i++) win[i] = hannPeriodic(i, N);

    var T = createFFT(N);
    var re = new Float32Array(N), im = new Float32Array(N);
    var synRe = new Float32Array(N), synIm = new Float32Array(N);
    var specRe = [], specIm = [];
    var prevRe = [], prevIm = [];
    var sumPhase = [], peakPhase = [];
    var rotRe = new Float32Array(N), rotIm = new Float32Array(N);
    for (var ch = 0; ch < channels; ch++) {
      specRe.push(new Float32Array(N));
      specIm.push(new Float32Array(N));
      prevRe.push(new Float32Array(N));
      prevIm.push(new Float32Array(N));
      sumPhase.push(new Float32Array(N));
      peakPhase.push(new Float32Array(N));
    }

    var omega = new Float32Array(N);
    var eRe = new Float32Array(N), eIm = new Float32Array(N);
    for (var k = 0; k < N; k++) {
      omega[k] = 2 * Math.PI * k / N;
      var expv = omega[k] * Ha;
      eRe[k] = Math.cos(expv);
      eIm[k] = -Math.sin(expv);
    }

    var monoE = new Float32Array(N);
    var monoMag = new Float32Array(N);
    var prevMonoMag = new Float32Array(N);
    var region = new Int32Array(N);
    var peaks = new Int32Array(halfN + 1);
    var prevPeakList = new Int32Array(halfN + 1);
    var prevPeakMask = new Uint8Array(N);
    var prevPeakCount = 0;
    var fluxAvg = 0;
    var frameCount = Math.ceil(outFrames / Hs) + 1;

    for (var f = 0; f < frameCount; f++) {
      var inPos = Math.round(f * Ha);

      for (ch = 0; ch < channels; ch++) {
        for (i = 0; i < N; i++) {
          var idx = inPos + i;
          var s = idx < framesIn ? input[idx * channels + ch] : 0;
          re[i] = s * win[i];
          im[i] = 0;
        }
        fft(re, im, false, T);
        var sre = specRe[ch], sim = specIm[ch];
        for (k = 0; k < N; k++) {
          sre[k] = re[k];
          sim[k] = im[k];
        }
        if (ch === 0) {
          for (k = 0; k <= halfN; k++) monoE[k] = sre[k] * sre[k] + sim[k] * sim[k];
        } else {
          for (k = 0; k <= halfN; k++) monoE[k] += sre[k] * sre[k] + sim[k] * sim[k];
        }
      }

      // 谱通量（瞬态检测）
      var flux = 0;
      for (k = 0; k <= halfN; k++) {
        var m = Math.sqrt(monoE[k]);
        monoMag[k] = m;
        var d = m - prevMonoMag[k];
        if (d > 0) flux += d;
        prevMonoMag[k] = m;
      }
      flux /= Math.max(1, halfN);
      var transient = f > 0 && flux > Math.max(0.015, fluxAvg * 2.2);
      fluxAvg = fluxAvg * 0.92 + flux * 0.08;

      // 峰值检测（单声道能量，左右共用区域）
      var peakCount = 0;
      for (k = 1; k < halfN; k++) {
        if (monoMag[k] > monoMag[k - 1] && monoMag[k] >= monoMag[k + 1] && monoMag[k] > 1e-5) {
          peaks[peakCount++] = k;
        }
      }
      if (peakCount === 0) {
        for (k = 0; k <= halfN; k++) region[k] = -1;
      } else {
        var pi = 0;
        for (k = 0; k <= halfN; k++) {
          while (pi + 1 < peakCount) {
            var mid = (peaks[pi] + peaks[pi + 1]) >> 1;
            if (k > mid) pi++; else break;
          }
          region[k] = peaks[pi];
        }
      }

      for (ch = 0; ch < channels; ch++) {
        var sre2 = specRe[ch], sim2 = specIm[ch];
        var pre = prevRe[ch], pim = prevIm[ch];
        var sp = sumPhase[ch], pp = peakPhase[ch];

        // 只对峰值 bin 做 atan2 / 相位推进；非峰值靠复数旋转锁定。
        for (var q = 0; q < peakCount; q++) {
          var p = peaks[q];
          var rr = sre2[p], ii = sim2[p];
          var ph = Math.atan2(ii, rr);
          pp[p] = ph;
          var pr = pre[p], pii = pim[p];
          var dr = rr * pr + ii * pii;
          var di = ii * pr - rr * pii;
          var d2r = dr * eRe[p] - di * eIm[p];
          var d2i = dr * eIm[p] + di * eRe[p];
          var delta = Math.atan2(d2i, d2r);
          if (!prevPeakMask[p]) {
            sp[p] = ph;
          } else {
            sp[p] += (omega[p] + delta / Ha) * Hs;
          }
          if (transient) sp[p] = ph;
        }

        // 每个峰值一次旋转，区域内所有 bin 复用。
        for (q = 0; q < peakCount; q++) {
          p = peaks[q];
          var a = sp[p] - pp[p];
          rotRe[p] = Math.cos(a);
          rotIm[p] = Math.sin(a);
        }
        for (k = 0; k <= halfN; k++) {
          var rp = region[k];
          if (rp >= 0) {
            var xr = sre2[k], xi = sim2[k];
            synRe[k] = xr * rotRe[rp] - xi * rotIm[rp];
            synIm[k] = xr * rotIm[rp] + xi * rotRe[rp];
          } else {
            synRe[k] = sre2[k];
            synIm[k] = sim2[k];
          }
          if (k > 0 && k < halfN) {
            synRe[N - k] = synRe[k];
            synIm[N - k] = -synIm[k];
          }
        }
        synIm[0] = 0;
        synIm[halfN] = 0;
        fft(synRe, synIm, true, T);

        var base = f * Hs;
        for (i = 0; i < N; i++) {
          var o = base + i;
          if (o >= total) break;
          acc[o * channels + ch] += synRe[i] * win[i];
          if (ch === 0) wsum[o] += win[i] * win[i];
        }

        // 保存本帧频谱
        for (k = 0; k < N; k++) { pre[k] = sre2[k]; pim[k] = sim2[k]; }
      }

      // 记录峰值掩码，供下一帧判断"新峰值"
      for (q = 0; q < prevPeakCount; q++) prevPeakMask[prevPeakList[q]] = 0;
      for (q = 0; q < peakCount; q++) {
        prevPeakList[q] = peaks[q];
        prevPeakMask[peaks[q]] = 1;
      }
      prevPeakCount = peakCount;
    }

    var result = new Float32Array(outFrames * channels);
    for (var o2 = 0; o2 < outFrames; o2++) {
      var n = wsum[o2];
      if (!(n > 1e-8)) n = 1;
      for (ch = 0; ch < channels; ch++) {
        result[o2 * channels + ch] = acc[o2 * channels + ch] / n;
      }
    }
    return result;
  }

  /* ---------------- WSOLA fallback ---------------- */
  function stretchWsola(input, channels, tempo, options) {
    if (!(input && input.length) || !(channels > 0)) return new Float32Array(0);
    tempo = clamp(Number(tempo) || 1, 0.5, 1.8);
    options = options || {};
    var dev = Math.abs(tempo - 1);
    var window = options.windowFrames || (dev > 0.15 ? 4096 : 2048);
    var overlap = options.overlapFrames || Math.round(window * 0.5);
    var hopOut = Math.max(1, window - overlap);
    var hopIn = Math.max(1, Math.round(hopOut * tempo));
    var search = options.searchFrames || Math.round(window * 0.25);
    var frames = Math.floor(input.length / channels);
    var outputFrames = Math.max(1, Math.round(frames / tempo));
    var out = new Float32Array((outputFrames + window) * channels);
    var norm = new Float32Array(outputFrames + window);
    var outPos = 0, inPos = 0, first = true;
    function alignScore(pos) {
      var score = 0;
      if (channels === 2) {
        for (var j = 0; j < overlap; j += 8) {
          var a2 = (outPos + j) * 2, b2 = (pos + j) * 2;
          if (a2 >= (outputFrames + window) * 2 || b2 >= frames * 2) break;
          score += (out[a2] + out[a2 + 1]) * (input[b2] + input[b2 + 1]);
        }
        return score;
      }
      for (var j1 = 0; j1 < overlap; j1 += 8) {
        var a = outPos + j1, b = pos + j1;
        if (a >= outputFrames + window || b >= frames) break;
        for (var ch = 0; ch < channels; ch++) {
          score += out[a * channels + ch] * input[b * channels + ch];
        }
      }
      return score;
    }
    while (outPos < outputFrames && inPos < frames) {
      var best = clamp(inPos, 0, Math.max(0, frames - window));
      if (!first) {
        var expected = clamp(inPos, 0, Math.max(0, frames - window));
        var from = Math.max(0, expected - search), to = Math.min(frames - window, expected + search);
        var coarse = 24, bestScore = -Infinity;
        for (var p = from; p <= to; p += coarse) {
          var s = alignScore(p);
          if (s > bestScore) { bestScore = s; best = p; }
        }
        var refineFrom = Math.max(from, best - coarse), refineTo = Math.min(to, best + coarse);
        for (var q = refineFrom; q <= refineTo; q += 1) {
          var s2 = alignScore(q);
          if (s2 > bestScore) { bestScore = s2; best = q; }
        }
      }
      var count = Math.min(window, frames - best, out.length / channels - outPos);
      for (var i = 0; i < count; i++) {
        var w = hann(i, window);
        norm[outPos + i] += w;
        for (var c = 0; c < channels; c++) out[(outPos + i) * channels + c] += input[(best + i) * channels + c] * w;
      }
      first = false;
      outPos += hopOut;
      inPos = best + hopIn;
    }
    var result = new Float32Array(outputFrames * channels);
    for (var f = 0; f < outputFrames; f++) {
      var n = norm[f];
      if (!(n > 1e-4)) n = 1;
      for (var cc = 0; cc < channels; cc++) result[f * channels + cc] = out[f * channels + cc] / n;
    }
    return result;
  }

  function stretchInterleaved(input, channels, tempo, options) {
    if (!(input && input.length) || !(channels > 0)) return new Float32Array(0);
    tempo = clamp(Number(tempo) || 1, 0.5, 1.8);
    options = options || {};
    if (Math.abs(tempo - 1) < 1e-4) {
      return new Float32Array(input);
    }
    if (options.algorithm === 'wsola') {
      return stretchWsola(input, channels, tempo, options);
    }
    return stretchPhaseVocoder(input, channels, tempo, options);
  }

  return {
    stretchInterleaved: stretchInterleaved,
    stretchPhaseVocoder: stretchPhaseVocoder,
    stretchWsola: stretchWsola,
    algorithm: 'phase-vocoder-identity-locking',
  };
});
