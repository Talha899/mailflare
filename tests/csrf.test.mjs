import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-csrf-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({ entryPoints: [join(root, "server/runtime/csrf.ts")], outfile: join(directory, "csrf.mjs"), bundle: true, format: "esm", platform: "node", logLevel: "silent" });
const { isCrossSiteSessionMutation } = await import(pathToFileURL(join(directory, "csrf.mjs")).href);

const request = (overrides = {}, headers = {}) => ({
	method: "POST",
	url: "/api/mailboxes",
	...overrides,
	headers: { host: "mail.example.com", cookie: "ep_session=abc", ...headers },
});

test("a same-site page cannot change state with the session cookie", () => {
	assert.equal(isCrossSiteSessionMutation(request({}, { "sec-fetch-site": "same-site" })), true);
	assert.equal(isCrossSiteSessionMutation(request({}, { "sec-fetch-site": "cross-site" })), true);
	assert.equal(isCrossSiteSessionMutation(request({}, { origin: "https://evil.example.com" })), true);
	assert.equal(isCrossSiteSessionMutation(request({ method: "DELETE" }, { origin: "https://other.example.com" })), true);
});

test("our own pages, reads, API clients and public endpoints pass", () => {
	assert.equal(isCrossSiteSessionMutation(request({}, { "sec-fetch-site": "same-origin" })), false);
	assert.equal(isCrossSiteSessionMutation(request({}, { origin: "https://mail.example.com" })), false);
	assert.equal(isCrossSiteSessionMutation(request({}, { origin: "https://mail.example.com", "x-forwarded-host": "mail.example.com", host: "mailflare:3000" })), false);
	assert.equal(isCrossSiteSessionMutation(request({ method: "GET" }, { "sec-fetch-site": "cross-site" })), false);
	assert.equal(isCrossSiteSessionMutation(request({}, { "sec-fetch-site": "cross-site", authorization: "Bearer ep_x" })), false);
	assert.equal(isCrossSiteSessionMutation(request({}, { "sec-fetch-site": "cross-site", cookie: "theme=dark" })), false);
	assert.equal(isCrossSiteSessionMutation(request({ url: "/admin/login" }, { "sec-fetch-site": "cross-site" })), false);
	// No Origin and no Sec-Fetch-Site: not a browser, so not a forged page request.
	assert.equal(isCrossSiteSessionMutation(request()), false);
});
