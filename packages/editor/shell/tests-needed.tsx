/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { Needed, NeededTest, Ran } from "../workbench/tests-needed";
import { activityRow } from "@brianjenkins94/activity-row";
import { createRpcClient } from "@brianjenkins94/hub";
import { render } from "preact";
import "@brianjenkins94/badge-line";
import "@brianjenkins94/status-line";
import "theme/components/button";

const SETTLE_MS = 1000;

const ASK = { "timeoutMs": 300_000, "waitForResponderMs": 60_000 };

// (each file runs for up to 5 minutes, and a change can need any number of them)
export const RUN = { "timeoutMs": 3_600_000, "waitForResponderMs": 60_000 };

const VARIANTS = { "pass": "success", "fail": "danger" };

export function counted(count: number, what: string): string {
	return `${String(count)} ${what}${count === 1
		? ""
		: "s"}`;
}

export const failureOf = (error: unknown): string => (error instanceof Error
	? error.message
	: String(error));

// What running test files came to: how many passed, each that failed, and what wasn't run.
export function RanSaid({ ran }: { "ran": Ran }) {
	const tests = ran.files.flatMap((file) => file.tests);
	const failed = tests.filter((test) => test.outcome === "fail");
	const waiting = ran.files.find((file) => file.asking !== undefined || file.running !== undefined);

	return (
		<div class="wa-stack wa-gap-2xs wa-caption-s" data-ran="">
			<span>{`Ran ${counted(ran.files.length, "file")}: ${String(tests.filter((test) => test.outcome === "pass").length)} passed, ${String(failed.length)} failed.`}</span>

			{failed.map((test) => (
				<badge-line
					key={test.id}
					badge={test.before === undefined || test.before === "fail"
						? "fail"
						: `fail, was ${test.before}`}
					variant="danger"
					text={test.id}
				/>
			))}

			{ran.files.filter((file) => file.exit !== undefined && file.exit !== 0 && file.tests.every((test) => test.outcome !== "fail")).map((file) => (
				<badge-line key={file.file} badge={`exit ${String(file.exit)}`} variant="danger" text={`${file.file}: ${file.output?.at(-1) ?? "it said nothing"}`} />
			))}

			{waiting !== undefined && (
				<span>
					{`${waiting.file} ${waiting.asking === undefined
						? "is still running"
						: "stopped to ask, in the Margin"}: ${counted(ran.left.length, "file")} not run.`}
				</span>
			)}
		</div>
	);
}

function Test({ test }: { "test": NeededTest }) {
	return (
		<badge-line
			badge={test.stale
				? "not run on it"
				: test.outcome ?? "not run"}
			variant={test.stale
				? "warning"
				: VARIANTS[test.outcome]}
			text={test.id}
			title={`Changed code it ran: ${test.reaches.join(", ")}`}
		/>
	);
}

// The tests what's changed since the last commit needs (F-70), on a line that opens to them. They're read as it's
// opened, and again as the change does while it's open: reading them takes all the evidence that's kept.
export function testsNeeded(hub: Hub): HTMLElement {
	const rpc = createRpcClient(hub);
	const body = document.createElement("div");
	const row = activityRow({ "label": "Tests it needs", "children": [body] });
	let needed: Needed | undefined;
	let ran: Ran | undefined;
	let problem: string | undefined;
	let running = false;
	let settling: ReturnType<typeof setTimeout> | undefined;

	function draw(): void {
		const stale = needed?.tests.filter((test) => test.stale).length ?? 0;

		if (needed !== undefined) {
			row.setAttribute("summary", `${String(needed.tests.length)}${stale === 0
				? ""
				: `, ${String(stale)} not run on it yet`}`);
		}

		render(
			(
				<div class="wa-stack wa-gap-xs">
					<status-line text={problem} variant="danger" />

					{stale > 0 && <wa-button size="s" loading={running} onClick={() => { void run(); }}>{`Run the ${counted(stale, "test")} not run on it`}</wa-button>}

					{ran !== undefined && <RanSaid ran={ran} />}

					{needed?.tests.map((test) => <Test key={test.id} test={test} />)}

					{needed?.why.map((each) => (
						<span key={each.path} class="wa-caption-s">
							{`${each.path}: ${each.why}${each.by === undefined
								? ""
								: `, by ${each.by}`}, ${counted(each.tests, "test")}`}
						</span>
					))}
				</div>
			),
			body
		);
	}

	async function busyWith(work: () => Promise<void>): Promise<void> {
		row.setAttribute("busy", "");
		problem = undefined;

		try {
			await work();
		} catch (error) {
			problem = failureOf(error);
		} finally {
			row.removeAttribute("busy");
			draw();
		}
	}

	async function read(): Promise<void> {
		needed = await rpc.request("tests.affected", undefined, ASK) as Needed;
	}

	async function run(): Promise<void> {
		running = true;
		draw();

		await busyWith(async function() {
			ran = await rpc.request("tests.run", {}, RUN) as Ran;
			running = false;
			await read();
		});
		running = false;
		draw();
	}

	row.addEventListener("wa-show", () => { void busyWith(read); });

	hub.subscribe("git.changed", function() {
		clearTimeout(settling);

		if (row.hasAttribute("open") && !running) {
			settling = setTimeout(() => { void busyWith(read); }, SETTLE_MS);
		}
	});

	draw();

	return row;
}
