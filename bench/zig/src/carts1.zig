// Shopping carts: the same steps as the Nomen, Go and Rust versions. Each cart
// counts its items in a small map and collects their categories in a small set.
const std = @import("std");

const alloc = std.heap.c_allocator;
const products = 512;

fn next(seed: *i64, below: i64) i64 {
    seed.* = @rem(seed.* * 1103515245 + 12345, 2147483648);
    return @rem(@divTrunc(seed.*, 65536), below);
}

fn cartTotal(seed: *i64, prices: []const i64) !i64 {
    var counts: std.AutoHashMapUnmanaged(i64, i64) = .empty;
    defer counts.deinit(alloc);
    const shelf = next(seed, products - 16);
    const steps: usize = @intCast(2 + next(seed, 14));
    for (0..steps) |_| {
        const product = shelf + next(seed, 16);
        if (next(seed, 5) == 0) {
            _ = counts.remove(product);
        } else {
            const entry = try counts.getOrPutValue(alloc, product, 0);
            entry.value_ptr.* += 1;
        }
    }
    var categories: std.AutoHashMapUnmanaged(i64, void) = .empty;
    defer categories.deinit(alloc);
    var total: i64 = 0;
    var it = counts.iterator();
    while (it.next()) |entry| {
        const product = entry.key_ptr.*;
        total += prices[@intCast(product)] * entry.value_ptr.*;
        try categories.put(alloc, @rem(product, 7), {});
    }
    // Two offers: one for a category, one for having the shelf's first product.
    if (categories.contains(3)) total -= @divTrunc(total, 10);
    if ((counts.get(shelf) orelse 0) > 1) total -= 50;
    return total + @as(i64, categories.count());
}

pub fn main(init: std.process.Init) !void {
    var it = try init.minimal.args.iterateAllocator(alloc);
    defer it.deinit();
    _ = it.next();
    const carts = try std.fmt.parseInt(usize, it.next().?, 10);
    var seed: i64 = 42;
    var prices: [products]i64 = undefined;
    for (&prices) |*price| price.* = 100 + next(&seed, 5000);
    var total: i64 = 0;
    for (0..carts) |_| total += try cartTotal(&seed, &prices);
    var buf: [32]u8 = undefined;
    const line = try std.fmt.bufPrint(&buf, "{d}\n", .{total});
    _ = std.c.write(1, line.ptr, line.len);
}
