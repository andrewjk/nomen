export default interface Config {
	arch?: "c" | "aarch64" | "js";
	platform?: string;
	lib?: string;
	audit?: boolean;
	audit_runtime?: string;
	release?: boolean;
	/** Source-level debug info; undefined = on unless `release`. */
	debug?: boolean;
	fast_math?: boolean;
	out?: string;
}
