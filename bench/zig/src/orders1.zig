// A sales report: the same steps as the Nomen, Go and Rust versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
const std = @import("std");

const alloc = std.heap.c_allocator;
const Text = std.ArrayListUnmanaged(u8);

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

fn readOrders(csv: []const u8) !Customers {
    var customers: Customers = .empty;
    var places: std.StringHashMapUnmanaged(usize) = .empty;
    defer places.deinit(alloc);
    var lines = std.mem.tokenizeScalar(u8, csv, '\n');
    _ = lines.next();
    while (lines.next()) |line| {
        var fields = std.mem.splitScalar(u8, line, ',');
        _ = fields.next();
        const name = fields.next().?;
        _ = fields.next();
        const units = try std.fmt.parseInt(i64, fields.next().?, 10);
        const cents = units * try std.fmt.parseInt(i64, fields.next().?, 10);
        const place = try places.getOrPut(alloc, name);
        if (!place.found_existing) {
            place.value_ptr.* = customers.items.len;
            try customers.append(alloc, .{ .name = name });
        }
        const c = &customers.items[place.value_ptr.*];
        c.orders += 1;
        c.units += units;
        c.cents += cents;
        c.largest = @max(c.largest, cents);
    }
    return customers;
}

// Whether `a` comes before `b` in the report: more spent first, then by name.
fn before(_: void, a: Customer, b: Customer) bool {
    return a.cents > b.cents or
        a.cents == b.cents and std.mem.order(u8, a.name, b.name) == .lt;
}

fn report(customers: []Customer) !Text {
    var text: Text = .empty;
    std.mem.sortUnstable(Customer, customers, {}, before);
    for (customers, 1..) |c, rank| {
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
        defer customers.deinit(alloc);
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
