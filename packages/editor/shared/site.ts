// The site's root: where the page's entry script is, as the build is relative and the page is served at `<owner>/<repo>`
// below the root too (shell/address.ts). In dev, Vite's own client comes first.
export const site = (): string => new URL(".", document.querySelector<HTMLScriptElement>("script[type=module][src]:not([src^=\"/@vite/\"])")?.src ?? location.href).href;
