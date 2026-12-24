import type BuildResult from "../../src/types/BuildResult.ts";

const FRAMEWORKS = ["CoreGraphics", "Foundation", "AppKit"];

const OBJC_RE = /\bobjc_msgSend\b|\bobjc_getClass\b|\bsel_registerName\b/;

/**
 * The clang arguments that link the Apple frameworks (none off Apple platforms).
 *
 * A library is loaded at every launch whether it is used or not, and loading
 * AppKit doubles the launch time of a small console program and quadruples its
 * memory. So the linker drops the libraries no symbol comes from (a
 * `foreign func` into CoreGraphics still keeps it). It can't be asked to in a
 * program that calls Objective-C, which finds its classes by name at run time
 * and may refer to no symbol of the framework that has them.
 */
export function apple_link_flags(
	platform: string,
	result: Partial<Pick<BuildResult, "code" | "headers" | "companion">>,
): string[] {
	if (platform !== "macos" && platform !== "ios") return [];
	const uses_objc = [result.code, result.headers, result.companion].some(
		(text) => !!text && OBJC_RE.test(text),
	);
	return [
		...(uses_objc ? [] : ["-Wl,-dead_strip_dylibs"]),
		...FRAMEWORKS.flatMap((name) => ["-framework", name]),
		"-lobjc",
	];
}
