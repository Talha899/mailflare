import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { domains, mailboxes, users } from "@/db/schema";
import { canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import { getAuthActivityMetadata } from "@/lib/auth/activity";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { createProxySession, getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";
import {
	ADMIN_RETURN_COOKIE,
	ADMIN_RETURN_COOKIE_MAX_AGE,
	authCookieOptions,
} from "@/lib/auth/proxy-session-utils";
import { getEnv } from "@/lib/cloudflare";
import { createAuditLog } from "@/lib/mailboxes/audit";

type Params = { params: Promise<{ id: string }> };

/**
 * Proxy login: an administrator opens this mailbox's webmail without its
 * password. Allowed exactly when the admin could reset the mailbox password
 * (same rules as POST /api/mailboxes/[id]/password), since that would get them
 * in anyway — this just does it without changing the password.
 *
 * The admin's own session token is set aside in an HttpOnly cookie and the
 * session cookie is swapped for a one-hour mailbox session;
 * POST /api/auth/proxy/exit swaps it back.
 */
export async function POST(request: Request, { params }: Params) {
	const { id } = await params;
	const env = getEnv();
	// Browser only: the session swap happens in cookies, so a Bearer caller has nothing to swap.
	if (request.headers.get("Authorization")?.startsWith("Bearer ")) {
		return NextResponse.json({ error: "Proxy login is only available from the admin console" }, { status: 400 });
	}
	const jar = await cookies();
	const adminToken = jar.get(SESSION_COOKIE)?.value;
	const user = await getUserFromSession(env, adminToken);
	if (!user || user.disabled || !adminToken) {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	// A webmail or proxy session never carries admin rights (role is cleared), so this also blocks nesting.
	if (user.sessionScope === "mailbox" || !canManageUsers(user)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}

	const db = getDb(env);
	const [row] = await db
		.select({
			id: mailboxes.id,
			userId: mailboxes.userId,
			localPart: mailboxes.localPart,
			hostname: domains.hostname,
			disabled: mailboxes.disabled,
			ownerRole: users.role,
			ownerIsPrimaryAdmin: users.isPrimaryAdmin,
			ownerDisabled: users.disabled,
			ownerOrganizationId: users.organizationId,
		})
		.from(mailboxes)
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.innerJoin(users, eq(mailboxes.userId, users.id))
		.where(and(eq(mailboxes.id, id), eq(mailboxes.organizationId, user.organizationId)))
		.limit(1);

	if (!row) return NextResponse.json({ error: "Mailbox not found" }, { status: 404 });
	if (!isPrimaryAdmin(user) && (row.ownerRole === "admin" || row.ownerIsPrimaryAdmin)) {
		return NextResponse.json({ error: "Only the primary admin can open an admin's mailbox" }, { status: 403 });
	}
	if (row.disabled) return NextResponse.json({ error: "This mailbox is disabled" }, { status: 409 });
	if (row.ownerDisabled) return NextResponse.json({ error: "The account that owns this mailbox is disabled" }, { status: 409 });
	// The proxy session is checked against the owner's organization on every request.
	if (row.ownerOrganizationId !== user.organizationId) {
		return NextResponse.json({ error: "This mailbox belongs to an account in another organization" }, { status: 409 });
	}

	const proxy = await createProxySession(env, adminToken, { userId: row.userId, mailboxId: row.id });
	if (!proxy) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

	const address = `${row.localPart}@${row.hostname}`;
	try {
		await createAuditLog(env, {
			actorUserId: user.id,
			targetUserId: row.userId,
			mailboxId: row.id,
			action: "mailbox.proxy_login",
			metadata: { address, ...getAuthActivityMetadata(request) },
		});
	} catch (error) {
		console.warn("Could not record proxy login in the audit log", error);
	}

	const response = NextResponse.json({ ok: true, redirect: "/inbox", address });
	response.headers.set("Cache-Control", "no-store");
	const proxyMaxAge = Math.max(1, Math.floor((proxy.expiresAt.getTime() - Date.now()) / 1000));
	response.cookies.set(SESSION_COOKIE, proxy.token, authCookieOptions(proxyMaxAge));
	response.cookies.set(ADMIN_RETURN_COOKIE, adminToken, authCookieOptions(ADMIN_RETURN_COOKIE_MAX_AGE));
	return response;
}
