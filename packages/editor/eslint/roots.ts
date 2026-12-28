// Where a workspace is in every realm of its editor's. In ESLint's worker each is at a root of its own: 0's is the
// workspace of the editor that started it, and those after are of editors opened in that one's page (F-240). (under
// /workspaces, as TypeScript watches no other folder so near the root)
export const WORKSPACE = "/workspace";

export const rootOf = (nth: number): string => `/workspaces/${String(nth)}${WORKSPACE}`;

export const OWN = rootOf(0);
