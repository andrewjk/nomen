const std = @import("std");
const json = std.json;

// json-serde (untyped): parse the GeoJSON document into a std.json.Value
// tree and re-serialize it — the DOM counterpart to json-serde-typed1.zig's
// parseFromSlice(GeoData) typed decode. The path argument is used as-is.

// Workload (same as the Nomen version): parse + serialize once and print the
// serialized length, then parse + serialize n more times, dropping each
// document, and print the summed lengths. Earlier versions kept all n
// documents alive, serialized them as one array and md5-hashed it, which
// measured a different (retaining) workload than Nomen's.
pub fn main(init: std.process.Init) !void {
	const io = init.io;
	const gpa = init.gpa;
	const arena = init.arena.allocator();

	var out_buffer: [4096]u8 = undefined;
	var stdout = std.Io.File.stdout().writer(io, &out_buffer);

	const args = try std.process.Args.toSlice(init.minimal.args, arena);
	const path: []const u8 = if (args.len > 1) args[1] else "sample.json";
	var n: usize = 3;
	if (args.len > 2) {
		n = std.fmt.parseInt(usize, args[2], 10) catch 3;
	}

	const cwd = std.Io.Dir.cwd();
	const json_str = try cwd.readFileAlloc(io, path, gpa, .unlimited);
	defer gpa.free(json_str);

	// Parse once and serialize.
	{
		const parsed = try json.parseFromSlice(std.json.Value, gpa, json_str, .{});
		defer parsed.deinit();
		const serialized = try std.json.Stringify.valueAlloc(gpa, parsed.value, .{});
		defer gpa.free(serialized);
		try stdout.interface.print("{d}\n", .{serialized.len});
	}

	// Re-parse and re-serialize n times, dropping each document.
	var total: usize = 0;
	var i: usize = 0;
	while (i < n) : (i += 1) {
		const parsed = try json.parseFromSlice(std.json.Value, gpa, json_str, .{});
		defer parsed.deinit();
		const serialized = try std.json.Stringify.valueAlloc(gpa, parsed.value, .{});
		defer gpa.free(serialized);
		total += serialized.len;
	}
	try stdout.interface.print("{d}\n", .{total});

	try stdout.interface.flush();
}
