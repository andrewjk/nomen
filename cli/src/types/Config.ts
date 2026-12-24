export default interface Config {
	arch?: "c" | "aarch64" | "js";
	platform?: string;
	lib?: string;
	audit?: boolean;
	audit_runtime?: string;
	/** `true` for the default report, or what NOMEN_TRACE takes. */
	trace?: boolean | string;
	release?: boolean;
	/** Source-level debug info; undefined = on unless `release`. */
	debug?: boolean;
	fast_math?: boolean;
	out?: string;
}
