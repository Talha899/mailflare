import { eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { mailboxAliases, mailboxes } from "@/db/schema";
import { normalizeRecipientLocalPart } from "@/lib/email/recipient-address";

/**
 * Why a new mailbox or alias address cannot be created on a domain, or null.
 * Inbound routing compares addresses with dots removed and the +tag dropped
 * (normalizeRecipientLocalPart), so uniqueness must too: "john.doe" next to
 * "johndoe" meant one of them never received mail, and a "sales+eu" mailbox
 * would be reached by every sales+…@ address instead of its own.
 */
export async function getAddressConflict(db: AppDatabase, domainId: string, localPart: string): Promise<string | null> {
	if (localPart.includes("+")) return "Addresses cannot contain “+”: it is used for tagged addresses like name+tag@";
	const wanted = normalizeRecipientLocalPart(localPart);
	if (!wanted) return "Enter a valid address";
	const [existingMailboxes, existingAliases] = await Promise.all([
		db.select({ localPart: mailboxes.localPart }).from(mailboxes).where(eq(mailboxes.domainId, domainId)),
		db.select({ localPart: mailboxAliases.localPart }).from(mailboxAliases).where(eq(mailboxAliases.domainId, domainId)),
	]);
	if (existingMailboxes.some((row) => normalizeRecipientLocalPart(row.localPart) === wanted)) {
		return "A mailbox already uses this address (dots are ignored when matching addresses)";
	}
	if (existingAliases.some((row) => normalizeRecipientLocalPart(row.localPart) === wanted)) {
		return "An alias already uses this address (dots are ignored when matching addresses)";
	}
	return null;
}
