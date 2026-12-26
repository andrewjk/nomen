import fs from "node:fs";
// Split out of test/emit_nir.test.ts, then one test PER benchmark file:
// the tests are registered dynamically from bench/nomen so a new benchmark is
// covered automatically (no registry to update), while each file gets its own
// test — per-test timeout headroom, a failure name that says which benchmark
// broke, and no early-abort hiding later failures. Shared byte-identity
// harness: ./_helpers.ts.
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { set_access_staging_enabled } from "../../src/build_aarch64/access_staging";
import { set_cset_lowering_enabled } from "../../src/build_aarch64/cset_lower";
import { set_nir_emission_enabled } from "../../src/build_aarch64/emit_nir";
import { set_flag_form_enabled } from "../../src/build_aarch64/flag_form";
import { set_forwarding_enabled } from "../../src/build_aarch64/forward";
import { set_neon_vectorization_enabled } from "../../src/build_aarch64/neon_emit";
import { set_slp_pair_enabled } from "../../src/build_aarch64/slp_pair";
import { set_loop_unrolling_enabled } from "../../src/build_aarch64/unroll";
import { set_region_pool_enabled } from "../../src/build_aarch64/utils/nir_regalloc";
import { set_nir_site_promotion_enabled } from "../../src/build_aarch64/utils/nir_regalloc";
import { set_value_numbering_enabled } from "../../src/build_aarch64/value_number";
import compile_program from "../../src/compile_program";
import join from "../../src/join";
import { get_library } from "../../src/lib";
import { build_cache_key, load_marker, save_marker } from "../build_cache";

const BENCH_DIR = "bench/nomen";
const lib = get_library("core");

/**
 * Compile one benchmark twice — per-statement delegation off/on — and require
 * byte-identical aarch64 assembly. The NEON vectorizer and the full unroller
 * intentionally change output, so both are held off in both arms (see the
 * harness comment in _helpers.ts). Decl-site register binding (tranche G
 * stage 3) is cursor-dependent the same way, as is the cset fuse (ASM_PLAN_3
 * tranche B) — it consumes a declare AND its following if through the cursor
 * — the stage-4 forwarding pass (its use-site AST swap rides the cursor),
 * access staging, loop value numbering, field-pair SLP, and region-scoped
 * pool claims.
 */
function expect_bench_byte_identical(file: string): void {
	const source = join(`${BENCH_DIR}/${file}`, "core");
	// Warm-run marker: the two-arm comparison is deterministic for unchanged
	// compiler + library sources (both in the key).
	const folder = path.resolve("test", "out", "bench_identity");
	const key = build_cache_key({
		input: source,
		raw: false,
		kind: "native",
		arch: "aarch64",
		extra: `bench:${file}`,
	});
	if (load_marker(folder, key)) return;
	const compile = (): string => {
		// As `nomen build` does: without checking the library code it never uses,
		// which the build prunes anyway.
		const { parsed, result } = compile_program(
			source,
			lib,
			undefined,
			{ allow_internal: true },
			{ arch: "aarch64" },
		);
		expect(parsed.errors, file).toEqual([]);
		return result!.code;
	};
	set_nir_emission_enabled(false);
	set_neon_vectorization_enabled(false);
	set_loop_unrolling_enabled(false);
	set_nir_site_promotion_enabled(false);
	set_cset_lowering_enabled(false);
	set_forwarding_enabled(false);
	set_flag_form_enabled(false);
	set_access_staging_enabled(false);
	set_value_numbering_enabled(false);
	set_slp_pair_enabled(false);
	set_region_pool_enabled(false);
	const baseline = compile();
	set_nir_emission_enabled(true);
	set_neon_vectorization_enabled(false);
	set_loop_unrolling_enabled(false);
	set_nir_site_promotion_enabled(false);
	set_cset_lowering_enabled(false);
	set_forwarding_enabled(false);
	set_flag_form_enabled(false);
	set_region_pool_enabled(false);
	set_access_staging_enabled(false);
	set_value_numbering_enabled(false);
	set_slp_pair_enabled(false);
	try {
		expect(compile(), file).toEqual(baseline);
		save_marker(folder, key);
	} finally {
		set_nir_emission_enabled(true);
		set_neon_vectorization_enabled(true);
		set_loop_unrolling_enabled(true);
		set_nir_site_promotion_enabled(true);
		set_cset_lowering_enabled(true);
		set_forwarding_enabled(true);
		set_flag_form_enabled(true);
		set_access_staging_enabled(true);
		set_value_numbering_enabled(true);
		set_slp_pair_enabled(true);
		set_region_pool_enabled(true);
	}
}

for (const file of fs.readdirSync(BENCH_DIR)) {
	if (!file.endsWith(".nm")) continue;
	// One test per benchmark: a single compile is seconds, but give it
	// generous headroom under parallel CI load (the whole corpus used to run
	// as one test against the 30s default).
	test(`${file} is byte-identical through NIR emission`, () => {
		expect_bench_byte_identical(file);
	}, 60_000);
}
