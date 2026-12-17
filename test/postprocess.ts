// Re-exported from the compiler so the CLI's `nomen test` split build and the
// test harness share the same aarch64 user-TU symbol rewriting.
export {
	postprocess_macos,
	postprocess_macos_for_user,
} from "../src/build_common/postprocess_macos.ts";
