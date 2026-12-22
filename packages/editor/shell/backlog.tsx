/** @jsxImportSource preact */
import type { ComponentChildren } from "preact";
import type { BacklogAnswer, FeatureSaid, Said } from "../shared/backlog-answer";
import type { Ran } from "../workbench/tests-needed";
import type { ShellContext } from "./feature";
import { useEffect, useState } from "preact/hooks";
import { counted, failureOf, RanSaid, RUN } from "./tests-needed";
import "@brianjenkins94/async-view";
import "@brianjenkins94/badge-line";
import "@brianjenkins94/heading-row";
import "@brianjenkins94/pane-tabs";
import "@brianjenkins94/status-line";
import "@brianjenkins94/titled-pane";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/input";

const READ = { "timeoutMs": 120_000, "waitForResponderMs": 60_000 };

const VIEWS = [
	{ "id": "to-do", "label": "To do", "title": "What's to decide, what regressed, what's planned and what was found, by feature" },
	{ "id": "all", "label": "All", "title": "Every feature" }
];

const PART_VARIANT: Record<Said["part"], string> = {
	"error": "danger",
	"decide": "brand",
	"regressed": "danger",
	"planned": "brand",
	"finding": "warning"
};

// (backlog's own words for how a feature stands)
const STATES = {
	"idea": { "variant": "neutral", "title": "It owns no code yet, and no test is known for it." },
	"untested": { "variant": "warning", "title": "It owns code, and no test is known for it." },
	"not started": { "variant": "neutral", "title": "Its tests are known, and none has passed yet." },
	"under way": { "variant": "brand", "title": "Some of its tests have passed, not all yet." },
	"built": { "variant": "success", "title": "Each of its tests has passed, and none fails now." },
	"regressed": { "variant": "danger", "title": "A test of it that passed fails now." }
};

function Items({ items }: { "items": Said[] }) {
	return items.map((said, index) => <badge-line key={index} badge={said.label} variant={PART_VARIANT[said.part]} text={said.says} title={said.title} />);
}

function aboutOf({ parked, parent, needs, tests, files }: FeatureSaid): string {
	return [
		parked === true ? "parked" : "",
		parent === undefined ? "" : `under ${parent}`,
		needs.length === 0 ? "" : `needs ${needs.join(", ")}`,
		tests === 0 ? "no tests" : `${counted(tests, "test")} in ${counted(files.length, "file")}`
	].filter((each) => each !== "").join(" · ");
}

function Feature({ feature, shell, onProblem }: { "feature": FeatureSaid; "shell": ShellContext; "onProblem": (problem: string | undefined) => void }) {
	const { id, title, why, state, files, items } = feature;
	const [running, setRunning] = useState(false);
	const [ran, setRan] = useState<Ran | undefined>(undefined);

	async function run(): Promise<void> {
		setRunning(true);
		setRan(undefined);
		onProblem(undefined);

		try {
			setRan(await shell.rpc.request("tests.run", { "files": files }, RUN) as Ran);
		} catch (error) {
			onProblem(failureOf(error));
		} finally {
			setRunning(false);
		}
	}

	return (
		<div class="wa-stack wa-gap-2xs" data-feature={id}>
			<heading-row heading={title} title={why}>
				<span class="wa-cluster wa-gap-2xs">
					<wa-badge appearance="outlined" variant={STATES[state]?.variant} title={STATES[state]?.title}>{state}</wa-badge>

					<a
						class="wa-link"
						href="#"
						onClick={(event) => {
							event.preventDefault();
							onProblem(undefined);
							shell.rpc.request("backlog.open", { "id": id }, READ).catch((error: unknown) => { onProblem(failureOf(error)); });
						}}
					>
						{id}
					</a>

					<span>{aboutOf(feature)}</span>
				</span>

				{files.length > 0 && <wa-button slot="actions" size="s" appearance="plain" loading={running} aria-label={`Run ${id}'s tests`} onClick={() => { void run(); }}>Run</wa-button>}
			</heading-row>

			<Items items={items} />

			{ran !== undefined && <RanSaid ran={ran} />}
		</div>
	);
}

function Listed({ answer, shell, view, filter, onProblem }: { "answer": BacklogAnswer; "shell": ShellContext; "view": string; "filter": string; "onProblem": (problem: string | undefined) => void }) {
	const wanted = filter.trim().toLowerCase();
	const has = (...texts: string[]): boolean => wanted === "" || texts.some((text) => text.toLowerCase().includes(wanted));
	const itemsOf = (items: Said[]): Said[] => items.filter((said) => has(said.label, said.says));
	const toDo = view === "to-do";
	const features = answer.features.filter((feature) => (!toDo || feature.items.length > 0) && has(feature.id, feature.title, feature.why, feature.state, ...feature.files, ...feature.items.map((said) => said.says)));
	const errors = toDo ? itemsOf(answer.errors) : [];
	const repository = toDo ? itemsOf(answer.repository) : [];

	if (features.length + errors.length + repository.length === 0) {
		return wanted !== ""
			? <async-view empty="None match." />
			: answer.features.length === 0
				? <async-view empty="No records" about="A feature is a file in .backlog/features/, saying what it's for and which code is its." />
				: <async-view empty="Nothing to do" about="Every feature is under All." icon="circle-check" />;
	}

	return (
		<>
			<Items items={errors} />
			{features.map((feature) => <Feature key={feature.id} feature={feature} shell={shell} onProblem={onProblem} />)}
			<Items items={repository} />
		</>
	);
}

// What the workspace's records come to (F-68): what's to do, by feature, or every feature, each with its tests' Run. Read
// as it's first shown, and said again by the workbench as the records or the kept runs change.
export function BacklogPane({ shell, shown, end }: { "shell": ShellContext; "shown": boolean; "end": ComponentChildren }) {
	const [answer, setAnswer] = useState<BacklogAnswer | undefined>(undefined);
	const [unread, setUnread] = useState<string | undefined>(undefined);
	const [problem, setProblem] = useState<string | undefined>(undefined);
	const [view, setView] = useState("to-do");
	const [filter, setFilter] = useState("");

	useEffect(() => shell.hub.subscribe("backlog.changed", (changed) => { setAnswer(changed as BacklogAnswer); }), []);

	useEffect(() => {
		if (shown && answer === undefined) {
			setUnread(undefined);
			shell.rpc.request("backlog.list", undefined, READ).then((read) => { setAnswer(read as BacklogAnswer); }, (error: unknown) => { setUnread(failureOf(error)); });
		}
	}, [shown]);

	return (
		<titled-pane heading="Backlog" padded>
			<span slot="actions">{end}</span>

			<div class="wa-stack wa-gap-m">
				<div class="wa-stack wa-gap-xs">
					<pane-tabs view={view} views={VIEWS} onview={({ detail }: CustomEvent<string>) => { setView(detail); }} />

					<wa-input size="s" type="search" placeholder="Filter" aria-label="Filter the backlog" value={filter} onInput={(event: Event) => { setFilter((event.currentTarget as HTMLInputElement).value); }} />

					{answer !== undefined && <span class="wa-caption-s">{answer.summary}</span>}
				</div>

				<async-view busy={answer === undefined && unread === undefined} problem={answer === undefined ? unread : undefined}>
					{answer !== undefined && <Listed answer={answer} shell={shell} view={view} filter={filter} onProblem={setProblem} />}
				</async-view>
			</div>

			<status-line slot="footer" text={problem} variant="danger" />
		</titled-pane>
	);
}
