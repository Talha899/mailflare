import type { IncomingMessage } from "node:http";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SESSION_COOKIES = /(?:^|;\s*)(?:ep_session|ep_admin_return)=/;

/**
 * Central CSRF guard for the Node server. A state-changing /api request that
 * carries the session cookie must come from our own origin. The cookie is
 * SameSite=Lax, which stops cross-site POSTs but not same-site ones (a sibling
 * subdomain), and only some routes called hasValidSessionMutationOrigin, so
 * this one check covers every route, present and future.
 *
 * Requests without the session cookie (public endpoints, the signed inbound
 * webhook) and Bearer-authenticated API clients are not affected; neither is
 * a client that sends no Origin and no Sec-Fetch-Site (not a browser, so it
 * cannot be driven by a malicious page).
 */
export function isCrossSiteSessionMutation(request: Pick<IncomingMessage, "method" | "url" | "headers">): boolean {
	if (!MUTATING_METHODS.has((request.method ?? "GET").toUpperCase())) return false;
	if (!(request.url ?? "").startsWith("/api/")) return false;
	const header = (name: string) => {
		const value = request.headers[name];
		return Array.isArray(value) ? value[0] : value;
	};
	if (header("authorization")?.startsWith("Bearer ")) return false;
	if (!SESSION_COOKIES.test(header("cookie") ?? "")) return false;

	const fetchSite = header("sec-fetch-site");
	if (fetchSite === "same-origin" || fetchSite === "none") return false;
	if (fetchSite === "cross-site" || fetchSite === "same-site") return true;

	const origin = header("origin");
	if (!origin) return false;
	const host = header("x-forwarded-host")?.split(",")[0]?.trim() || header("host");
	try {
		return !host || new URL(origin).host !== host;
	} catch {
		return true;
	}
}
