// spectral-norm-mt: the concurrent variant of spectral-norm1.zig. Every
// matrix-vector product splits its rows into 128-row bands shared out to one
// thread per core.

// From https://github.com/tiehuis/zig-benchmarks-game/blob/master/src/spectral-norm.zig

const std = @import("std");

const global_allocator = std.heap.c_allocator;

fn eval_a(i: usize, j: usize) f64 {
    return @floatFromInt((i + j) * (i + j + 1) / 2 + i + 1);
}

const BAND = 128;

const Job = struct {
    au: []f64,
    u: []const f64,
    transpose: bool,
    next: std.atomic.Value(usize) = std.atomic.Value(usize).init(0),
};

fn worker(job: *Job) void {
    const n = job.au.len;
    while (true) {
        const lo = job.next.fetchAdd(BAND, .monotonic);
        if (lo >= n) break;
        const hi = @min(lo + BAND, n);
        var i = lo;
        while (i < hi) : (i += 1) {
            var a: f64 = 0.0;
            var j: usize = 0;
            while (j < n) : (j += 1) {
                if (job.transpose) {
                    a += job.u[j] / eval_a(j, i);
                } else {
                    a += job.u[j] / eval_a(i, j);
                }
            }
            job.au[i] = a;
        }
    }
}

// One product: one thread per core, this one included, takes 128-row bands
// from an atomic counter; the product joins before returning.
fn eval_a_times_u(transpose: bool, au: []f64, u: []const f64) void {
    var job = Job{ .au = au, .u = u, .transpose = transpose };
    const nthreads = @min(std.Thread.getCpuCount() catch 1, 64);
    var threads: [64]std.Thread = undefined;
    var spawned: usize = 0;
    while (spawned + 1 < nthreads) : (spawned += 1) {
        threads[spawned] = std.Thread.spawn(.{}, worker, .{&job}) catch break;
    }
    worker(&job);
    for (threads[0..spawned]) |t| t.join();
}

fn eval_ata_times_u(atau: []f64, u: []const f64, scratch: []f64) void {
    std.debug.assert(atau.len == u.len and u.len == scratch.len);

    eval_a_times_u(false, scratch, u);
    eval_a_times_u(true, atau, scratch);
}

pub fn main(init: std.process.Init) !void {
    var buf: [64]u8 = undefined;
    const n = try get_n(init);

    const u = try global_allocator.alloc(f64, n);
    const v = try global_allocator.alloc(f64, n);
    const scratch = try global_allocator.alloc(f64, n);

    for (u) |*e| {
        e.* = 1;
    }

    var i: usize = 0;
    while (i < 10) : (i += 1) {
        eval_ata_times_u(v, u, scratch);
        eval_ata_times_u(u, v, scratch);
    }

    var vbv: f64 = 0;
    var vv: f64 = 0;

    var j: usize = 0;
    while (j < n) : (j += 1) {
        vbv += u[j] * v[j];
        vv += v[j] * v[j];
    }

    const msg = std.fmt.bufPrint(&buf, "{d:.9}\n", .{std.math.sqrt(vbv / vv)}) catch unreachable;
    _ = std.c.write(1, msg.ptr, msg.len);
}

fn get_n(init: std.process.Init) !usize {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const arg = arg_iter.next() orelse return 100;
    return try std.fmt.parseInt(usize, arg, 10);
}
