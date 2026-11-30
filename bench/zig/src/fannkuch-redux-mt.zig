// fannkuch-redux-mt: the concurrent variant of fannkuch-redux1.zig. The n!
// permutations split into 720 even-sized chunks (as in the Mazurov Go
// program); one std.Thread per core takes chunks from an atomic counter.

const std = @import("std");

const MAX_N = 16;

const Result = struct { checksum: i64, max_flips: i64 };

// One chunk of permutations [idx_min, idx_max) (idx_min even), as in the
// Mazurov Go program: unrank the first permutation, then walk the rest with
// the count-based next-permutation step.
fn fannkuch(n: usize, fact: []const usize, idx_min: usize, idx_max: usize) Result {
    var p: [MAX_N]usize = undefined;
    var pp: [MAX_N]usize = undefined;
    var count: [MAX_N]usize = [_]usize{0} ** MAX_N;

    for (0..MAX_N) |i| p[i] = i;
    var idx = idx_min;
    var i: usize = n - 1;
    while (i > 0) : (i -= 1) {
        const d = idx / fact[i];
        count[i] = d;
        idx %= fact[i];
        pp = p;
        var j: usize = 0;
        while (j <= i) : (j += 1) {
            p[j] = if (j + d <= i) pp[j + d] else pp[j + d - i - 1];
        }
    }

    var max_flips: i64 = 1;
    var checksum: i64 = 0;
    idx = idx_min;
    var sign = true;
    while (true) : (sign = !sign) {
        var first = p[0];
        if (first != 0) {
            var flips: i64 = 1;
            if (p[first] != 0) {
                pp = p;
                var p0 = first;
                while (true) {
                    flips += 1;
                    var lo: usize = 1;
                    var hi: usize = p0 - 1;
                    while (lo < hi) : ({
                        lo += 1;
                        hi -= 1;
                    }) {
                        std.mem.swap(usize, &pp[lo], &pp[hi]);
                    }
                    const t = pp[p0];
                    pp[p0] = p0;
                    p0 = t;
                    if (pp[p0] == 0) break;
                }
            }
            max_flips = @max(max_flips, flips);
            if (sign) checksum += flips else checksum -= flips;
        }

        idx += 1;
        if (idx == idx_max) break;

        // Next permutation.
        if (sign) {
            p[0] = p[1];
            p[1] = first;
        } else {
            std.mem.swap(usize, &p[1], &p[2]);
            var k: usize = 2;
            while (true) : (k += 1) {
                count[k] += 1;
                if (count[k] <= k) break;
                count[k] = 0;
                var j: usize = 0;
                while (j <= k) : (j += 1) p[j] = p[j + 1];
                p[k + 1] = first;
                first = p[0];
            }
        }
    }
    return .{ .checksum = checksum, .max_flips = max_flips };
}

fn factorials(n: usize) [MAX_N + 1]usize {
    var fact: [MAX_N + 1]usize = undefined;
    fact[0] = 1;
    var i: usize = 1;
    while (i <= n) : (i += 1) fact[i] = fact[i - 1] * i;
    return fact;
}

fn printResult(n: usize, r: Result) void {
    var buf: [256]u8 = undefined;
    const msg = std.fmt.bufPrint(&buf, "{d}\nPfannkuchen({d}) = {d}\n", .{ r.checksum, n, r.max_flips }) catch unreachable;
    _ = std.c.write(1, msg.ptr, msg.len);
}

fn getN(init: std.process.Init) !usize {
    var arg_iter = try std.process.Args.iterateAllocator(init.minimal.args, init.gpa);
    defer arg_iter.deinit();
    _ = arg_iter.skip();
    const arg = arg_iter.next() orelse return 10;
    return try std.fmt.parseInt(usize, arg, 10);
}

const Shared = struct {
    n: usize,
    fact: [MAX_N + 1]usize,
    chunk: usize,
    next: std.atomic.Value(usize) = std.atomic.Value(usize).init(0),
};

fn worker(s: *Shared, out: *Result) void {
    var r = Result{ .checksum = 0, .max_flips = 0 };
    const total = s.fact[s.n];
    while (true) {
        const lo = s.next.fetchAdd(s.chunk, .monotonic);
        if (lo >= total) break;
        const c = fannkuch(s.n, &s.fact, lo, @min(lo + s.chunk, total));
        r.checksum += c.checksum;
        r.max_flips = @max(r.max_flips, c.max_flips);
    }
    out.* = r;
}

pub fn main(init: std.process.Init) !void {
    const n = try getN(init);
    var s = Shared{ .n = n, .fact = factorials(n), .chunk = 0 };
    const nchunks = 720;
    s.chunk = (s.fact[n] + nchunks - 1) / nchunks;
    s.chunk += s.chunk % 2;

    const nthreads = @min(std.Thread.getCpuCount() catch 1, 64);
    var threads: [64]std.Thread = undefined;
    var results: [64]Result = undefined;
    for (0..nthreads) |t| {
        threads[t] = try std.Thread.spawn(.{}, worker, .{ &s, &results[t] });
    }
    var total = Result{ .checksum = 0, .max_flips = 0 };
    for (0..nthreads) |t| {
        threads[t].join();
        total.checksum += results[t].checksum;
        total.max_flips = @max(total.max_flips, results[t].max_flips);
    }
    printResult(n, total);
}
