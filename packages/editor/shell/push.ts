import type { RemoteRequest } from "../shared/git-remote";
import type { ShellFeature } from "./feature";
import { serve } from "@brianjenkins94/hub";
import { shared } from "./feature";

export const push: ShellFeature = {
	"start": ({ hub, rpc }) => {
		// (Git: Push's, D-34: what waits, pushed to the repository the workspace came from)
		serve(hub, "git.pushWaiting", async () => {
			const { githubUser, boundRepo } = shared.get();

			if (githubUser === undefined || boundRepo === undefined) {
				throw new Error(githubUser === undefined
					? "Pushing needs you signed in with GitHub."
					: "This workspace isn't a GitHub repository's, so there's nowhere to push it.");
			}

			return (await import("./commit")).pushWaiting(rpc, `${boundRepo.owner}/${boundRepo.repo}`);
		});
		serve(hub, "git.remote", async (args) => (await import("./git-push")).remote(args as RemoteRequest));
		serve(hub, "git.identity", async () => (await import("./git-push")).identity());
	}
};
