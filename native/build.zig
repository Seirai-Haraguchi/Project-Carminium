
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const is_windows = target.result.os.tag == .windows;
    const is_linux = target.result.os.tag == .linux;
    const is_macos = target.result.os.tag == .macos;

    const mod = b.createModule(.{
        .root_source_file = b.path("carminium_audio.zig"),
        .target = target,
        .optimize = optimize,
    });

    // 虚拟低音 DSP 单独成模块，单元测试与离线测量都能直接编译它，不必带音频设备。
    const vbe_mod = b.createModule(.{
        .root_source_file = b.path("vbe.zig"),
        .target = target,
        .optimize = optimize,
    });

    const lib = b.addLibrary(.{
        .name = "carminium_audio",
        .root_module = mod,
        .linkage = .dynamic,
    });

    mod.addCSourceFile(.{
        .file = b.path("miniaudio_impl.c"),
        .flags = &.{
            "-std=c11",
            "-DMA_NO_ENCODING",
            "-DMA_NO_GENERATION",
            "-DMA_NO_DECODING",
        },
    });

    mod.addIncludePath(b.path("."));

    mod.link_libc = true;

    if (is_windows) {
        mod.linkSystemLibrary("ole32", .{});
        mod.linkSystemLibrary("ksuser", .{});
        mod.linkSystemLibrary("avrt", .{});
        mod.linkSystemLibrary("winmm", .{});
    }

    if (is_linux) {
        mod.linkSystemLibrary("asound", .{});
        mod.linkSystemLibrary("pulse", .{});
        mod.linkSystemLibrary("m", .{});
        mod.linkSystemLibrary("dl", .{});
        mod.linkSystemLibrary("pthread", .{});
    }

    if (is_macos) {
        // CoreAudio / AudioToolbox / CoreFoundation are macOS frameworks, not
        // plain system libraries: `-lCoreAudio` cannot be resolved by ld64.
        // linkFramework emits the required `-framework <name>` flags.
        mod.linkFramework("CoreAudio", .{});
        mod.linkFramework("AudioToolbox", .{});
        mod.linkFramework("CoreFoundation", .{});
        mod.linkSystemLibrary("pthread", .{});

        // Hosted CI runners do not always populate Zig's native framework
        // search paths (the error is "unable to find framework 'CoreAudio'.
        // searched paths: none"). The workflow passes the SDK explicitly with
        // -Dmacos-sdk so both the C headers and the linker find the frameworks.
        if (b.option([]const u8, "macos-sdk", "Path to the macOS SDK")) |sdk| {
            mod.addSystemIncludePath(.{ .cwd_relative = b.fmt("{s}/usr/include", .{sdk}) });
            mod.addLibraryPath(.{ .cwd_relative = b.fmt("{s}/usr/lib", .{sdk}) });
            mod.addSystemFrameworkPath(.{ .cwd_relative = b.fmt("{s}/System/Library/Frameworks", .{sdk}) });
        }
    }

    mod.addCMacro("MA_NO_ENCODING", "");
    mod.addCMacro("MA_NO_GENERATION", "");
    mod.addCMacro("MA_NO_DECODING", "");

    b.installArtifact(lib);

    const test_step = b.step("test", "VBE DSP 单元测试（无需音频设备）");
    const vbe_tests = b.addTest(.{ .root_module = vbe_mod });
    test_step.dependOn(&b.addRunArtifact(vbe_tests).step);

    const bench_step = b.step("vbe-bench", "离线渲染 VBE 指标（JSON 行）");
    const bench_mod = b.createModule(.{
        .root_source_file = b.path("tools/vbe_bench.zig"),
        .target = target,
        .optimize = optimize,
        .imports = &.{
            .{ .name = "vbe", .module = vbe_mod },
        },
    });
    const bench_exe = b.addExecutable(.{
        .name = "vbe_bench",
        .root_module = bench_mod,
    });
    const install_bench = b.addInstallArtifact(bench_exe, .{});
    bench_step.dependOn(&install_bench.step);
    bench_step.dependOn(&b.addRunArtifact(bench_exe).step);

    const copy_step = b.step("copy", "ネイティブライブラリを electron/bin/{win32,linux,darwin}/ にコピー（プラットフォーム別サブディレクトリ）");
    const dest_subdir = if (is_windows) "win32" else if (is_linux) "linux" else if (is_macos) "darwin" else "other";
    const dest_file = if (is_windows) "carminium_audio.dll" else if (is_linux) "carminium_audio.so" else if (is_macos) "carminium_audio.dylib" else "carminium_audio.unknown";
    const dest_rel = b.fmt("../../../electron/bin/{s}/{s}", .{ dest_subdir, dest_file });
    const copy_lib = b.addInstallBinFile(lib.getEmittedBin(), dest_rel);
    copy_step.dependOn(&copy_lib.step);
    copy_step.dependOn(&lib.step);

    const legacy_step = b.step("copy-legacy", "旧構成 electron/bin 直下にもコピー");
    const legacy_dest = if (is_windows) "../../../electron/bin/carminium_audio.dll" else if (is_linux) "../../../electron/bin/carminium_audio.so" else if (is_macos) "../../../electron/bin/carminium_audio.dylib" else "../../../electron/bin/carminium_audio.unknown";
    const copy_legacy = b.addInstallBinFile(lib.getEmittedBin(), legacy_dest);
    legacy_step.dependOn(&copy_legacy.step);
    legacy_step.dependOn(&lib.step);

    b.getInstallStep().dependOn(&lib.step);
}
