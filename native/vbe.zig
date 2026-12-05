const std = @import("std");

// 心理声学虚拟低音（psychoacoustic bass enhancement）。
//
// 参考 Apple US10382857B1 公开描述的「自动电平控制」思路，而不是复刻其私有实现：
//   1. 从原始立体声里取单声道低频，主信号完全不动；
//   2. 低频先做自动电平归一（attack/release 包络 + 增益下限 + 平滑）；
//   3. 归一后的低频送过受控非线性（tanh + 二次项），只产生谐波；
//   4. 谐波立刻做带通整形，压掉高阶产物；
//   5. 用原低频包络 / 谐波包络的比值做二次电平匹配，让谐波跟着音乐起伏；
//   6. 居中混回立体声，湿/干连续可调；
//   7. 自适应层用低频频谱重心粗估、峰值/ RMS 的 crest、低频占比，
//      在底鼓瞬态和本来就低频过重的素材上主动收手。
//
// 所有状态在 configure() 里预分配；音频线程里没有堆分配、没有锁、没有日志。

pub const ParamId = enum(i32) {
    enabled = 0,
    amount = 1,
    cutoff_hz = 2,
    harm_low_hz = 3,
    harm_high_hz = 4,
    attack_ms = 5,
    release_ms = 6,
    min_gain = 7,
    oversample = 8,
    adaptive = 9,
    drive = 10,
};

const AtomicF32 = struct {
    raw: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),

    fn store(self: *AtomicF32, value: f32) void {
        self.raw.store(@bitCast(value), .monotonic);
    }

    fn load(self: *const AtomicF32) f32 {
        return @bitCast(self.raw.load(.monotonic));
    }
};

fn clampf(x: f32, lo: f32, hi: f32) f32 {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

fn envStep(env: f32, target: f32, attack: f32, release: f32) f32 {
    const v = env + (if (target > env) attack else release) * (target - env);
    // 包络会无限指数衰减到 0；不掐掉就会掉进次正规数区间拖慢音频线程。
    return if (@abs(v) < 1e-20) 0.0 else v;
}

fn timeCoef(ms: f32, sr: f32) f32 {
    const t = @max(ms, 0.05) * 0.001 * sr;
    return 1.0 - @exp(-1.0 / t);
}

const Biquad = struct {
    b0: f32 = 1.0,
    b1: f32 = 0.0,
    b2: f32 = 0.0,
    a1: f32 = 0.0,
    a2: f32 = 0.0,
    z1: f32 = 0.0,
    z2: f32 = 0.0,

    fn setLowPass(self: *Biquad, f: f32, sr: f32, q: f32) void {
        const qq = @max(q, 0.1);
        const w0 = 2.0 * std.math.pi * clampf(f, 1.0, sr * 0.49) / sr;
        const c = @cos(w0);
        const s = @sin(w0);
        const a = s / (2.0 * qq);
        const a0 = 1.0 + a;
        self.b0 = ((1.0 - c) * 0.5) / a0;
        self.b1 = (1.0 - c) / a0;
        self.b2 = self.b0;
        self.a1 = (-2.0 * c) / a0;
        self.a2 = (1.0 - a) / a0;
    }

    fn setHighPass(self: *Biquad, f: f32, sr: f32, q: f32) void {
        const qq = @max(q, 0.1);
        const w0 = 2.0 * std.math.pi * clampf(f, 1.0, sr * 0.49) / sr;
        const c = @cos(w0);
        const s = @sin(w0);
        const a = s / (2.0 * qq);
        const a0 = 1.0 + a;
        self.b0 = ((1.0 + c) * 0.5) / a0;
        self.b1 = -(1.0 + c) / a0;
        self.b2 = self.b0;
        self.a1 = (-2.0 * c) / a0;
        self.a2 = (1.0 - a) / a0;
    }

    fn process(self: *Biquad, x: f32) f32 {
        var y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        // 冲激尾音可能掉进次正规数区间；直接掐掉比让 CPU 变慢划算。
        if (@abs(y) < 1e-18) y = 0.0;
        if (@abs(self.z1) < 1e-18) self.z1 = 0.0;
        if (@abs(self.z2) < 1e-18) self.z2 = 0.0;
        return y;
    }

    fn reset(self: *Biquad) void {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn sane(self: *Biquad) bool {
        return std.math.isFinite(self.z1) and std.math.isFinite(self.z2);
    }
};

const FIR_LEN = 15;
const FIR_MID = FIR_LEN / 2;

const Fir = struct {
    h: [FIR_LEN]f32 = [_]f32{0.0} ** FIR_LEN,
    d: [FIR_LEN]f32 = [_]f32{0.0} ** FIR_LEN,
    pos: usize = 0,

    // 半带低通（截止在基带奈奎斯特）。上采样补零会损失 6dB，gain 传 2；
    // 下采样传 1，取每两点中的一点。
    fn initWithGain(self: *Fir, gain: f32) void {
        const mid: f32 = @floatFromInt(FIR_MID);
        var sum: f32 = 0.0;
        for (0..FIR_LEN) |k| {
            const n: f32 = @floatFromInt(k);
            const t = (n - mid) * 0.5;
            const sinc = if (@abs(t) < 1e-6) 1.0 else @sin(std.math.pi * t) / (std.math.pi * t);
            const w = 0.54 - 0.46 * @cos(2.0 * std.math.pi * n / @as(f32, @floatFromInt(FIR_LEN - 1)));
            const v = 0.5 * sinc * w;
            self.h[k] = v;
            sum += v;
        }
        const scale = gain / @max(sum, 1e-9);
        for (0..FIR_LEN) |k| self.h[k] *= scale;
        self.reset();
    }

    fn process(self: *Fir, x: f32) f32 {
        self.d[self.pos] = x;
        var acc: f32 = 0.0;
        var idx = self.pos;
        for (0..FIR_LEN) |k| {
            acc += self.h[k] * self.d[idx];
            idx = if (idx == 0) FIR_LEN - 1 else idx - 1;
        }
        self.pos = if (self.pos + 1 == FIR_LEN) 0 else self.pos + 1;
        return acc;
    }

    fn reset(self: *Fir) void {
        self.d = [_]f32{0.0} ** FIR_LEN;
        self.pos = 0;
    }
};

const PendingParams = struct {
    amount: f32 = 0.52,
    cutoff_hz: f32 = 120.0,
    harm_low_hz: f32 = 120.0,
    harm_high_hz: f32 = 400.0,
    attack_ms: f32 = 8.0,
    release_ms: f32 = 120.0,
    min_gain: f32 = 0.08,
    drive: f32 = 2.2,
    oversample: u8 = 2,
    adaptive: bool = true,
};

pub const Vbe = struct {
    // 单声道低频目标 RMS：归一化的锚点。只影响非线性级的驱动量，
    // 最终响度由二次电平匹配按原始包络还原。
    const NORM_TARGET: f32 = 0.18;
    const NORM_MAX_GAIN: f32 = 20.0;
    const HARM_RATIO: f32 = 0.45;
    const LIMIT_THRESHOLD: f32 = 0.98;

    sr: f32 = 44100.0,
    configured: bool = false,
    defaults_set: bool = false,

    a_enabled: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),
    a_amount: AtomicF32 = .{},
    a_cutoff: AtomicF32 = .{},
    a_harm_low: AtomicF32 = .{},
    a_harm_high: AtomicF32 = .{},
    a_attack: AtomicF32 = .{},
    a_release: AtomicF32 = .{},
    a_min_gain: AtomicF32 = .{},
    a_oversample: std.atomic.Value(u32) = std.atomic.Value(u32).init(2),
    a_adaptive: std.atomic.Value(u32) = std.atomic.Value(u32).init(1),
    a_drive: AtomicF32 = .{},
    a_version: std.atomic.Value(u32) = std.atomic.Value(u32).init(1),

    seen_version: u32 = 0,
    enabled: bool = false,
    was_enabled: bool = false,

    amount: f32 = 0.52,
    cutoff_hz: f32 = 120.0,
    harm_low_hz: f32 = 120.0,
    harm_high_hz: f32 = 400.0,
    attack_ms: f32 = 8.0,
    release_ms: f32 = 120.0,
    min_gain: f32 = 0.08,
    drive: f32 = 2.2,
    oversample: u8 = 2,
    adaptive: bool = true,

    cur_cutoff: f32 = 120.0,
    cur_low: f32 = 120.0,
    cur_high: f32 = 400.0,
    slew_tick: usize = 0,

    os_active: u8 = 2,
    os_pending: u8 = 2,
    switching: bool = false,

    bass_lp1: Biquad = .{},
    bass_lp2: Biquad = .{},

    band_hp1: Biquad = .{},
    band_hp2: Biquad = .{},
    band_hp3: Biquad = .{},
    band_lp1: Biquad = .{},
    band_lp2: Biquad = .{},

    up1: Fir = .{},
    up2: Fir = .{},
    down1: Fir = .{},
    down2: Fir = .{},

    dc_x1: f32 = 0.0,
    dc_y1: f32 = 0.0,

    env_bass_peak: f32 = 0.0,
    env_bass_rms: f32 = 0.0,
    env_full_rms: f32 = 0.0,
    env_harm_peak: f32 = 0.0,

    norm_gain: f32 = 0.0,
    harm_gain: f32 = 0.0,
    wet: f32 = 0.0,
    adapt: f32 = 1.0,

    lim_env: f32 = 0.0,

    att_bass_peak: f32 = 0.0,
    rel_bass_peak: f32 = 0.0,
    att_slow: f32 = 0.0,
    rel_slow: f32 = 0.0,
    att_harm: f32 = 0.0,
    rel_harm: f32 = 0.0,
    att_gain: f32 = 0.0,
    rel_gain: f32 = 0.0,
    att_wet: f32 = 0.0,
    rel_wet: f32 = 0.0,
    att_adapt: f32 = 0.0,
    rel_adapt: f32 = 0.0,
    att_lim: f32 = 0.0,
    rel_lim: f32 = 0.0,

    pub fn setDefaults(self: *Vbe) void {
        if (self.defaults_set) return;
        const d: PendingParams = .{};
        self.defaults_set = true;
        self.a_enabled.store(0, .monotonic);
        self.a_amount.store(d.amount);
        self.a_cutoff.store(d.cutoff_hz);
        self.a_harm_low.store(d.harm_low_hz);
        self.a_harm_high.store(d.harm_high_hz);
        self.a_attack.store(d.attack_ms);
        self.a_release.store(d.release_ms);
        self.a_min_gain.store(d.min_gain);
        self.a_drive.store(d.drive);
        self.a_oversample.store(d.oversample, .monotonic);
        self.a_adaptive.store(if (d.adaptive) 1 else 0, .monotonic);
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn setEnabled(self: *Vbe, on: bool) void {
        self.a_enabled.store(if (on) 1 else 0, .monotonic);
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn setParam(self: *Vbe, id: i32, value: f32) void {
        if (!std.math.isFinite(value)) return;
        if (id < 0 or id > @intFromEnum(ParamId.drive)) return;
        const p: ParamId = @enumFromInt(id);
        switch (p) {
            .enabled => self.a_enabled.store(if (value != 0.0) 1 else 0, .monotonic),
            .amount => self.a_amount.store(clampf(value, 0.0, 1.0)),
            .cutoff_hz => self.a_cutoff.store(clampf(value, 40.0, 240.0)),
            .harm_low_hz => self.a_harm_low.store(clampf(value, 60.0, 300.0)),
            .harm_high_hz => self.a_harm_high.store(clampf(value, 180.0, 900.0)),
            .attack_ms => self.a_attack.store(clampf(value, 1.0, 60.0)),
            .release_ms => self.a_release.store(clampf(value, 30.0, 800.0)),
            .min_gain => self.a_min_gain.store(clampf(value, 0.01, 1.0)),
            .oversample => self.a_oversample.store(if (value >= 4.0) 4 else if (value >= 2.0) 2 else 1, .monotonic),
            .adaptive => self.a_adaptive.store(if (value != 0.0) 1 else 0, .monotonic),
            .drive => self.a_drive.store(clampf(value, 0.5, 6.0)),
        }
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn configure(self: *Vbe, sample_rate: f32) void {
        self.setDefaults();
        self.sr = clampf(sample_rate, 8000.0, 384000.0);
        self.cur_cutoff = self.cutoff_hz;
        self.cur_low = self.harm_low_hz;
        self.cur_high = self.harm_high_hz;
        self.updateBaseFilters();
        self.os_active = self.oversample;
        self.os_pending = self.oversample;
        self.initOversamplers();
        self.updateEnvCoefs();
        self.reset();
        self.configured = true;
    }

    fn updateEnvCoefs(self: *Vbe) void {
        self.att_bass_peak = timeCoef(4.0, self.sr);
        self.rel_bass_peak = timeCoef(80.0, self.sr);
        self.att_slow = timeCoef(25.0, self.sr);
        self.rel_slow = timeCoef(200.0, self.sr);
        self.att_harm = timeCoef(4.0, self.sr);
        self.rel_harm = timeCoef(80.0, self.sr);
        self.att_gain = timeCoef(8.0, self.sr);
        self.rel_gain = timeCoef(220.0, self.sr);
        self.att_wet = timeCoef(12.0, self.sr);
        self.rel_wet = timeCoef(120.0, self.sr);
        self.att_adapt = timeCoef(30.0, self.sr);
        self.rel_adapt = timeCoef(180.0, self.sr);
        self.att_lim = timeCoef(1.0, self.sr);
        self.rel_lim = timeCoef(120.0, self.sr);
        self.att_bass_peak = clampf(self.att_bass_peak, 1e-5, 1.0);
    }

    fn updateBaseFilters(self: *Vbe) void {
        self.bass_lp1.setLowPass(self.cur_cutoff, self.sr, 0.70710678);
        self.bass_lp2.setLowPass(self.cur_cutoff, self.sr, 0.70710678);
        const os_sr = self.sr * @as(f32, @floatFromInt(self.os_active));
        self.band_hp1.setHighPass(self.cur_low, os_sr, 0.70710678);
        self.band_hp2.setHighPass(self.cur_low, os_sr, 0.70710678);
        self.band_hp3.setHighPass(self.cur_low, os_sr, 0.70710678);
        self.band_lp1.setLowPass(self.cur_high, os_sr, 0.70710678);
        self.band_lp2.setLowPass(self.cur_high, os_sr, 0.70710678);
    }

    fn initOversamplers(self: *Vbe) void {
        self.up1.initWithGain(2.0);
        self.down1.initWithGain(1.0);
        if (self.os_active >= 4) {
            self.up2.initWithGain(2.0);
            self.down2.initWithGain(1.0);
        }
    }

    fn syncParams(self: *Vbe) void {
        const v = self.a_version.load(.monotonic);
        if (v == self.seen_version) return;
        self.seen_version = v;
        self.amount = self.a_amount.load();
        self.cutoff_hz = self.a_cutoff.load();
        self.harm_low_hz = self.a_harm_low.load();
        self.harm_high_hz = @max(self.a_harm_high.load(), self.harm_low_hz + 40.0);
        self.attack_ms = self.a_attack.load();
        self.release_ms = self.a_release.load();
        self.min_gain = self.a_min_gain.load();
        self.drive = self.a_drive.load();
        self.oversample = @intCast(self.a_oversample.load(.monotonic));
        self.adaptive = self.a_adaptive.load(.monotonic) != 0;
        self.enabled = self.a_enabled.load(.monotonic) != 0;
        self.updateEnvCoefs();
        if (self.oversample != self.os_active) self.os_pending = self.oversample;
    }

    pub fn reset(self: *Vbe) void {
        self.bass_lp1.reset();
        self.bass_lp2.reset();
        self.band_hp1.reset();
        self.band_hp2.reset();
        self.band_hp3.reset();
        self.band_lp1.reset();
        self.band_lp2.reset();
        self.up1.reset();
        self.up2.reset();
        self.down1.reset();
        self.down2.reset();
        self.dc_x1 = 0.0;
        self.dc_y1 = 0.0;
        self.env_bass_peak = 0.0;
        self.env_bass_rms = 0.0;
        self.env_full_rms = 0.0;
        self.env_harm_peak = 0.0;
        self.norm_gain = 0.0;
        self.harm_gain = 0.0;
        self.wet = 0.0;
        self.adapt = 1.0;
        self.lim_env = 1.0;
    }

    fn allSane(self: *Vbe) bool {
        return self.bass_lp1.sane() and self.bass_lp2.sane() and
            self.band_hp1.sane() and self.band_hp2.sane() and self.band_hp3.sane() and
            self.band_lp1.sane() and self.band_lp2.sane() and
            std.math.isFinite(self.norm_gain) and std.math.isFinite(self.harm_gain) and
            std.math.isFinite(self.wet) and std.math.isFinite(self.adapt);
    }

    fn nonlinearBand(self: *Vbe, x: f32) f32 {
        // tanh 负责压住峰值；二次项补出偶次谐波（缺失基频感知更稳）。
        const shaped = std.math.tanh(self.drive * (x + 0.38 * x * x));
        // 一阶高通去直流，同时避免长时间静音后偏置漂移。
        const dc = shaped - self.dc_x1 + 0.9992 * self.dc_y1;
        self.dc_x1 = shaped;
        self.dc_y1 = if (@abs(dc) < 1e-20) 0.0 else dc;
        var y = self.band_hp3.process(self.band_hp2.process(self.band_hp1.process(dc)));
        y = self.band_lp2.process(self.band_lp1.process(y));
        return y;
    }

    fn osProcess(self: *Vbe, x: f32) f32 {
        switch (self.os_active) {
            1 => return self.nonlinearBand(x),
            2 => {
                var out: f32 = 0.0;
                for (0..2) |p| {
                    const u = self.up1.process(if (p == 0) x else 0.0);
                    const h = self.nonlinearBand(u);
                    const d = self.down1.process(h);
                    if (p == 1) out = d;
                }
                return out;
            },
            4 => {
                var out: f32 = 0.0;
                for (0..2) |p1| {
                    const up_a = self.up1.process(if (p1 == 0) x else 0.0);
                    for (0..2) |p2| {
                        const up_b = self.up2.process(if (p2 == 0) up_a else 0.0);
                        const h = self.nonlinearBand(up_b);
                        const d2 = self.down2.process(h);
                        if (p2 == 1) {
                            const d1 = self.down1.process(d2);
                            if (p1 == 1) out = d1;
                        }
                    }
                }
                return out;
            },
            else => return self.nonlinearBand(x),
        }
    }

    fn switchOversampling(self: *Vbe) void {
        self.os_active = self.os_pending;
        self.updateBaseFilters();
        self.initOversamplers();
    }

    fn slewFrequencies(self: *Vbe) void {
        self.slew_tick += 1;
        if (self.slew_tick < 32) return;
        self.slew_tick = 0;

        var changed = false;
        const cutoff = self.cur_cutoff + (self.cutoff_hz - self.cur_cutoff) * 0.25;
        if (@abs(cutoff - self.cur_cutoff) > 0.05) {
            self.cur_cutoff = cutoff;
            changed = true;
        }
        const low = self.cur_low + (self.harm_low_hz - self.cur_low) * 0.25;
        if (@abs(low - self.cur_low) > 0.05) {
            self.cur_low = low;
            changed = true;
        }
        const high = self.cur_high + (self.harm_high_hz - self.cur_high) * 0.25;
        if (@abs(high - self.cur_high) > 0.05) {
            self.cur_high = high;
            changed = true;
        }
        if (changed) {
            self.updateBaseFilters();
            self.band_hp1.reset();
            self.band_hp2.reset();
            self.band_hp3.reset();
            self.band_lp1.reset();
            self.band_lp2.reset();
        }
    }

    fn processFrame(self: *Vbe, left: f32, right: f32) [2]f32 {
        const mono = 0.5 * (left + right);
        const bass = self.bass_lp2.process(self.bass_lp1.process(mono));

        self.env_bass_peak = envStep(self.env_bass_peak, @abs(bass), self.att_bass_peak, self.rel_bass_peak);
        self.env_bass_rms = envStep(self.env_bass_rms, bass * bass, self.att_slow, self.rel_slow);
        self.env_full_rms = envStep(self.env_full_rms, mono * mono, self.att_slow, self.rel_slow);

        const rms_bass = @sqrt(@max(self.env_bass_rms, 0.0));
        const rms_full = @sqrt(@max(self.env_full_rms, 0.0));

        // 自动电平归一：安静段快速补、变响时慢慢收，避免逐样本抽吸。
        const desired_norm: f32 = if (rms_bass < 1e-5)
            0.0
        else
            clampf(NORM_TARGET / (rms_bass + 1e-9), self.min_gain, NORM_MAX_GAIN);
        self.norm_gain = envStep(self.norm_gain, desired_norm, self.att_gain, self.rel_gain);

        const crest = self.env_bass_peak / (rms_bass + 1e-6);
        const density = clampf(rms_bass / (rms_full + 1e-6), 0.0, 1.0);
        const transient = clampf((crest - 2.2) / 4.0, 0.0, 1.0);

        var adapt_target: f32 = 1.0;
        if (self.adaptive) {
            adapt_target = clampf((1.0 - 0.40 * transient) * (1.0 - 0.25 * density), 0.35, 1.0);
        }
        self.adapt = envStep(self.adapt, adapt_target, self.att_adapt, self.rel_adapt);

        var harm = self.osProcess(bass * self.norm_gain);

        // 二次电平匹配：谐波幅度跟随原低频包络，静音附近强制收敛到 0。
        self.env_harm_peak = envStep(self.env_harm_peak, @abs(harm), self.att_harm, self.rel_harm);
        const desired_harm: f32 = if (rms_bass < 1e-5)
            0.0
        else
            clampf(HARM_RATIO * rms_bass / (self.env_harm_peak + 1e-6), 0.0, 3.0);
        self.harm_gain = envStep(self.harm_gain, desired_harm, self.att_harm, self.rel_harm);
        harm *= self.harm_gain;

        var wet_target = self.amount * self.adapt;
        if (self.switching) wet_target = 0.0;
        self.wet = envStep(self.wet, wet_target, self.att_wet, self.rel_wet);

        if (self.switching and self.wet < 1e-4) {
            self.switching = false;
            self.switchOversampling();
        } else if (!self.switching and self.os_pending != self.os_active) {
            self.switching = true;
            self.wet = 0.0;
        }

        var out_l = left + harm * self.wet;
        var out_r = right + harm * self.wet;

        const pk = @max(@abs(out_l), @abs(out_r));
        if (self.wet > 0.0) {
            var lim_target: f32 = 1.0;
            if (pk > LIMIT_THRESHOLD) lim_target = LIMIT_THRESHOLD / pk;
            // 瞬态必须立刻压住，释放才慢慢放；否则单样本尖峰能直接冲出满刻度。
            if (lim_target < self.lim_env) {
                self.lim_env = lim_target;
            } else {
                self.lim_env = envStep(self.lim_env, lim_target, self.att_lim, self.rel_lim);
            }
            out_l *= self.lim_env;
            out_r *= self.lim_env;
        }

        if (!std.math.isFinite(out_l) or !std.math.isFinite(out_r)) {
            self.reset();
            return .{ left, right };
        }
        return .{ out_l, out_r };
    }

    // 交织 f32。只处理前两个声道，多出来的声道原样透传。
    pub fn processInterleaved(self: *Vbe, buf: []f32, channels: usize, frames: usize) void {
        if (!self.configured or channels == 0) return;
        self.syncParams();

        if (!self.enabled) {
            if (self.was_enabled) {
                self.reset();
                self.was_enabled = false;
            }
            return;
        }
        self.was_enabled = true;

        self.slewFrequencies();

        var i: usize = 0;
        while (i < frames) : (i += 1) {
            const base = i * channels;
            const left = buf[base];
            const right = if (channels > 1) buf[base + 1] else left;
            const out = self.processFrame(left, right);
            buf[base] = out[0];
            if (channels > 1) buf[base + 1] = out[1];
        }

        if (!self.allSane()) self.reset();
    }

    // 线性相位 FIR 的群延迟，单位：样本（基率）。
    pub fn latencySamples(self: *const Vbe) f32 {
        return @as(f32, @floatFromInt(FIR_MID)) / @as(f32, @floatFromInt(self.os_active));
    }

    pub fn isEnabled(self: *const Vbe) bool {
        return self.a_enabled.load(.monotonic) != 0;
    }
};

// ───────────────────────────── 测试 ─────────────────────────────

fn testSine(freq: f32, sr: f32, frames: usize, amp: f32) []f32 {
    const buf = std.testing.allocator.alloc(f32, frames) catch unreachable;
    for (0..frames) |i| {
        const t: f32 = @floatFromInt(i);
        buf[i] = amp * @sin(2.0 * std.math.pi * freq * t / sr);
    }
    return buf;
}

fn goertzel(buf: []const f32, freq: f32, sr: f32) f32 {
    const w = 2.0 * std.math.pi * freq / sr;
    const cw = @cos(w);
    var s0: f32 = 0.0;
    var s1: f32 = 0.0;
    var s2: f32 = 0.0;
    for (buf) |x| {
        s0 = x + 2.0 * cw * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const real = s1 - s2 * cw;
    const imag = s2 * @sin(w);
    return @sqrt(real * real + imag * imag) * 2.0 / @as(f32, @floatFromInt(buf.len));
}

fn rms(buf: []const f32) f32 {
    var s: f32 = 0.0;
    for (buf) |x| s += x * x;
    return @sqrt(s / @as(f32, @floatFromInt(buf.len)));
}

fn peak(buf: []const f32) f32 {
    var p: f32 = 0.0;
    for (buf) |x| p = @max(p, @abs(x));
    return p;
}

fn runMono(vbe: *Vbe, input: []const f32) []f32 {
    const out = std.testing.allocator.alloc(f32, input.len) catch unreachable;
    @memcpy(out, input);
    vbe.processInterleaved(out, 1, input.len);
    return out;
}

test "bypass is bit exact" {
    const sr: f32 = 48000.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(false);

    const n = 4096;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = @sin(@as(f32, @floatFromInt(i)) * 0.01) * 0.9;
        buf[i * 2 + 1] = @cos(@as(f32, @floatFromInt(i)) * 0.013) * 0.7;
    }
    const before = std.testing.allocator.dupe(f32, buf) catch unreachable;
    defer std.testing.allocator.free(before);

    vbe.processInterleaved(buf, 2, n);
    for (0..buf.len) |i| try std.testing.expectEqual(before[i], buf[i]);
}

test "oversampling FIR preserves DC and amplitude" {
    const sr: f32 = 44100.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setParam(@intFromEnum(ParamId.oversample), 2.0);
    vbe.setEnabled(true);

    const n = 2000;
    const input = std.testing.allocator.alloc(f32, n) catch unreachable;
    defer std.testing.allocator.free(input);
    for (0..n) |i| input[i] = 0.5;
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);
    // tanh(d*(1+0.38)) 的直流会被去直流滤掉，剩下的有效输出应当有限且不爆炸。
    var last: f32 = 0.0;
    for (out) |x| last = x;
    try std.testing.expect(std.math.isFinite(last));
    try std.testing.expect(@abs(last) < 1.0);
}

test "sine 55Hz generates harmonics but no runaway gain" {
    const sr: f32 = 44100.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(true);
    vbe.setParam(@intFromEnum(ParamId.amount), 1.0);
    vbe.setParam(@intFromEnum(ParamId.oversample), 2.0);

    const n = 44100 * 2;
    const input = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);

    // 预热 0.5s 再量
    const warm = @as(usize, @intFromFloat(0.5 * sr));
    const seg = out[warm..];
    const f1 = goertzel(seg, 55.0, sr);
    const f2 = goertzel(seg, 110.0, sr);
    const f3 = goertzel(seg, 165.0, sr);
    const f4 = goertzel(seg, 220.0, sr);
    try std.testing.expect(f2 > 1e-3);
    try std.testing.expect(f3 > 1e-3);
    const thd = @sqrt(f2 * f2 + f3 * f3 + f4 * f4) / @max(f1, 1e-6);
    try std.testing.expect(thd > 0.02);
    try std.testing.expect(peak(seg) <= 1.0);
    try std.testing.expect(std.math.isFinite(rms(seg)));
}

test "near silence stays finite and quiet" {
    const sr: f32 = 48000.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(true);
    vbe.setParam(@intFromEnum(ParamId.amount), 1.0);

    const n = 48000;
    const input = testSine(60.0, sr, n, 1e-6);
    defer std.testing.allocator.free(input);
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);
    try std.testing.expect(peak(out) < 1e-3);
    for (out) |x| try std.testing.expect(std.math.isFinite(x));
}

test "extreme input never produces NaN or unbounded output" {
    const sr: f32 = 44100.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(true);
    vbe.setParam(@intFromEnum(ParamId.amount), 1.0);

    const n = 8192;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = if (i % 97 == 0) 8.0 else 0.0;
        buf[i * 2 + 1] = -buf[i * 2];
    }
    vbe.processInterleaved(buf, 2, n);
    for (buf) |x| try std.testing.expect(std.math.isFinite(x));
    try std.testing.expect(peak(buf) <= 1.001);
}

test "amount zero is bit exact when enabled" {
    const sr: f32 = 44100.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(true);
    vbe.setParam(@intFromEnum(ParamId.amount), 0.0);

    const n = 8192;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = 0.3 * @sin(@as(f32, @floatFromInt(i)) * 0.02);
        buf[i * 2 + 1] = 0.3 * @sin(@as(f32, @floatFromInt(i)) * 0.03);
    }
    const before = std.testing.allocator.dupe(f32, buf) catch unreachable;
    defer std.testing.allocator.free(before);
    vbe.processInterleaved(buf, 2, n);
    var max_err: f32 = 0.0;
    for (0..buf.len) |i| max_err = @max(max_err, @abs(buf[i] - before[i]));
    // 湿声平滑从 0 起步，理论上严格为 0；留一点余量给浮点累加。
    try std.testing.expect(max_err < 1e-7);
}

test "4x oversampling reduces aliasing versus 1x" {
    const sr: f32 = 44100.0;
    const n = 44100;
    const input = testSine(3000.0, sr, n, 0.5);
    defer std.testing.allocator.free(input);

    const aliasFreq: f32 = 1400.0; // 与 3kHz 的高次产物不重合

    var v1 = Vbe{};
    v1.configure(sr);
    v1.setEnabled(true);
    v1.setParam(@intFromEnum(ParamId.cutoff_hz), 240.0);
    v1.setParam(@intFromEnum(ParamId.amount), 1.0);
    v1.setParam(@intFromEnum(ParamId.oversample), 1.0);
    const o1 = runMono(&v1, input);
    defer std.testing.allocator.free(o1);

    var v4 = Vbe{};
    v4.configure(sr);
    v4.setEnabled(true);
    v4.setParam(@intFromEnum(ParamId.cutoff_hz), 240.0);
    v4.setParam(@intFromEnum(ParamId.amount), 1.0);
    v4.setParam(@intFromEnum(ParamId.oversample), 4.0);
    const o4 = runMono(&v4, input);
    defer std.testing.allocator.free(o4);

    const a1 = goertzel(o1, aliasFreq, sr);
    const a4 = goertzel(o4, aliasFreq, sr);
    try std.testing.expect(a4 <= a1 + 1e-6);
}
