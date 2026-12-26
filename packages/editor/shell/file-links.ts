import type { LinkPage } from "../shared/file-link";
import type { ShellFeature } from "./feature";
import { serve } from "@brianjenkins94/hub";
import { addressRepo } from "./address";

// The address is the shell's: the workbench asks what it links to, and hears when that changes.
export const fileLinks: ShellFeature = {
	"start": ({ hub }) => {
		serve(hub, "link.page", (): LinkPage => ({ "address": location.origin + location.pathname, "hash": location.hash, "repo": addressRepo() }));
		addEventListener("hashchange", () => { hub.publish("link.changed"); });
	}
};
