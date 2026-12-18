#! /usr/bin/env node
import module from "node:module";

// The installed `nomen` command. Cache V8's compiled code for the CLI's
// bundle between runs (Node's compile cache, in the OS temp folder): every
// command otherwise recompiles ~6 MB of JavaScript, about 60 ms. Turned on
// here, before the CLI itself loads, so its modules are the ones cached.
module.enableCompileCache?.();

await import("./index.ts");
