// Word frequencies: the same steps as the Nomen, Go and Rust versions. Each
// pass lower-cases the text, splits it into words and counts each one in a map.
const std = @import("std");

const alloc = std.heap.c_allocator;
const Text = std.ArrayListUnmanaged(u8);

fn arg(init: std.process.Init, n: usize) !usize {
    var it = try init.minimal.args.iterateAllocator(alloc);
    defer it.deinit();
    var i: usize = 0;
    while (i < n) : (i += 1) _ = it.next();
    return std.fmt.parseInt(usize, it.next().?, 10);
}

fn next(seed: *i64, below: i64) i64 {
    seed.* = @rem(seed.* * 1103515245 + 12345, 2147483648);
    return @rem(@divTrunc(seed.*, 65536), below);
}

// The word for a number: two letters for each digit in base 20.
fn appendWord(text: *Text, number: i64, capital: bool) !void {
    const first = "bcdfghjklmnprstvwzbd";
    const second = "aeiouaeiouaeiouaeiou";
    var n: usize = @intCast(number);
    var upper = capital;
    while (true) {
        const d = n % 20;
        try text.append(alloc, if (upper) first[d] - 32 else first[d]);
        upper = false;
        try text.append(alloc, second[d]);
        n /= 20;
        if (n == 0) return;
    }
}

fn makeText(words: usize) !Text {
    var text: Text = .empty;
    var seed: i64 = 42;
    for (0..words) |i| {
        const a = next(&seed, 8000);
        const b = next(&seed, 8000);
        try appendWord(&text, @divTrunc(a * b, 8000), i % 12 == 0);
        const end = if (i % 12 == 11) ".\n" else if (i % 5 == 4) ", " else " ";
        try text.appendSlice(alloc, end);
    }
    return text;
}

// The map owns the counted words, and the list its own copies.
const Counts = struct {
    words: std.ArrayListUnmanaged([]const u8) = .empty,
    counts: std.StringHashMapUnmanaged(i64) = .empty,

    fn add(self: *Counts, word: []const u8) !void {
        if (!self.counts.contains(word)) try self.words.append(alloc, try alloc.dupe(u8, word));
        const entry = try self.counts.getOrPut(alloc, word);
        if (entry.found_existing) {
            alloc.free(word);
        } else {
            entry.value_ptr.* = 0;
        }
        entry.value_ptr.* += 1;
    }

    fn deinit(self: *Counts) void {
        for (self.words.items) |word| alloc.free(word);
        self.words.deinit(alloc);
        var keys = self.counts.keyIterator();
        while (keys.next()) |key| alloc.free(key.*);
        self.counts.deinit(alloc);
    }
};

fn countWords(text: []const u8) !Counts {
    var found = Counts{};
    const lower = try std.ascii.allocLowerString(alloc, text);
    defer alloc.free(lower);
    var start: usize = 0;
    for (lower, 0..) |c, i| {
        if (c < 'a' or c > 'z') {
            if (start < i) try found.add(try alloc.dupe(u8, lower[start..i]));
            start = i + 1;
        }
    }
    if (start < lower.len) try found.add(try alloc.dupe(u8, lower[start..]));
    return found;
}

// The most frequent words, by count and then alphabetically.
fn printTop(found: *const Counts, top: usize, out: *Text) !void {
    var last_count: i64 = std.math.maxInt(i64);
    var last: []const u8 = "";
    for (0..top) |_| {
        var best: i64 = 0;
        var best_word: []const u8 = "";
        for (found.words.items) |word| {
            const count = found.counts.get(word) orelse 0;
            const after = count < last_count or
                count == last_count and std.mem.order(u8, word, last) == .gt;
            if (after and (count > best or
                count == best and std.mem.order(u8, word, best_word) == .lt))
            {
                best = count;
                best_word = word;
            }
        }
        var buf: [128]u8 = undefined;
        try out.appendSlice(alloc, try std.fmt.bufPrint(&buf, "{s} {d}\n", .{ best_word, best }));
        last_count = best;
        last = best_word;
    }
}

pub fn main(init: std.process.Init) !void {
    const words = try arg(init, 1);
    const passes = try arg(init, 2);
    var text = try makeText(words);
    defer text.deinit(alloc);
    var distinct: usize = 0;
    for (1..passes) |_| {
        var found = try countWords(text.items);
        defer found.deinit();
        distinct += found.words.items.len;
    }
    var found = try countWords(text.items);
    defer found.deinit();
    var out: Text = .empty;
    defer out.deinit(alloc);
    try printTop(&found, 10, &out);
    var buf: [128]u8 = undefined;
    const total = distinct + found.words.items.len;
    const line = try std.fmt.bufPrint(&buf, "{d} bytes, {d} words\n", .{ text.items.len, total });
    try out.appendSlice(alloc, line);
    _ = std.c.write(1, out.items.ptr, out.items.len);
}
