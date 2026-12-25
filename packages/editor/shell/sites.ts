import type { SiteRead, SiteRequest } from "../shared/site-fetch";
import type { ShellFeature } from "./feature";
import { serve } from "@brianjenkins94/hub";
import { SITE_FETCH, SITE_READ } from "../shared/site-fetch";

export const sites: ShellFeature = {
	"start": ({ hub }) => {
		serve(hub, SITE_FETCH, async (asked, { signal }) => (await import("./site-fetch")).fetchSite(asked as SiteRequest, signal));
		serve(hub, SITE_READ, async (asked) => (await import("./site-fetch")).readSite(asked as SiteRead));
	}
};
