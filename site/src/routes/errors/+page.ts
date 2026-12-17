import type { PageEndPoint } from "@torpor/build";

import { TITLES } from "@/lib/titles.ts";
import component from "@/views/ErrorsPage.torp";

const TITLE = TITLES.errors;
const DESCRIPTION =
	"Every error and warning the Nomen compiler reports, by its stable code, with the messages it is reported with.";

/** The compiler's diagnostic codes, rendered at build time (see scripts/render-docs.ts). */
export default {
	component,
	prerender: true,
	head: (event) => [
		{ name: "description", content: DESCRIPTION },
		{ property: "og:title", content: TITLE },
		{ property: "og:description", content: DESCRIPTION },
		{ property: "og:type", content: "website" },
		{ property: "og:url", content: event.url.href },
	],
} satisfies PageEndPoint;
