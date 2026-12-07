/** Put the layer order first in `document`'s head, once: `vendor`, Web Awesome's, then `app` (`app.base`, `app.recipes`,
 *  `app.styles`, `app.overrides`). Whether the document takes a `<style>`: where its CSP refuses one, the order is in an
 *  adopted sheet instead. */
export function layerOrder(document?: Document): boolean;
