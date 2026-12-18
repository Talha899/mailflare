import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-admin-auth-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export { canManageApplicationUpdate, isInstanceOwner, isPrimaryAdmin, setOperatorOrganizationId } from "./src/lib/auth/admin.ts";
			export { isNodeRuntime } from "./src/lib/runtime.ts";
		`,
		resolveDir: root,
		sourcefile: "admin-auth-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const { canManageApplicationUpdate, isInstanceOwner, isPrimaryAdmin, isNodeRuntime, setOperatorOrganizationId } = await import(
	pathToFileURL(join(directory, "entry.mjs")).href,
);

const saasPrimary = {
	role: "admin",
	isPrimaryAdmin: true,
	organizationId: "org_acme",
};
const operatorPrimary = {
	role: "admin",
	isPrimaryAdmin: true,
	organizationId: "org_default",
};
const staffAdmin = {
	role: "admin",
	isPrimaryAdmin: false,
	organizationId: "org_acme",
};

test("primary admin is not instance owner on Cloudflare SaaS unless they run org_default", (t) => {
	const previous = globalThis.__mailflareNodeEnv;
	globalThis.__mailflareNodeEnv = { MAILFLARE_RUNTIME: "node" };
	t.after(() => {
		globalThis.__mailflareNodeEnv = previous;
	});

	const cloudflareSaas = { SAAS_MODE: "true" };
	assert.equal(isNodeRuntime(cloudflareSaas), false);
	assert.equal(isInstanceOwner(cloudflareSaas, saasPrimary), false);
	assert.equal(isInstanceOwner(cloudflareSaas, operatorPrimary), true);
	assert.equal(canManageApplicationUpdate(cloudflareSaas, saasPrimary), false);
	assert.equal(canManageApplicationUpdate(cloudflareSaas, operatorPrimary), true);
});

test("Coolify Node SaaS: only the first organization's primary admin owns the install", () => {
	const nodeSaas = { SAAS_MODE: "true", MAILFLARE_RUNTIME: "node" };
	const laterTenantPrimary = { role: "admin", isPrimaryAdmin: true, organizationId: "org_signup_stranger" };
	try {
		// Until the operator organization is known, nobody is the owner (fail closed).
		setOperatorOrganizationId(null);
		assert.equal(isInstanceOwner(nodeSaas, saasPrimary), false);
		assert.equal(canManageApplicationUpdate(nodeSaas, saasPrimary), false);

		setOperatorOrganizationId("org_acme");
		assert.equal(isPrimaryAdmin(saasPrimary), true);
		assert.equal(isInstanceOwner(nodeSaas, saasPrimary), true);
		assert.equal(canManageApplicationUpdate(nodeSaas, saasPrimary), true);
		// Anyone who signs up at /admin/signup becomes a tenant primary admin: not the owner.
		assert.equal(isInstanceOwner(nodeSaas, laterTenantPrimary), false);
		assert.equal(canManageApplicationUpdate(nodeSaas, laterTenantPrimary), false);
		assert.equal(isInstanceOwner(nodeSaas, staffAdmin), false);
		assert.equal(canManageApplicationUpdate(nodeSaas, staffAdmin), false);
	} finally {
		setOperatorOrganizationId(null);
	}
});

test("single-tenant primary admin remains the instance owner", () => {
	assert.equal(isInstanceOwner({ SAAS_MODE: "false" }, saasPrimary), true);
});

test("webmail sessions and staff admins cannot manage application updates", () => {
	const nodeSaas = { SAAS_MODE: "true", MAILFLARE_RUNTIME: "node" };
	const mailboxSession = {
		role: "user",
		isPrimaryAdmin: false,
		organizationId: "org_acme",
	};
	assert.equal(canManageApplicationUpdate(nodeSaas, mailboxSession), false);
	assert.equal(isInstanceOwner(nodeSaas, mailboxSession), false);
	assert.equal(isNodeRuntime(nodeSaas), true);
});

test("the operator organization is whichever was created first", async () => {
	const { build: bundle } = await import("esbuild");
	const out = join(directory, "operator-utils.mjs");
	await bundle({ entryPoints: [join(root, "src/lib/auth/operator-utils.ts")], outfile: out, bundle: true, format: "esm", platform: "node", logLevel: "silent" });
	const { pickOperatorOrganization } = await import(pathToFileURL(out).href);
	// A pre-SaaS setup admin (org_default) predates the first signup organization.
	assert.equal(pickOperatorOrganization([
		{ organizationId: "org_default", createdAt: new Date("2025-01-01") },
		{ organizationId: "org_first_signup", createdAt: new Date("2025-06-01") },
	]), "org_default");
	assert.equal(pickOperatorOrganization([
		{ organizationId: "org_default", createdAt: new Date("2026-03-01") },
		{ organizationId: "org_first_signup", createdAt: "2025-06-01T00:00:00Z" },
	]), "org_first_signup");
	assert.equal(pickOperatorOrganization([{ organizationId: "org_x", createdAt: "not a date" }]), null);
	assert.equal(pickOperatorOrganization([]), null);
});
