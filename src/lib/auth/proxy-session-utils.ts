/**
 * Proxy login lets an administrator open one mailbox's webmail without its
 * password. The proxy session is an ordinary mailbox-scope session (so every
 * existing mailbox restriction applies to it) whose row id names the admin
 * session that started it: `proxy.<adminSessionId>.<random>`. Session row ids
 * are never exposed (the cookie carries a separate token), and nanoid ids
 * never contain a dot, so the id parses unambiguously.
 *
 * Keeping the link in the id instead of a new column means no migration: the
 * sessions table is read on every request, so a column the code expected but
 * the database lacked would sign everybody out until migrations ran. It also
 * ties the proxy session's life to the admin's: once the admin session ends
 * (sign-out, password change, account disabled) the proxy session stops
 * working on its next request.
 */

const PROXY_SESSION_PREFIX = "proxy";

/** How long a proxy session lasts; capped further by the admin session's own expiry. */
export const PROXY_SESSION_MS = 60 * 60 * 1000;

/** The admin's own session token, set aside while a proxy session is active. */
export const ADMIN_RETURN_COOKIE = "ep_admin_return";

/** Long enough to outlive the proxy session, so "Return to admin" works after it expires. */
export const ADMIN_RETURN_COOKIE_MAX_AGE = 12 * 60 * 60;

export function buildProxySessionId(adminSessionId: string, random: string): string {
	if (!adminSessionId || adminSessionId.includes(".")) throw new Error("Invalid admin session id");
	if (!random || random.includes(".")) throw new Error("Invalid proxy session suffix");
	return `${PROXY_SESSION_PREFIX}.${adminSessionId}.${random}`;
}

/** The admin session id a proxy session was started from, or null for any other session. */
export function parseProxySessionId(sessionId: string | null | undefined): string | null {
	if (!sessionId) return null;
	const parts = sessionId.split(".");
	if (parts.length !== 3 || parts[0] !== PROXY_SESSION_PREFIX || !parts[1] || !parts[2]) return null;
	return parts[1];
}

/** Expiry for a new proxy session: one hour, never past the admin session's own expiry. */
export function getProxySessionExpiry(now: number, adminSessionExpiresAt: Date): Date {
	return new Date(Math.min(now + PROXY_SESSION_MS, adminSessionExpiresAt.getTime()));
}

export function authCookieOptions(maxAgeSeconds: number) {
	return {
		httpOnly: true,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax" as const,
		path: "/",
		maxAge: maxAgeSeconds,
	};
}
