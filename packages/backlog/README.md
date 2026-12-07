# backlog

> What's been decided about a codebase's features, checked against the repository and silo's runs.

The spec is [Evidence-first feature records: spec](https://claude.ai/artifact/Uo858TfmFq7nFc6Ch8MMS5), a claude.ai
doc. Gaps found while building go in its Open questions.

## Layout

- `src/index.ts` is the library as silo and the editor see it. It only re-exports.
- Each other file in `src/` is one section of the spec: `load.ts`, `records.ts`, `ownership.ts`, `evidence.ts`,
  `check.ts`, `decisions.ts`, `work.ts`. `links.ts` is links and the tree, whose rules the spec spreads across several
  sections. `git.ts` lists the files git tracks: a copy of silo's `filesOf` that doesn't fall back to isomorphic-git.
  `exports.ts` finds what a feature's files export that no other file names (D-20), and `unreached.ts` its code files no
  kept run has reached (D-21).
- `repo.ts` is for the tests: `withRepo(files, run)` writes the records to a temporary repository, runs the test on
  it, and removes it. A file given as a string is written as it is, as silo's run records are one JSON line each.
  `findAndReplace` is the repository most tests share: F-1 with a question, its child F-2, and D-1 answering the
  question.
- `cli/index.ts` is the `backlog` command line.

## Running

```
npx tsx packages/backlog/cli check
```

## Tests

Each file holds its own tests. Run one with:

```
npx tsx packages/backlog/src/load.ts
```

`npm test` in this folder runs them all.
