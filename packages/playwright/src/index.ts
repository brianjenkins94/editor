/**
 * The editor's Playwright: Playwright's Page, Locator and expect, run in the browser against a page in reach (README.md).
 */
export type { Action, Op, Outcome, Step, TextMatch } from "./engine";
export { run } from "./engine";
export { windowDriver } from "./driver";
export { expect } from "./expect";
export type { Driver } from "./locator";
export { FrameLocator, Locator, Page, TimeoutError } from "./locator";
export type { Fetched, FetchInit, RequestOptions } from "./request";
export type { FulfillOptions, RouteAnswer, Routed, RouteMatch, UrlMatcher } from "./route";
export { matchesCrossed, Request, Route } from "./route";
export { APIRequestContext, APIResponse, fetched, requestInit } from "./request";
