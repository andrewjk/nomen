import { defineConfig } from "vite-plus";

/** The tests of what is around the compiler: the tree-sitter grammar and the site. The language's own tests are in Nomen
 * (compiler/test). `npm test` runs both. */
export default defineConfig({
	test: {
		include: ["tree-sitter/test/grammar.test.ts", "site/src/lib/*.test.ts"],
		testTimeout: 60_000,
	},
});
