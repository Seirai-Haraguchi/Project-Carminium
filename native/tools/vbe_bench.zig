const std = @import("std");
const vbe = @import("vbe");

const Arg = std.process.ArgIterator;

fn rms(buf: []const f32) f32 {
    var s: f32 = 0.0;
    for (buf) |x| s += x * x;
    return @sqrt(s / @as(f32, @floatFromInt(@max(buf.len, 1))));
}

fn peak(buf: []const f32) f32 {
    var p: f32 = 0.0;
    for (buf) |x| p = @max(p, @abs(x));
    return p;
}

fn goertzel(buf: []const f32, freq: f32, sr: f32) f32 {
    const w = 2.0 * std.math.pi * freq / sr;
    const cw = @cos(w);
    var s1: f32 = 0.0;
    var s2: f32 = 0.0;
    for (buf) |x| {
        const s0 = x + 2.0 * cw * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const real = s1 - s2 * cw;
    const imag = s2 * @sin(w);
    return @sqrt(real * real + imag * imag) * 2.0 / @as(f32, @floatFromInt(@max(buf.len, 1)));
}

fn db(x: f32) f32 {
    return 20.0 * @log10(@max(x, 1e-12));
}

fn sineAt(freq: f32, sr: f32, i: usize, amp: f32) f32 {
    const t: f32 = @floatFromInt(i);
    return amp * @sin(2.0 * std.math.pi * freq * t / sr);
}

fn genSignal(kind: []const u8, sr: f32, n: usize, out_l: []f32, out_r: []f32) void {
    for (0..n) |i| {
        const t = @as(f32, @floatFromInt(i)) / sr;
        var l: f32 = 0.0;
        var r: f32 = 0.0;

        if (std.mem.eql(u8, kind, "sine55")) {
            l = sineAt(55.0, sr, i, 0.25);
            r = l;
        } else if (std.mem.eql(u8, kind, "sine80")) {
            l = sineAt(80.0, sr, i, 0.35);
            r = l;
        } else if (std.mem.eql(u8, kind, "twoTone")) {
            l = sineAt(60.0, sr, i, 0.22) + sineAt(80.0, sr, i, 0.22);
            r = l;
        } else if (std.mem.eql(u8, kind, "kick")) {
            const beat: f32 = 2.0;
            const phase = @mod(t * beat, 1.0);
            const env = @exp(-phase * 18.0);
            const f = 120.0 * @exp(-phase * 8.0) + 42.0;
            l = 0.85 * env * @sin(2.0 * std.math.pi * f * t);
            r = l;
        } else if (std.mem.eql(u8, kind, "bassGuitar")) {
            const note: f32 = 55.0;
            const phase = @mod(t * 1.0, 1.0);
            const env = @min(phase * 40.0, 1.0) * @exp(-phase * 2.2);
            var s: f32 = 0.0;
            var h: usize = 1;
            while (h <= 6) : (h += 1) {
                const hf: f32 = note * @as(f32, @floatFromInt(h));
                s += @sin(2.0 * std.math.pi * hf * t) * (1.0 / @as(f32, @floatFromInt(h)));
            }
            l = 0.32 * env * s;
            r = l;
        } else if (std.mem.eql(u8, kind, "electronicBass")) {
            const note: f32 = 41.0;
            var s: f32 = 0.0;
            var h: usize = 1;
            while (h <= 12) : (h += 1) {
                const hf: f32 = note * @as(f32, @floatFromInt(h));
                s += @sin(2.0 * std.math.pi * hf * t) / @as(f32, @floatFromInt(h));
            }
            l = 0.22 * s;
            r = l;
        } else if (std.mem.eql(u8, kind, "music")) {
            const bass = 0.20 * @sin(2.0 * std.math.pi * 55.0 * t);
            const mid = 0.12 * @sin(2.0 * std.math.pi * 440.0 * t + 0.3);
            const high = 0.08 * @sin(2.0 * std.math.pi * 3200.0 * t + 1.1);
            const lfo = 0.75 + 0.25 * @sin(2.0 * std.math.pi * 0.5 * t);
            l = (bass + mid + high) * lfo;
            r = (bass * 0.9 + mid + high * 0.7) * lfo;
        } else if (std.mem.eql(u8, kind, "lowLevel")) {
            l = sineAt(55.0, sr, i, 1e-4);
            r = l;
        } else if (std.mem.eql(u8, kind, "nearSilence")) {
            const seed = @sin(@as(f32, @floatFromInt(i)) * 12.9898) * 43758.5453;
            l = (seed - @floor(seed) - 0.5) * 2e-7;
            r = l;
        } else if (std.mem.eql(u8, kind, "highCrest")) {
            // 稀疏瞬态 + 低频尾巴：crest 很高
            const phase = @mod(t * 1.5, 1.0);
            const env = @exp(-phase * 40.0);
            l = 0.95 * env * @sin(2.0 * std.math.pi * 48.0 * t) + 0.02 * @sin(2.0 * std.math.pi * 700.0 * t);
            r = l;
        } else {
            l = sineAt(55.0, sr, i, 0.25);
            r = l;
        }
        out_l[i] = l;
        out_r[i] = r;
    }
}

const Metrics = struct {
    in_rms: f32,
    out_rms: f32,
    in_peak: f32,
    out_peak: f32,
    in_crest: f32,
    out_crest: f32,
    fund_gain_db: f32,
    thd: f32,
    alias_db: f32,
    imd_db: f32,
    spectral: bool,
    stereo_delta_err: f32,
};

fn analyse(kind: []const u8, sr: f32, os: u8, amount: f32, n: usize, in_l: []const f32, in_r: []const f32, out_l: []const f32, out_r: []const f32, warm: usize) Metrics {
    const in_seg = in_l[warm..];
    const out_seg = out_l[warm..];

    var stereo_err: f32 = 0.0;
    for (warm..n) |i| {
        const di = in_l[i] - in_r[i];
        const do_ = out_l[i] - out_r[i];
        stereo_err = @max(stereo_err, @abs(do_ - di));
    }

    // 只有纯音输入谈 THD/混叠才有意义；音乐类素材只报电平与动态。
    const sine = std.mem.eql(u8, kind, "sine55") or std.mem.eql(u8, kind, "sine80") or std.mem.eql(u8, kind, "lowLevel");

    var fund: f32 = 55.0;
    if (std.mem.eql(u8, kind, "sine80")) fund = 80.0;

    var fund_gain_db: f32 = -999.0;
    var thd: f32 = -1.0;
    var alias_db: f32 = -999.0;
    var imd_db: f32 = -999.0;

    if (sine) {
        const in_f = goertzel(in_seg, fund, sr);
        const out_f = goertzel(out_seg, fund, sr);
        var harm_sq: f32 = 0.0;
        var h: usize = 2;
        while (h <= 8) : (h += 1) {
            const hf = fund * @as(f32, @floatFromInt(h));
            if (hf >= sr * 0.45) break;
            const m = goertzel(out_seg, hf, sr);
            harm_sq += m * m;
        }
        thd = @sqrt(harm_sq) / @max(out_f, 1e-9);
        var alias: f32 = 0.0;
        const probes = [_]f32{ 137.0, 263.0, 419.0, 733.0, 1400.0, 2731.0 };
        for (probes) |p| {
            if (p >= fund * 1.1) alias = @max(alias, goertzel(out_seg, p, sr));
        }
        fund_gain_db = db(out_f) - db(in_f);
        alias_db = db(alias) - db(out_f);
    }

    if (std.mem.eql(u8, kind, "twoTone")) {
        // 60+80Hz：互调落在 20Hz 与 140Hz
        const a = goertzel(out_seg, 60.0, sr);
        const b = goertzel(out_seg, 80.0, sr);
        const im = goertzel(out_seg, 20.0, sr);
        const im2 = goertzel(out_seg, 140.0, sr);
        const ref = @max(@max(a, b), 1e-9);
        imd_db = db(@max(im, im2)) - db(ref);
    }

    _ = os;
    _ = amount;

    return .{
        .in_rms = rms(in_seg),
        .out_rms = rms(out_seg),
        .in_peak = peak(in_seg),
        .out_peak = peak(out_seg),
        .in_crest = peak(in_seg) / @max(rms(in_seg), 1e-12),
        .out_crest = peak(out_seg) / @max(rms(out_seg), 1e-12),
        .fund_gain_db = fund_gain_db,
        .thd = thd,
        .alias_db = alias_db,
        .imd_db = imd_db,
        .spectral = sine,
        .stereo_delta_err = stereo_err,
    };
}

fn runCase(alloc: std.mem.Allocator, kind: []const u8, sr: f32, os: u8, amount: f32, adaptive: bool) !void {
    const seconds: f32 = 4.0;
    const n: usize = @intFromFloat(seconds * sr);
    const warm: usize = @intFromFloat(0.75 * sr);

    const in_l = try alloc.alloc(f32, n);
    defer alloc.free(in_l);
    const in_r = try alloc.alloc(f32, n);
    defer alloc.free(in_r);
    genSignal(kind, sr, n, in_l, in_r);

    const buf = try alloc.alloc(f32, n * 2);
    defer alloc.free(buf);
    for (0..n) |i| {
        buf[i * 2] = in_l[i];
        buf[i * 2 + 1] = in_r[i];
    }

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(true);
    v.setParam(@intFromEnum(vbe.ParamId.amount), amount);
    v.setParam(@intFromEnum(vbe.ParamId.oversample), @floatFromInt(os));
    v.setParam(@intFromEnum(vbe.ParamId.adaptive), if (adaptive) 1.0 else 0.0);

    v.processInterleaved(buf, 2, n);

    const out_l = try alloc.alloc(f32, n);
    defer alloc.free(out_l);
    const out_r = try alloc.alloc(f32, n);
    defer alloc.free(out_r);
    for (0..n) |i| {
        out_l[i] = buf[i * 2];
        out_r[i] = buf[i * 2 + 1];
    }

    const m = analyse(kind, sr, os, amount, n, in_l, in_r, out_l, out_r, warm);

    std.debug.print(
        "{{\"case\":\"{s}\",\"sr\":{d},\"os\":{d},\"amount\":{d:.2},\"adaptive\":{},"
        ++ "\"inRms\":{d:.6},\"outRms\":{d:.6},\"inPeak\":{d:.5},\"outPeak\":{d:.5},"
        ++ "\"inCrest\":{d:.2},\"outCrest\":{d:.2},\"spectral\":{},"
        ++ "\"fundGainDb\":{d:.2},\"thd\":{d:.4},\"aliasDb\":{d:.1},\"imdDb\":{d:.1},"
        ++ "\"stereoDeltaErr\":{e:.3}}}\n",
        .{
            kind, sr, os, amount, adaptive,
            m.in_rms, m.out_rms, m.in_peak, m.out_peak,
            m.in_crest, m.out_crest, m.spectral,
            m.fund_gain_db, m.thd, m.alias_db, m.imd_db,
            m.stereo_delta_err,
        },
    );
}

fn runBypass(alloc: std.mem.Allocator, sr: f32) !void {
    const n: usize = @intFromFloat(sr);
    const a = try alloc.alloc(f32, n * 2);
    defer alloc.free(a);
    for (0..n) |i| {
        a[i * 2] = 0.4 * @sin(@as(f32, @floatFromInt(i)) * 0.031);
        a[i * 2 + 1] = 0.4 * @cos(@as(f32, @floatFromInt(i)) * 0.017);
    }
    const b = try alloc.dupe(f32, a);
    defer alloc.free(b);

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(false);
    v.processInterleaved(b, 2, n);

    var max_err: f32 = 0.0;
    for (0..b.len) |i| max_err = @max(max_err, @abs(a[i] - b[i]));
    std.debug.print("{{\"case\":\"bypass\",\"sr\":{d},\"maxErr\":{e:.3},\"bitExact\":{}}}\n", .{ sr, max_err, max_err == 0.0 });
}

pub fn main(init: std.process.Init.Minimal) !void {
    var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena.deinit();
    const alloc = arena.allocator();

    var args = try std.process.Args.Iterator.initAllocator(init.args, alloc);
    defer args.deinit();
    _ = args.next();

    var sr: f32 = 44100.0;
    var os: u8 = 2;
    var amount: f32 = 0.52;
    var adaptive = true;

    if (args.next()) |s| {
        if (std.mem.eql(u8, s, "bench")) {
            var benchOs: u8 = 2;
            if (args.next()) |o| {
                const v = std.fmt.parseInt(u8, o, 10) catch 2;
                benchOs = if (v >= 4) 4 else if (v >= 2) 2 else 1;
            }
            try runBench(alloc, benchOs);
            return;
        }
        sr = try std.fmt.parseFloat(f32, s);
    }
    if (args.next()) |s| {
        const v = try std.fmt.parseInt(u8, s, 10);
        os = if (v >= 4) 4 else if (v >= 2) 2 else 1;
    }
    if (args.next()) |s| amount = try std.fmt.parseFloat(f32, s);
    if (args.next()) |s| adaptive = !std.mem.eql(u8, s, "0");

    try stdoutPrintHeader(sr, os, amount, adaptive);
    try runBypass(alloc, sr);

    const cases = [_][]const u8{
        "sine55",     "sine80",  "twoTone", "kick",
        "bassGuitar", "electronicBass", "music", "lowLevel",
        "nearSilence", "highCrest",
    };
    for (cases) |kind| {
        try runCase(alloc, kind, sr, os, amount, adaptive);
    }
}

fn stdoutPrintHeader(sr: f32, os: u8, amount: f32, adaptive: bool) !void {
    std.debug.print("{{\"header\":true,\"sr\":{d},\"os\":{d},\"amount\":{d:.2},\"adaptive\":{},\"latencySamples\":{d:.2}}}\n", .{
        sr, os, amount, adaptive, @as(f32, @floatFromInt(7)) / @as(f32, @floatFromInt(os)),
    });
}

// 只跑处理、不做测量，给外部计时用（Node 侧比较新旧 CPU 占用）。
fn runBench(alloc: std.mem.Allocator, os: u8) !void {
    const sr: f32 = 44100.0;
    const n: usize = 44100 * 4;
    const cases = [_][]const u8{
        "sine55",     "sine80",  "twoTone", "kick",
        "bassGuitar", "electronicBass", "music", "lowLevel",
        "nearSilence", "highCrest",
    };
    const buf = try alloc.alloc(f32, n * 2);
    defer alloc.free(buf);
    const in_l = try alloc.alloc(f32, n);
    defer alloc.free(in_l);
    const in_r = try alloc.alloc(f32, n);
    defer alloc.free(in_r);

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(true);
    v.setParam(@intFromEnum(vbe.ParamId.amount), 0.52);
    v.setParam(@intFromEnum(vbe.ParamId.oversample), @floatFromInt(os));

    for (cases) |kind| {
        genSignal(kind, sr, n, in_l, in_r);
        var i: usize = 0;
        while (i < n) : (i += 1) {
            buf[i * 2] = in_l[i];
            buf[i * 2 + 1] = in_r[i];
        }
        v.processInterleaved(buf, 2, n);
        v.reset();
    }
    std.debug.print("bench_done\n", .{});
}
