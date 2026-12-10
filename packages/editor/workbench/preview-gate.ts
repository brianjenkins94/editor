import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { effectiveDisposition, isDangerous } from "@brianjenkins94/util/silo/policy";
import { policyOf, replaceRule } from "../capabilities/policy";
import { scopesOf } from "../extensions/capabilities/rules";

// A call a preview's page makes outside its own server, as the service worker asks about it: its port, what it can do
// (net, net.ws), and where it goes.
export interface PreviewCall { "port": number; "capability": string; "resource": string }

// What the window answered: for as long as its server runs, or always, or nobody was watching to answer.
export type PreviewAnswer = "allow" | "allow-always" | "deny" | "deny-always" | "unwatched";

const ASKING = { "timeoutMs": 300_000, "waitForResponderMs": 10_000 };

// (what an answer covers until the server stops: the site a call goes to, or every call of its kind)
function siteOf({ capability, resource }: PreviewCall): string {
	return URL.canParse(resource)
		? `${capability} ${new URL(resource).origin}`
		: capability;
}

// How a preview's call goes (F-65): as the policy decides it, or as the window answers, once for each site until the
// server stops. Calls that wait on the same site's answer share it, and one nobody was there to answer, or whose ask
// failed, is refused, and asked again next time.
export function previewDecider(policyNow: () => Policy, ask: (call: PreviewCall) => Promise<PreviewAnswer>, keep: (call: PreviewCall, answer: "allow" | "deny") => void): { "decide": (call: PreviewCall) => Promise<boolean>; "closed": (port: number) => void } {
	const held = new Map<number, Map<string, Promise<PreviewAnswer>>>();

	return {
		"decide": async function(call) {
			const disposition = effectiveDisposition(policyNow(), call.capability, call.resource, isDangerous(call.capability), { "trigger": "you" });

			if (disposition !== "review") {
				return disposition === "allow";
			}

			const answers = held.get(call.port) ?? new Map<string, Promise<PreviewAnswer>>();
			const site = siteOf(call);
			const answer = answers.get(site) ?? ask(call).catch(() => "unwatched" as const).then(function(answered) {
				if (answered === "allow-always" || answered === "deny-always") {
					keep(call, answered === "allow-always"
						? "allow"
						: "deny");
				}

				return answered;
			});

			held.set(call.port, answers);
			answers.set(site, answer);

			const answered = await answer;

			if (answered === "unwatched") {
				answers.delete(site);
			}

			return answered === "allow" || answered === "allow-always";
		},
		"closed": function(port) {
			held.delete(port);
		}
	};
}

// The tab's answer to its service worker (coi-serviceworker.js, `capability.decide.<tab>`): the policy files the gate
// reads, and the preview's window asked (`preview.ask`, shell/preview-ask.tsx), an always kept as a rule in the person's
// own policy for the call's site, the scope a rule made at a call offers after just what it reaches.
export function installPreviewGate(vscode: typeof vscodeApi, hub: Hub, parent: Logger): void {
	const rpc = createRpcClient(hub);
	const root = (): string => vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/";
	const decider = previewDecider(() => policyOf(root()), async (call) => rpc.request("preview.ask", call, ASKING) as Promise<PreviewAnswer>, function(call, answer) {
		const scopes = scopesOf(call.capability, call.resource);
		const { when } = scopes.length > 2
			? scopes[1]
			: scopes[scopes.length - 1];

		replaceRule(root(), undefined, {
			"when": when,
			"then": [
				{ "action_id": answer }
			]
		});
	});

	hub.subscribe("preview.close", function(data) {
		decider.closed((data as { "port": number }).port);
	});
	void (rpc.request("virtual.tab", undefined, { "timeoutMs": 60_000, "waitForResponderMs": 60_000 }) as Promise<string>).then(function(tab) {
		serve(hub, `capability.decide.${tab}`, async function(args) {
			const call = args as PreviewCall;

			return parent.span("editor.workbench.preview-gate.decide", { "op": call.capability, "path": call.resource }, async function(span) {
				const allow = await decider.decide(call);

				span.end({ "allow": allow });

				return { "allow": allow };
			});
		});
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { EMPTY_POLICY, withRule } = await import("@brianjenkins94/util/silo/policy");
	let policy = withRule(EMPTY_POLICY, "net", "https://allowed.example/a", "allow");
	const asked: PreviewCall[] = [];
	const kept: string[] = [];
	let answer: PreviewAnswer | Error = "allow";
	const decider = previewDecider(() => policy, function(call) {
		asked.push(call);

		return answer instanceof Error
			? Promise.reject(answer)
			: Promise.resolve(answer);
	}, function(call, disposition) {
		kept.push(disposition);
		policy = withRule(policy, call.capability, call.resource, disposition);
	});
	const call = (resource: string, port = 5173): PreviewCall => ({ "port": port, "capability": "net", "resource": resource });

	// What the policy decides isn't asked about.
	assert.equal(await decider.decide(call("https://allowed.example/a")), true);
	assert.equal(asked.length, 0);

	// What it doesn't is asked once for its site, and the answer holds for the site's other calls until the server stops.
	const both = await Promise.all([
		decider.decide(call("https://api.example/one")),
		decider.decide(call("https://api.example/two"))
	]);

	assert.deepEqual(both, [true, true]);
	assert.equal(asked.length, 1);
	decider.closed(5173);
	answer = "deny";
	assert.equal(await decider.decide(call("https://api.example/three")), false);
	assert.equal(asked.length, 2);

	// Nobody watching refuses it, and asks again next time.
	answer = "unwatched";
	assert.equal(await decider.decide(call("https://quiet.example/x", 3000)), false);
	answer = "allow-always";
	assert.equal(await decider.decide(call("https://quiet.example/x", 3000)), true);
	assert.deepEqual(kept, ["allow"]);

	// An ask that failed, unanswered in time or with no window to ask, is refused the same way.
	answer = new Error("No responder.");
	assert.equal(await decider.decide(call("https://late.example/x", 3000)), false);
	answer = "allow";
	assert.equal(await decider.decide(call("https://late.example/x", 3000)), true);
}
