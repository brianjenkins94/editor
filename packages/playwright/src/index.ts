/**
 * The editor's Playwright: Playwright's Page, Locator and expect, run in the browser against a page in reach.
 */
export type { Action, Op, Outcome, Step, TextMatch } from "./engine";
export { run } from "./engine";
export { windowDriver } from "./driver";
export type { Expecting } from "./expect";
export { expectOf } from "./expect";
export type { Driver, Size } from "./locator";
export { Locator, Page, TimeoutError } from "./locator";
export type { Fetched, FetchInit, RequestOptions } from "./request";
export type { FulfillOptions, RouteAnswer, Routed, RouteMatch, UrlMatcher } from "./route";
export { contextRoutes, matchesCrossed } from "./route";
export { APIRequestContext, fetched, requestInit } from "./request";
