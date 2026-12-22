// A sales report: the same steps as the Nomen, Go and Rust versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
const std = @import("std");

const alloc = std.heap.c_allocator;
const Text = std.ArrayListUnmanaged(u8);
const Strings = std.ArrayListUnmanaged([]const u8);
const Places = std.ArrayListUnmanaged(usize);

const Customer = struct {
    name: []const u8,
    orders: i64 = 0,
    units: i64 = 0,
    cents: i64 = 0,
    largest: i64 = 0,
};

const Customers = std.ArrayListUnmanaged(Customer);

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

fn print(text: *Text, comptime format: []const u8, values: anytype) !void {
    var buf: [256]u8 = undefined;
    try text.appendSlice(alloc, try std.fmt.bufPrint(&buf, format, values));
}

fn makeCsv(count: usize) !Text {
    var csv: Text = .empty;
    try csv.appendSlice(alloc, "id,customer,product,quantity,cents\n");
    var seed: i64 = 42;
    for (0..count) |id| {
        const customer: u64 = @intCast(next(&seed, 2000));
        const product: u64 = @intCast(next(&seed, 500));
        const quantity: u64 = @intCast(next(&seed, 9) + 1);
        const cents: u64 = @intCast(next(&seed, 20000) + 99);
        try print(&csv, "{d},customer-{d},{d},{d},{d}\n", .{ id, customer, product, quantity, cents });
    }
    return csv;
}

// Lines and fields are owned strings, as `split` gives in the Nomen version.
fn split(text: []const u8, separator: u8) !Strings {
    var parts: Strings = .empty;
    var it = std.mem.splitScalar(u8, text, separator);
    while (it.next()) |part| try parts.append(alloc, try alloc.dupe(u8, part));
    return parts;
}

fn freeStrings(parts: *Strings) void {
    for (parts.items) |part| alloc.free(part);
    parts.deinit(alloc);
}

fn readOrders(csv: []const u8) !Customers {
    var customers: Customers = .empty;
    var places: std.StringHashMapUnmanaged(usize) = .empty;
    defer {
        var keys = places.keyIterator();
        while (keys.next()) |key| alloc.free(key.*);
        places.deinit(alloc);
    }
    var lines = try split(csv, '\n');
    defer freeStrings(&lines);
    for (lines.items[1..]) |line| {
        var fields = try split(line, ',');
        defer freeStrings(&fields);
        if (fields.items.len == 5) {
            const name = fields.items[1];
            const units = try std.fmt.parseInt(i64, fields.items[3], 10);
            const cents = units * try std.fmt.parseInt(i64, fields.items[4], 10);
            const place = places.get(name) orelse new: {
                const at = customers.items.len;
                try places.put(alloc, try alloc.dupe(u8, name), at);
                try customers.append(alloc, .{ .name = try alloc.dupe(u8, name) });
                break :new at;
            };
            const c = &customers.items[place];
            c.orders += 1;
            c.units += units;
            c.cents += cents;
            if (cents > c.largest) c.largest = cents;
        }
    }
    return customers;
}

// Whether `a` comes before `b` in the report: more spent first, then by name.
fn before(a: *const Customer, b: *const Customer) bool {
    return a.cents > b.cents or
        a.cents == b.cents and std.mem.order(u8, a.name, b.name) == .lt;
}

// Merge sort of the customers' places, by the report's order. Takes `order`.
fn sort(customers: []const Customer, taken: Places) !Places {
    var order = taken;
    if (order.items.len < 2) return order;
    const half = order.items.len / 2;
    var left: Places = .empty;
    var right: Places = .empty;
    for (order.items, 0..) |place, i| {
        if (i < half) try left.append(alloc, place) else try right.append(alloc, place);
    }
    order.deinit(alloc);
    var a = try sort(customers, left);
    defer a.deinit(alloc);
    var b = try sort(customers, right);
    defer b.deinit(alloc);
    var sorted: Places = .empty;
    var i: usize = 0;
    var j: usize = 0;
    while (i < a.items.len or j < b.items.len) {
        const take_left = j == b.items.len or i < a.items.len and
            before(&customers[a.items[i]], &customers[b.items[j]]);
        if (take_left) {
            try sorted.append(alloc, a.items[i]);
            i += 1;
        } else {
            try sorted.append(alloc, b.items[j]);
            j += 1;
        }
    }
    return sorted;
}

fn report(customers: []const Customer) !Text {
    var text: Text = .empty;
    var order: Places = .empty;
    for (0..customers.len) |i| try order.append(alloc, i);
    var sorted = try sort(customers, order);
    defer sorted.deinit(alloc);
    for (sorted.items, 1..) |place, rank| {
        const c = &customers[place];
        const spent = @as(f64, @floatFromInt(c.cents)) / 100;
        const average = spent / @as(f64, @floatFromInt(c.orders));
        const orders: u64 = @intCast(c.orders);
        const units: u64 = @intCast(c.units);
        try print(&text, "{d:>5} {s:<14} {d:>6} {d:>7} {d:>14.2} {d:>10.2}\n", .{
            rank, c.name, orders, units, spent, average,
        });
    }
    return text;
}

pub fn main(init: std.process.Init) !void {
    const count = try arg(init, 1);
    const passes = try arg(init, 2);
    var csv = try makeCsv(count);
    defer csv.deinit(alloc);
    var bytes: usize = 0;
    var out: Text = .empty;
    defer out.deinit(alloc);
    for (0..passes) |pass| {
        var customers = try readOrders(csv.items);
        defer {
            for (customers.items) |c| alloc.free(c.name);
            customers.deinit(alloc);
        }
        var text = try report(customers.items);
        defer text.deinit(alloc);
        bytes += text.items.len;
        if (pass == passes - 1) {
            try out.appendSlice(alloc, text.items[0..@min(640, text.items.len)]);
        }
    }
    try print(&out, "{d} bytes read, {d} written\n", .{ csv.items.len, bytes });
    _ = std.c.write(1, out.items.ptr, out.items.len);
}
