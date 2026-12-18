import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { sessions } from "@/db/schema";
import { getAuthActivityMetadata } from "@/lib/auth/activity";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { findSessionByToken, getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";
import { ADMIN_RETURN_COOKIE, authCookieOptions, parseProxySessionId } from "@/lib/auth/proxy-session-utils";
import { getEnv } from "@/lib/cloudflare";
import { createAuditLog } from "@/lib/mailboxes/audit";

const SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/**
 * Leave a proxy session: delete it and put the admin's own session (set aside
 * by POST /api/mailboxes/[id]/proxy-login) back in the session cookie. Works
 * after the proxy session has expired too, as long as the admin session is
 * still valid; otherwise both cookies are cleared and the admin signs in again.
 */
export async function POST(request: Request) {
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const env = getEnv();
	const jar = await cookies();
	const currentToken = jar.get(SESSION_COOKIE)?.value;
	const adminToken = jar.get(ADMIN_RETURN_COOKIE)?.value;

	const current = await findSessionByToken(env, currentToken);
	const currentIsProxy = Boolean(current && parseProxySessionId(current.id));
	// Only a proxy session is ever replaced here; an ordinary session is left alone.
	if (current && !currentIsProxy) {
		const response = NextResponse.json({ error: "Not in a proxy session" }, { status: 400 });
		if (adminToken) response.cookies.set(ADMIN_RETURN_COOKIE, "", authCookieOptions(0));
		return response;
	}

	const admin = await getUserFromSession(env, adminToken);
	// When a proxy session is present, only the admin session that started it is restored.
	const startedBy = current ? parseProxySessionId(current.id) : null;
	const adminSession = startedBy ? await findSessionByToken(env, adminToken) : null;
	const adminValid = Boolean(
		admin &&
		!admin.disabled &&
		admin.role === "admin" &&
		admin.sessionScope !== "mailbox" &&
		(!startedBy || adminSession?.id === startedBy),
	);

	if (current && currentIsProxy) {
		await getDb(env).delete(sessions).where(eq(sessions.id, current.id));
		if (admin) {
			try {
				await createAuditLog(env, {
					actorUserId: admin.id,
					targetUserId: current.userId,
					mailboxId: current.mailboxId,
					action: "mailbox.proxy_logout",
					metadata: getAuthActivityMetadata(request),
				});
			} catch (error) {
				console.warn("Could not record proxy logout in the audit log", error);
			}
		}
	}

	const mailboxId = current?.mailboxId;
	const redirect = adminValid ? (mailboxId ? `/admin/mailboxes/${mailboxId}` : "/admin/mailboxes") : "/admin/login";
	const response = NextResponse.json({ ok: true, redirect, restored: adminValid });
	response.headers.set("Cache-Control", "no-store");
	response.cookies.set(ADMIN_RETURN_COOKIE, "", authCookieOptions(0));
	if (adminValid && adminToken) response.cookies.set(SESSION_COOKIE, adminToken, authCookieOptions(SESSION_COOKIE_MAX_AGE));
	else response.cookies.set(SESSION_COOKIE, "", authCookieOptions(0));
	return response;
}
