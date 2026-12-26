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

const Counts = std.StringHashMapUnmanaged(i64);
const Entry = struct { word: []const u8, count: i64 };

// How often each word of a lower-case text occurs.
fn countWords(text: []const u8) !Counts {
    var counts: Counts = .empty;
    var words = std.mem.tokenizeAny(u8, text, " ,.\n");
    while (words.next()) |word| {
        const entry = try counts.getOrPutValue(alloc, word, 0);
        entry.value_ptr.* += 1;
    }
    return counts;
}

fn before(_: void, a: Entry, b: Entry) bool {
    return a.count > b.count or
        a.count == b.count and std.mem.order(u8, a.word, b.word) == .lt;
}

// The most frequent words, by count and then alphabetically.
fn printTop(counts: *const Counts, top: usize, out: *Text) !void {
    var entries: std.ArrayListUnmanaged(Entry) = .empty;
    defer entries.deinit(alloc);
    var it = counts.iterator();
    while (it.next()) |e| {
        try entries.append(alloc, .{ .word = e.key_ptr.*, .count = e.value_ptr.* });
    }
    std.mem.sortUnstable(Entry, entries.items, {}, before);
    for (entries.items[0..@min(top, entries.items.len)]) |e| {
        var buf: [128]u8 = undefined;
        try out.appendSlice(alloc, try std.fmt.bufPrint(&buf, "{s} {d}\n", .{ e.word, e.count }));
    }
}

pub fn main(init: std.process.Init) !void {
    const words = try arg(init, 1);
    const passes = try arg(init, 2);
    var text = try makeText(words);
    defer text.deinit(alloc);
    const lower = try alloc.alloc(u8, text.items.len);
    defer alloc.free(lower);
    var distinct: usize = 0;
    var out: Text = .empty;
    defer out.deinit(alloc);
    for (1..passes + 1) |pass| {
        var counts = try countWords(std.ascii.lowerString(lower, text.items));
        defer counts.deinit(alloc);
        distinct += counts.count();
        if (pass == passes) try printTop(&counts, 10, &out);
    }
    var buf: [128]u8 = undefined;
    const line = try std.fmt.bufPrint(&buf, "{d} bytes, {d} words\n", .{ text.items.len, distinct });
    try out.appendSlice(alloc, line);
    _ = std.c.write(1, out.items.ptr, out.items.len);
}
