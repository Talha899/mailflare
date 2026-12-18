"use client";

import { authFetch, setClientSessionToken } from "@/lib/auth/client";
import { clearMailboxClientState } from "@/components/mailbox-provider-utils";
import { clearCurrentUserCache } from "@/hooks/use-current-user";

type ProxyResponse = { ok?: boolean; redirect?: string; error?: unknown };

async function readProxyResponse(response: Response, fallbackError: string): Promise<string> {
	const data = (await response.json().catch(() => ({}))) as ProxyResponse;
	if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : fallbackError);
	return data.redirect ?? "/";
}

/** The cookie now holds a different session: drop per-session client state and load the new portal fresh. */
function switchSession(redirect: string): void {
	clearMailboxClientState();
	clearCurrentUserCache();
	setClientSessionToken("session-changed");
	window.location.assign(redirect);
}

/** Admin console → open one mailbox's webmail as its owner, without its password. */
export async function startProxyLogin(mailboxId: string): Promise<void> {
	const response = await authFetch(`/api/mailboxes/${encodeURIComponent(mailboxId)}/proxy-login`, {
		method: "POST",
		redirectOnUnauthorized: false,
	});
	switchSession(await readProxyResponse(response, "Could not open this mailbox"));
}

/** Webmail → leave the proxy session and go back to the admin console. */
export async function exitProxyLogin(): Promise<void> {
	const response = await authFetch("/api/auth/proxy/exit", { method: "POST", redirectOnUnauthorized: false });
	switchSession(await readProxyResponse(response, "Could not return to the admin console"));
}
