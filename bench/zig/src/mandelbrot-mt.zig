// mandelbrot-mt: the concurrent variant of mandelbrot1.zig: 64 row bands
// shared out to one thread per core.

const std = @import("std");
const md5 = std.crypto.hash.Md5;

const VEC_SIZE = 8;
const Lanes = [VEC_SIZE]f64;

const global_allocator = std.heap.c_allocator;

pub fn main(init: std.process.Init) !void {
    const n = try get_n(init);
    const size = (n + VEC_SIZE - 1) / VEC_SIZE * VEC_SIZE;
    const chunk_size = size / VEC_SIZE;
    const inv = 2.0 / @as(f64, @floatFromInt(size));
    const xloc = try global_allocator.alloc(Lanes, chunk_size);
    var i: usize = 0;
    while (i < chunk_size) : (i += 1) {
        const offset = i * VEC_SIZE;
        xloc[i] = Lanes{
            init_xloc(offset, inv),
            init_xloc(offset + 1, inv),
            init_xloc(offset + 2, inv),
            init_xloc(offset + 3, inv),
            init_xloc(offset + 4, inv),
            init_xloc(offset + 5, inv),
            init_xloc(offset + 6, inv),
            init_xloc(offset + 7, inv),
        };
    }

    var buf: [128]u8 = undefined;
    const header = std.fmt.bufPrint(&buf, "P4\n{d} {d}\n", .{ size, size }) catch unreachable;
    _ = std.c.write(1, header.ptr, header.len);

    // 64 row bands; one std.Thread per core takes bands from an atomic counter.
    const pixels = try global_allocator.alloc(u8, size * chunk_size);
    var shared = Shared{ .size = size, .chunk_size = chunk_size, .inv = inv, .xloc = xloc, .pixels = pixels, .band_rows = (size + 63) / 64 };
    const nthreads = @min(std.Thread.getCpuCount() catch 1, 64);
    var threads: [64]std.Thread = undefined;
    for (0..nthreads) |t| threads[t] = try std.Thread.spawn(.{}, worker, .{&shared});
    for (0..nthreads) |t| threads[t].join();

    var hash: [16]u8 = undefined;
    md5.hash(pixels, &hash, .{});
    var hexbuf: [33]u8 = undefined;
    const hexchars = "0123456789abcdef";
    var hi: usize = 0;
    while (hi < 16) : (hi += 1) {
        hexbuf[hi * 2] = hexchars[hash[hi] >> 4];
        hexbuf[hi * 2 + 1] = hexchars[hash[hi] & 0xf];
    }
    hexbuf[32] = '\n';
    _ = std.c.write(1, &hexbuf, 33);
}

const Shared = struct {
    size: usize,
    chunk_size: usize,
    inv: f64,
    xloc: []const Lanes,
    pixels: []u8,
    band_rows: usize,
    next: std.atomic.Value(usize) = std.atomic.Value(usize).init(0),
};

fn worker(s: *Shared) void {
    while (true) {
        const y0 = s.next.fetchAdd(s.band_rows, .monotonic);
        if (y0 >= s.size) break;
        const y1 = @min(y0 + s.band_rows, s.size);
        var y = y0;
        while (y < y1) : (y += 1) {
            const ci = @as(f64, @floatFromInt(y)) * s.inv - 1.0;
            var x: usize = 0;
            while (x < s.chunk_size) : (x += 1) {
                s.pixels[y * s.chunk_size + x] = mbrot8(s.xloc[x], ci);
            }
        }
    }
}

fn mbrot8(cr: Lanes, ci: f64) u8 {
    var zr: [VEC_SIZE]f64 = @splat(0.0);
    var zi: [VEC_SIZE]f64 = @splat(0.0);
    var tr: [VEC_SIZE]f64 = @splat(0.0);
    var ti: [VEC_SIZE]f64 = @splat(0.0);

    for (0..10) |_| {
        for (0..5) |_| {
            for (0..VEC_SIZE) |l| {
                const zi1 = (zr[l] + zr[l]) * zi[l] + ci;
                const zr1 = tr[l] - ti[l] + cr[l];
                zi[l] = zi1;
                zr[l] = zr1;
                tr[l] = zr1 * zr1;
                ti[l] = zi1 * zi1;
            }
        }
        var inside = false;
        for (0..VEC_SIZE) |l| {
            if (tr[l] + ti[l] <= 4.0) {
                inside = true;
                break;
            }
        }
        if (!inside) return 0;
    }
    var accu: u8 = 0;
    for (0..VEC_SIZE) |l| {
        if (tr[l] + ti[l] <= 4.0) {
            const lhs: u8 = 0x80;
            accu |= (lhs >> @as(u3, @intCast(l)));
        }
    }
    return accu;
}

fn init_xloc(i: usize, inv: f64) f64 {
    return @as(f64, @floatFromInt(i)) * inv - 1.5;
}

fn get_n(init: std.process.Init) !usize {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const arg = arg_iter.next() orelse return 200;
    return try std.fmt.parseInt(usize, arg, 10);
}
