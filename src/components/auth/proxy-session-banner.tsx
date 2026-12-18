"use client";

import { useState } from "react";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/use-current-user";
import { exitProxyLogin } from "@/lib/auth/proxy-client";

function useExitProxy() {
	const [leaving, setLeaving] = useState(false);
	const leave = async () => {
		setLeaving(true);
		try {
			await exitProxyLogin();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not return to the admin console");
			setLeaving(false);
		}
	};
	return { leaving, leave };
}

/** Webmail: a bar above the mail UI while an administrator is inside the mailbox through proxy login. */
export function ProxySessionBanner() {
	const user = useCurrentUser();
	const { leaving, leave } = useExitProxy();
	if (!user?.proxiedBy) return null;
	return (
		<div
			role="status"
			className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--border)] bg-[var(--warning-soft)] px-4 py-1.5 text-sm text-[var(--warning)]"
		>
			<span className="flex min-w-0 items-center gap-2">
				<ShieldAlert className="h-4 w-4 shrink-0" />
				<span className="min-w-0 truncate">
					Proxy login by {user.proxiedBy.email}: you are inside{" "}
					<strong className="font-semibold">{user.proxiedBy.mailboxAddress ?? "this mailbox"}</strong>. Anything you
					do here is done as this mailbox.
				</span>
			</span>
			<Button type="button" size="sm" variant="outline" loading={leaving} onClick={() => void leave()}>
				<ArrowLeft className="h-4 w-4" />
				Return to admin console
			</Button>
		</div>
	);
}

/** Admin console: shown instead of the console while the browser holds a proxy session. */
export function ProxySessionNotice({ adminEmail }: { adminEmail: string }) {
	const { leaving, leave } = useExitProxy();
	return (
		<div className="flex min-h-dvh items-center justify-center bg-[var(--background)] p-6">
			<div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-[var(--shadow-sm)]">
				<div className="flex items-center gap-2 text-[var(--warning)]">
					<ShieldAlert className="h-5 w-5" />
					<h1 className="text-lg font-semibold text-[var(--foreground)]">You are in a mailbox</h1>
				</div>
				<p className="text-sm leading-relaxed text-[var(--muted-foreground)]">
					This browser is signed in to a mailbox through a proxy login started by {adminEmail}. Return to the
					admin console to continue, or go back to the mailbox.
				</p>
				<div className="flex flex-wrap gap-2">
					<Button type="button" loading={leaving} onClick={() => void leave()}>
						<ArrowLeft className="h-4 w-4" />
						Return to admin console
					</Button>
					<Button type="button" variant="outline" onClick={() => window.location.assign("/inbox")}>
						Back to mailbox
					</Button>
				</div>
			</div>
		</div>
	);
}
