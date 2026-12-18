import { eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { users } from "@/db/schema";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import type { SessionUser } from "@/lib/auth/types";

/**
 * Admins manage the organization's mailboxes, but a mailbox owned by another
 * admin is the primary admin's to change — the same rule as resetting its
 * password or opening it with proxy login.
 */
export async function isOwnedByOtherAdmin(
	db: AppDatabase,
	user: Pick<SessionUser, "id" | "role" | "isPrimaryAdmin">,
	ownerId: string,
): Promise<boolean> {
	if (ownerId === user.id || isPrimaryAdmin(user)) return false;
	const [owner] = await db
		.select({ role: users.role, isPrimaryAdmin: users.isPrimaryAdmin })
		.from(users)
		.where(eq(users.id, ownerId))
		.limit(1);
	return !!owner && (owner.role === "admin" || owner.isPrimaryAdmin);
}
