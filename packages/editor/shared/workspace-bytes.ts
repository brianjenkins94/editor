// What the workspace's buffer holds, its files and their history: the workbench mounts it, and the shell won't load a
// repository bigger than it.
// (a build of the editor, run in it, writes about 157 MB into dist/ beside the repository's own files, F-133)
export const WORKSPACE_BYTES = 512 * 1024 * 1024;
