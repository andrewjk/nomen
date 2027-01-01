/**
 * Puts the compiler in the site, as WebAssembly and with the System library, for the playground to run in the page. Run with
 * `pnpm bundle`; `dev` and `build` do it too.
 */
import { bundle_compiler } from "./compiler.ts";

bundle_compiler();
