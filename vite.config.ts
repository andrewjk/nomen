import { defineConfig } from "vite-plus";

export default defineConfig({
	staged: {
		"*": "vp check --fix",
	},
	lint: {
		options: {
			typeAware: true,
			typeCheck: true,
		},
		ignorePatterns: [
			// tree-sitter generate output
			"tree-sitter/src/**",
		],
	},
	fmt: {
		printWidth: 100,
		sortImports: true,
		useTabs: true,
		ignorePatterns: [
			// what `nomen docs` writes
			"core/docs/**",
			// tree-sitter generate output
			"tree-sitter/src/**",
		],
		overrides: [
			{
				files: ["*.json", "*.jsonc"],
				options: {
					trailingComma: "none",
				},
			},
		],
	},
});
