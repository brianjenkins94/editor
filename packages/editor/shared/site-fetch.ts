// A run's request to a site a page can't read, asked of the shell, which sends it through the API as the person signed in
// (F-79): the answer comes at once, and its body a chunk at a time, as the run reads it.
export const SITE_FETCH = "site.fetch";

export const SITE_READ = "site.read";

export interface SiteRequest { "url": string; "method": string; "headers": [string, string][]; "body"?: Uint8Array<ArrayBuffer> }

export interface SiteHead { "status": number; "statusText": string; "headers": [string, string][] }

// `refused`: it was never sent, and why. `failed`: it was, or may have been, and got no answer.
export type SiteAnswer = { "refused": string } | { "failed": string } | (SiteHead & { "stream"?: string });

export interface SiteRead { "stream": string; "cancel"?: true }

export interface SiteChunk { "chunk"?: Uint8Array<ArrayBuffer>; "done": boolean }
