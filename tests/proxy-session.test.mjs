import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-proxy-session-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/auth/proxy-session-utils.ts")],
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node24",
	logLevel: "silent",
});

const { buildProxySessionId, parseProxySessionId, getProxySessionExpiry, PROXY_SESSION_MS } = await import(
	pathToFileURL(join(directory, "entry.mjs")).href
);

test("a proxy session id names the admin session it came from", () => {
	const id = buildProxySessionId("AdminSess_-123", "rand_-om");
	assert.equal(parseProxySessionId(id), "AdminSess_-123");
});

test("ordinary session ids are never read as proxy sessions", () => {
	for (const id of ["V1StGXR8_Z5jdHi6B-myT", "", null, undefined, "proxy", "proxy..x", "proxy.a", "proxy.a.b.c", "other.a.b"]) {
		assert.equal(parseProxySessionId(id), null, String(id));
	}
});

test("ids that would parse ambiguously are refused", () => {
	assert.throws(() => buildProxySessionId("a.b", "c"));
	assert.throws(() => buildProxySessionId("a", "c.d"));
	assert.throws(() => buildProxySessionId("", "c"));
});

test("a proxy session lasts an hour but never outlives the admin session", () => {
	const now = Date.UTC(2026, 0, 1);
	assert.equal(getProxySessionExpiry(now, new Date(now + 30 * 86_400_000)).getTime(), now + PROXY_SESSION_MS);
	assert.equal(getProxySessionExpiry(now, new Date(now + 60_000)).getTime(), now + 60_000);
});

test("proxy sessions stay mailbox-scoped and are tied to a live admin session", () => {
	const session = readFileSync(join(root, "src/lib/auth/session.ts"), "utf8");
	// The proxy row is a mailbox session, so every existing mailbox restriction applies.
	assert.match(session, /scope: "mailbox",\s*mailboxId: target\.mailboxId/);
	// A proxy id with no live admin session behind it authenticates nobody.
	assert.match(session, /proxiedBy = await resolveProxyAdmin\([^)]*\);\s*if \(!proxiedBy\) return null;/);
});

test("proxy login uses the same rule as resetting the mailbox password", () => {
	const route = readFileSync(join(root, "src/app/api/mailboxes/[id]/proxy-login/route.ts"), "utf8");
	assert.match(route, /canManageUsers\(user\)/);
	assert.match(route, /!isPrimaryAdmin\(user\) && \(row\.ownerRole === "admin" \|\| row\.ownerIsPrimaryAdmin\)/);
	assert.match(route, /eq\(mailboxes\.organizationId, user\.organizationId\)/);
	assert.match(route, /hasValidSessionMutationOrigin\(request\)/);
});
