import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getEnv } from "@/lib/cloudflare";
import { deleteSession, getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";
import { recordAuthActivity } from "@/lib/auth/activity";
import { ADMIN_RETURN_COOKIE, authCookieOptions } from "@/lib/auth/proxy-session-utils";

export async function POST(request: Request) {
	const env = getEnv();
	const jar = await cookies();
	const authorization = request.headers.get("Authorization");
	const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : undefined;
	const token = bearerToken || jar.get(SESSION_COOKIE)?.value;
	if (token) {
		const user = await getUserFromSession(env, token);
		if (user) await recordAuthActivity(env, { action: "auth.logout", userId: user.id, request });
		await deleteSession(env, token);
	}
	// Signing out of a proxy session signs the admin out too: the admin session
	// set aside for "Return to admin" must not outlive its cookie.
	const adminReturnToken = jar.get(ADMIN_RETURN_COOKIE)?.value;
	if (adminReturnToken) await deleteSession(env, adminReturnToken);

	const response = NextResponse.json({ ok: true });
	if (adminReturnToken) response.cookies.set(ADMIN_RETURN_COOKIE, "", authCookieOptions(0));
	response.cookies.set(SESSION_COOKIE, "", {
		httpOnly: true,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax",
		path: "/",
		maxAge: 0,
	});
	return response;
}
