"use client";

import { useEffect, useState } from "react";
import { AUTH_SESSION_CHANGED_EVENT, authFetch } from "@/lib/auth/client";

export type CurrentUser = {
	id: string;
	email: string;
	name: string;
	role: "admin" | "user";
	isPrimaryAdmin: boolean;
	/** Runs the whole installation (backups, branding, licenses…); differs from primary admin in SaaS mode. */
	isInstanceOwner?: boolean;
	/** Version check and SQLite migrations on Overview. */
	canManageApplicationUpdate?: boolean;
	/** Account management is licensed (Team) or the install runs in SaaS mode. */
	canManageAccounts?: boolean;
	canManageMailboxes: boolean;
	canManageDomains: boolean;
	canManageUsers: boolean;
	hasAvatar: boolean;
	sessionScope?: "account" | "admin" | "mailbox";
	/** Set when an administrator opened this mailbox with proxy login. */
	proxiedBy?: { id: string; name: string; email: string; mailboxAddress: string | null } | null;
};

let cachedUser: CurrentUser | null = null;
let inflight: Promise<CurrentUser | null> | null = null;

export function clearCurrentUserCache(): void {
	cachedUser = null;
	inflight = null;
}

export function fetchCurrentUser(): Promise<CurrentUser | null> {
	if (cachedUser) return Promise.resolve(cachedUser);
	if (!inflight) {
		inflight = authFetch("/api/auth/me", { redirectOnUnauthorized: false })
			.then((response) => (response.ok ? response.json() : null))
			.then((data) => {
				cachedUser = (data as { user?: CurrentUser } | null)?.user ?? null;
				return cachedUser;
			})
			.catch(() => null)
			.finally(() => {
				inflight = null;
			});
	}
	return inflight;
}

export function useCurrentUser(): CurrentUser | null {
	const [user, setUser] = useState<CurrentUser | null>(cachedUser);
	const [reloadKey, setReloadKey] = useState(0);

	useEffect(() => {
		let active = true;
		void fetchCurrentUser().then((next) => {
			if (active) setUser(next);
		});
		return () => {
			active = false;
		};
	}, [reloadKey]);

	// Login and logout swap the cached account without a reload, so refetch when the session changes.
	useEffect(() => {
		function onSessionChanged() {
			clearCurrentUserCache();
			setReloadKey((key) => key + 1);
		}
		window.addEventListener(AUTH_SESSION_CHANGED_EVENT, onSessionChanged);
		return () => window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, onSessionChanged);
	}, []);

	return user;
}
