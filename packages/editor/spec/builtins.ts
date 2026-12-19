// Node's built-ins a spec can import, as almostnode gives them to a program (its shims, or lib's util/node): each built as `spec/node/<name>`,
// and a spec's `node:<name>` sent there (serve.ts). Only what a spec has imported: api-stand-in.mjs's. (`Buffer` is a
// global, as in Node: the spec's worker sets it.)
export const SPEC_BUILTINS = ["crypto", "zlib"];
