import os from "node:os";
import { pathToFileURL } from "node:url";

/** The major version of the Darwin kernel this runs on (macOS 14 is 23). */
export function darwin_version(): number {
	return parseInt(os.release(), 10);
}

/** The `file:` URL of an absolute path. */
export function file_url(path: string): string {
	return pathToFileURL(path).href;
}
