import type { Hub } from "@brianjenkins94/hub";
import type { ArchitectureStore } from "@brianjenkins94/observability";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { ObservedChannel, ObservedTopology, Violation } from "../../shared/architecture-model";
import type { OwnExtension } from "../extensions";
import { serve } from "@brianjenkins94/hub";
import { checkConformance } from "../../shared/architecture-model";

function observedOf(store: ArchitectureStore): { "nodes": string[]; "channels": ObservedChannel[]; "topology": Map<string, ObservedTopology> } {
	// A medium drawn as an edge isn't a context: its edge is checked against the medium's declaration instead.
	const seen = new Set([
		...store.nodes.values()
	].filter((node) => node.state !== "declared" && !store.media().has(node.id)).map((node) => node.id));

	return {
		"nodes": [...seen],
		"channels": [
			...store.channels.values()
		].filter((channel) => (channel.count > 0 || channel.linked) && seen.has(channel.a) && seen.has(channel.b)),
		"topology": store.topology
	};
}

function sayViolation(violation: Violation): string {
	switch (violation.type) {
		case "undeclared-channel":
			return `${violation.a} ⇄ ${violation.b}: a channel the architecture doesn't declare.`;
		case "unexpected-subject":
			return `${violation.subject} went ${violation.a} → ${violation.b} ${String(violation.count)} times, which none of its senders and receivers send that way.`;
		case "duplicate-peer":
			return `${violation.hub} is linked to ${violation.peer} ${String(violation.links)} times.`;
		case "unknown-node":
			return `${violation.id}: a context the architecture doesn't declare.`;
		// No default
	}
}

export const architectureCheckExtension: OwnExtension = {
	"name": "architecture-check",
	"contributes": {
		"commands": [
			{
				"command": "editor.architecture.check",
				"title": "Check the Architecture",
				"category": "Editor"
			}
		]
	}
};

export function installArchitectureCheck(vscode: typeof vscodeApi, hub: Hub, store: ArchitectureStore, parent: Logger): void {
	const output = vscode.window.createOutputChannel("Architecture");

	serve(hub, "architecture.violations", () => checkConformance(observedOf(store)));

	vscode.commands.registerCommand("editor.architecture.check", function() {
		parent.span("editor.workbench.architecture.architecture-check.check", {}, function(span) {
			const observed = observedOf(store);
			const violations = checkConformance(observed);

			span.info("checked", { "violations": violations.length, "contexts": observed.nodes.length, "channels": observed.channels.length });
			output.clear();
			output.appendLine(violations.length === 0
				? `Nothing the architecture doesn't allow, in ${String(observed.nodes.length)} contexts and ${String(observed.channels.length)} channels.`
				: `${String(violations.length)} ${violations.length === 1
					? "thing"
					: "things"} the architecture doesn't allow:`);

			for (const violation of violations) {
				output.appendLine(sayViolation(violation));
			}

			output.appendLine("");
			output.appendLine("What it checked:");

			for (const channel of observed.channels.toSorted((left, right) => (left.a + left.b).localeCompare(right.a + right.b))) {
				// (and what crossed it, each by how often: a file call by who made it)
				const crossed = [...channel.labels].map(([label, { count }]) => `${label} ×${String(count)}`).join(", ");

				output.appendLine(`${channel.a} ⇄ ${channel.b}${channel.medium === undefined
					? ""
					: ` (through ${channel.medium})`}${crossed === ""
					? ""
					: `: ${crossed}`}`);
			}

			output.show(true);
		});
	});
}
