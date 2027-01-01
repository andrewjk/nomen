import { defineConfig } from "vite-plus";

/** The tests of what is around the compiler: the tree-sitter grammar and the site. They need no compiler, no lock and no
 * prebuilt library: `vp test --config vitest.tools.config.ts`. The language's own tests are in Nomen (compiler/fast/test). */
export default defineConfig({
	test: {
		include: ["test/tree_sitter_grammar.test.ts", "site/src/lib/*.test.ts"],
		testTimeout: 60_000,
	},
});
