/** @jsxImportSource preact */
import type { ShellFeature } from "./feature";
import { serve } from "@brianjenkins94/hub";
import { shared, useStore } from "./feature";
import { LoadSection } from "./repo-load";
import { SignInSection } from "./sign-in";

function GitHubControl() {
	const { githubUser, githubOpen } = useStore(shared);

	return (
		<toolbar-popover
			icon="git-branch"
			label={githubUser !== undefined
				? "GitHub · " + githubUser
				: "GitHub"}
			heading="GitHub"
			placement="bottom-end"
			open={githubOpen}
			onpopover-show={() => { shared.set({ "githubOpen": true }); }}
			onpopover-hide={() => { shared.set({ "githubOpen": false }); }}
		>
			<div class="wa-stack wa-gap-xs">
				<SignInSection />

				<wa-divider />

				<LoadSection />
			</div>
		</toolbar-popover>
	);
}

export const github: ShellFeature = {
	"start": ({ hub }) => {
		serve(hub, "github.actions", async (asked) => (await import("./github")).actions(asked));
	},
	"control": { "place": "end", "Control": GitHubControl }
};
