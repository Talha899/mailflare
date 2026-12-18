"use client";

import { useState } from "react";
import { LogIn } from "lucide-react";
import toast from "react-hot-toast";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useCurrentUser } from "@/hooks/use-current-user";
import { startProxyLogin } from "@/lib/auth/proxy-client";

type ProxyLoginButtonProps = {
	mailboxId: string;
	address: string;
	/** Icon-only, for list rows. */
	compact?: boolean;
	variant?: ButtonProps["variant"];
};

/**
 * Opens a mailbox's webmail as its owner (proxy login). Shown to admins who
 * can reset mailbox passwords; the server applies the full rule, including
 * "only the primary admin opens an admin's mailbox".
 */
export function ProxyLoginButton({ mailboxId, address, compact = false, variant = "outline" }: ProxyLoginButtonProps) {
	const user = useCurrentUser();
	const confirm = useConfirm();
	const [pending, setPending] = useState(false);
	if (!user || user.role !== "admin" || !(user.isPrimaryAdmin || user.canManageUsers)) return null;

	const open = async () => {
		const confirmed = await confirm({
			title: `Log in to ${address}?`,
			description:
				"You will open this mailbox's webmail as its owner, without its password, for up to one hour. Your admin session is set aside until you choose \"Return to admin console\". This is recorded in the audit log.",
			confirmLabel: "Log in to mailbox",
			tone: "default",
		});
		if (!confirmed) return;
		setPending(true);
		try {
			await startProxyLogin(mailboxId);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not open this mailbox");
			setPending(false);
		}
	};

	return (
		<Button
			type="button"
			variant={variant}
			size={compact ? "icon-sm" : "sm"}
			loading={pending}
			onClick={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void open();
			}}
			aria-label={`Log in to ${address}`}
			title={`Log in to ${address}`}
		>
			<LogIn className="h-4 w-4" />
			{!compact && "Log in to mailbox"}
		</Button>
	);
}
