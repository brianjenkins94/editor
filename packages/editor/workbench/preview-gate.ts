import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import type { Answered, Gate } from "../capabilities/gate";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { effectiveDisposition, isDangerous } from "@brianjenkins94/util/silo/policy";
import { counted, effectsOf, givenBy } from "../capabilities/gate";
import { policyOf, replaceRule } from "../capabilities/policy";
import { scopesOf } from "../extensions/capabilities/rules";

// A call a preview's page makes outside its own server, as the service worker asks about it: its port, what it can do
// (net, net.ws), and where it goes.
export interface PreviewCall { "port": number; "capability": string; "resource": string }

// What the window answered: for as long as its server runs, or always, or nobody was watching to answer.
export type PreviewAnswer = "allow" | "allow-always" | "deny" | "deny-always" | "unwatched";

// How the service worker is to go on with a call: make it, refuse it, or answer it with what a rule gives.
export interface PreviewDecision { "allow": boolean; "given"?: { "value": unknown } }

const ASKING = { "timeoutMs": 300_000, "waitForResponderMs": 10_000 };

// (what an answer covers until the server stops: the site a call goes to, or every call of its kind)
function siteOf({ capability, resource }: PreviewCall): string {
	return URL.canParse(resource)
		? `${capability} ${new URL(resource).origin}`
		: capability;
}

// (an address as a run's record keeps it, in git: without its query, its fragment and who it signs in as, which can hold a
// secret)
function keptAs(resource: string): string {
	if (!URL.canParse(resource)) {
		return resource;
	}

	const { protocol, host, pathname } = new URL(resource);

	return `${protocol}//${host}${pathname}`;
}

// (nobody there to answer is a refusal no one made: the policy's own, where it hasn't decided)
const ANSWERED: Record<PreviewAnswer, Answered> = {
	"allow": { "verdict": "allow", "decided": "once" },
	"allow-always": { "verdict": "allow", "decided": "always" },
	"deny": { "verdict": "deny", "decided": "refused" },
	"deny-always": { "verdict": "deny", "decided": "refused" },
	"unwatched": { "verdict": "deny", "decided": "policy" }
};

// How a preview's call goes (F-65): as the policy decides it, a fetch given what a rule gives (a socket has no one answer
// to give, so it's asked about), or as the window answers, once for each site until the server stops. Calls that wait on the same site's answer share it, and one nobody was there to answer, or whose ask
// failed, is refused, and asked again next time. What each port's calls did is counted, for its run's record (F-64).
function previewDecider(policyNow: () => Policy, ask: (call: PreviewCall) => Promise<PreviewAnswer>, keep: (call: PreviewCall, answer: "allow" | "deny") => void): { "decide": (call: PreviewCall) => Promise<PreviewDecision>; "effects": (port: number) => Effect[]; "closed": (port: number) => void } {
	const held = new Map<number, Map<string, Promise<PreviewAnswer>>>();
	const gates = new Map<number, Pick<Gate, "effects">>();

	function went({ port, capability, resource }: PreviewCall, answered: Answered): PreviewDecision {
		const gate = gates.get(port) ?? {};

		gates.set(port, gate);

		const verdict = counted(gate, capability, keptAs(resource), answered);

		return {
			"allow": verdict === "allow",
			...verdict === "give"
				? { "given": { "value": answered.value } }
				: {}
		};
	}

	return {
		"decide": async function(call) {
			const policy = policyNow();
			const given = call.capability === "net"
				? givenBy(policy, { "capability": call.capability, "resource": call.resource, "trigger": "you" })
				: undefined;

			if (given !== undefined) {
				return went(call, { "verdict": "give", "value": given.value, "decided": "policy" });
			}

			const disposition = effectiveDisposition(policy, call.capability, call.resource, isDangerous(call.capability), { "trigger": "you" });

			if (disposition !== "review") {
				return went(call, { "verdict": disposition, "decided": "policy" });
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

			return went(call, ANSWERED[answered]);
		},
		"effects": (port) => effectsOf(gates.get(port) ?? {}),
		"closed": function(port) {
			held.delete(port);
			gates.delete(port);
		}
	};
}

// The tab's answer to its service worker (coi-serviceworker.js, `capability.decide.<tab>`): the policy files the gate
// reads, and the preview's window asked (`preview.ask`, shell/preview-ask.tsx), an always kept as a rule in the person's
// own policy for the call's site, the scope a rule made at a call offers after just what it reaches. What it returns says
// what a port's calls did, until its server closes.
export function installPreviewGate(vscode: typeof vscodeApi, hub: Hub, parent: Logger): (port: number) => Effect[] {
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
				const decision = await decider.decide(call);

				span.end({ "allow": decision.allow, "given": decision.given !== undefined });

				return decision;
			});
		});
	});

	return decider.effects;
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
	const allows = async (made: PreviewCall): Promise<boolean> => (await decider.decide(made)).allow;

	// What the policy decides isn't asked about.
	assert.equal(await allows(call("https://allowed.example/a")), true);
	assert.equal(asked.length, 0);

	// What it doesn't is asked once for its site, and the answer holds for the site's other calls until the server stops.
	const both = await Promise.all([
		allows(call("https://api.example/one")),
		allows(call("https://api.example/two"))
	]);

	assert.deepEqual(both, [true, true]);
	assert.equal(asked.length, 1);

	// What a port's calls did is counted by what decided them, each address without what could be a secret, until its
	// server closes.
	assert.equal(await allows(call("https://api.example/one?token=s3cret#top")), true);

	const made = (resource: string, calls: number, decided: Effect["decided"]): Effect => ({
		"capability": "net",
		"resource": resource,
		"how": "made",
		"calls": calls,
		"decided": decided
	});

	assert.deepEqual(decider.effects(5173), [
		made("https://allowed.example/a", 1, "policy"),
		made("https://api.example/one", 2, "once"),
		made("https://api.example/two", 1, "once")
	]);
	assert.deepEqual(decider.effects(3000), []);
	decider.closed(5173);
	assert.deepEqual(decider.effects(5173), []);
	answer = "deny";
	assert.equal(await allows(call("https://api.example/three")), false);
	assert.equal(asked.length, 2);

	// Nobody watching refuses it, and asks again next time.
	answer = "unwatched";
	assert.equal(await allows(call("https://quiet.example/x", 3000)), false);
	answer = "allow-always";
	assert.equal(await allows(call("https://quiet.example/x", 3000)), true);
	assert.deepEqual(kept, ["allow"]);

	// An ask that failed, unanswered in time or with no window to ask, is refused the same way.
	answer = new Error("No responder.");
	assert.equal(await allows(call("https://late.example/x", 3000)), false);
	answer = "allow";
	assert.equal(await allows(call("https://late.example/x", 3000)), true);

	// A rule that gives a value answers a fetch with it, asking nobody, and a socket, which has no one answer, is asked about.
	policy = {
		...policy,
		"rules": ["net", "net.ws"].map((capability) => ({
			"when": {
				"logicalType_id": "all" as const,
				"predicates": [
					{ "target_id": "capability", "operator_id": "is", "argument": capability }
				]
			},
			"then": [
				{ "action_id": "give", "target_id": "result", "argument": { "name": "given" } }
			]
		}))
	};
	asked.length = 0;
	assert.deepEqual(await decider.decide(call("https://given.example/a", 4000)), { "allow": false, "given": { "value": { "name": "given" } } });
	assert.equal(asked.length, 0);
	assert.deepEqual(decider.effects(4000).map(({ how, decided }) => [how, decided]), [["given", "policy"]]);
	assert.equal((await decider.decide({ ...call("wss://given.example/a", 4000), "capability": "net.ws" })).allow, true);
	assert.equal(asked.length, 1);
}
