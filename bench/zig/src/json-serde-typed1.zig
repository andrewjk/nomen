const std = @import("std");
const json = std.json;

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
		const parsed = try json.parseFromSlice(GeoData, gpa, json_str, .{});
		defer parsed.deinit();
		const serialized = try std.json.Stringify.valueAlloc(gpa, parsed.value, .{});
		defer gpa.free(serialized);
		try stdout.interface.print("{d}\n", .{serialized.len});
	}

	// Re-parse and re-serialize n times, dropping each document.
	var total: usize = 0;
	var i: usize = 0;
	while (i < n) : (i += 1) {
		const parsed = try json.parseFromSlice(GeoData, gpa, json_str, .{});
		defer parsed.deinit();
		const serialized = try std.json.Stringify.valueAlloc(gpa, parsed.value, .{});
		defer gpa.free(serialized);
		total += serialized.len;
	}
	try stdout.interface.print("{d}\n", .{total});

	try stdout.interface.flush();
}

const GeoData = struct {
	type: []const u8,
	features: []const Feature,
};
const Feature = struct {
	type: []const u8,
	properties: Properties,
	geometry: Geometry,
};
const Properties = struct { name: []const u8 };
const Geometry = struct {
	type: []const u8,
	coordinates: []const []const [2]f64,

	// Custom serialization to emit coordinates compactly (no inner spaces),
	// matching the reference checksum.
	pub fn jsonStringify(self: Geometry, jw: anytype) !void {
		try jw.beginWriteRaw();
		const w = jw.writer;
		try w.print("{{\"type\":\"{s}\",\"coordinates\":[", .{self.type});
		for (self.coordinates, 0..) |row, rowi| {
			if (rowi != 0) try w.writeAll(",");
			try w.writeAll("[");
			for (row, 0..) |col, coli| {
				if (coli != 0) try w.writeAll(",");
				try w.print("[{d},{d}]", .{ col[0], col[1] });
			}
			try w.writeAll("]");
		}
		try w.writeAll("]}");
		jw.endWriteRaw();
	}
};
