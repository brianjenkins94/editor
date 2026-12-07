# silo

What a program's runs and code say about it, derived, never kept by hand.

```sh
silo install [package…] [--min-age 7]
silo check
silo test --files <globs> --run <runner> [--out <file>]
```

- `install` takes nothing published in the last week, so a release compromised and caught within days never lands. A version pinned exactly is taken however young.
- `check` fails CI where the code or its runs disagree with what's been decided.
- `test` runs the tests its files match, and adds their runs to `--out` (or `SILO_OUT`) too: CI's own, for `backlog check --runs`.

silo is being rebuilt feature by feature. Its records are in `.backlog/features/`. The code before the rebuild is tagged `before-rebuild`.
