import { and, eq, gt, inArray, isNotNull, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { outboundJobs, webhookDeliveries, webhooks } from "@/db/schema";
import type { OutboundQueueMessage } from "@/lib/email/send";
import type { WebhookRetryMessage } from "@/lib/email/webhooks";

/** Same ceiling send.ts uses; processOutboundQueue re-parks anything further out. */
const MAX_DELAY_SECONDS = 24 * 60 * 60;
/** Work overdue by more than this is not sent late: a day-old email or event surprises more than it helps. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

function delayUntil(when: Date | null | undefined): number {
	if (!when) return 0;
	return Math.min(MAX_DELAY_SECONDS, Math.max(0, Math.ceil((when.getTime() - Date.now()) / 1000)));
}

/**
 * The in-process queue keeps delayed work in memory, so a restart (every
 * redeploy) would drop scheduled sends and webhook retries. Put them back:
 *
 * - scheduled sends still `queued`: re-enqueued for their time, or now if it
 *   passed less than a day ago; older ones are marked failed with a reason the
 *   user can see instead of going out days late. processOutboundQueue skips any
 *   job that is no longer queued, so a duplicate queue entry is harmless.
 * - webhook deliveries from the last day still `retrying`/`pending` on an
 *   enabled webhook: re-enqueued for nextRetryAt; processWebhookRetry skips
 *   settled ones.
 *
 * Immediate sends (no scheduledAt) left `queued` by a crash mid-send are not
 * retried: the provider may already have accepted them, and a duplicate email
 * is worse than a visible "queued" row.
 */
export async function recoverPendingOutbound(env: CloudflareEnv): Promise<{ sends: number; expired: number; webhooks: number }> {
	const db = getDb(env);
	const staleBefore = new Date(Date.now() - STALE_AFTER_MS);

	const expired = await db
		.update(outboundJobs)
		.set({ status: "failed", error: "Not sent: the scheduled time passed while the server was offline", updatedAt: new Date() })
		.where(and(eq(outboundJobs.status, "queued"), isNotNull(outboundJobs.scheduledAt), lt(outboundJobs.scheduledAt, staleBefore)))
		.returning({ id: outboundJobs.id });

	const jobs = await db
		.select({ id: outboundJobs.id, messageId: outboundJobs.messageId, scheduledAt: outboundJobs.scheduledAt })
		.from(outboundJobs)
		.where(and(eq(outboundJobs.status, "queued"), isNotNull(outboundJobs.scheduledAt), isNotNull(outboundJobs.messageId)));
	for (const job of jobs) {
		const message: OutboundQueueMessage = {
			kind: "email.scheduled",
			jobId: job.id,
			messageId: job.messageId!,
			scheduledAt: (job.scheduledAt ?? new Date()).toISOString(),
		};
		await env.OUTBOUND_QUEUE.send(message, { delaySeconds: delayUntil(job.scheduledAt) });
	}

	const deliveries = await db
		.select({ id: webhookDeliveries.id, nextRetryAt: webhookDeliveries.nextRetryAt })
		.from(webhookDeliveries)
		.innerJoin(webhooks, eq(webhookDeliveries.webhookId, webhooks.id))
		.where(
			and(
				inArray(webhookDeliveries.status, ["retrying", "pending"]),
				gt(webhookDeliveries.createdAt, staleBefore),
				eq(webhooks.enabled, true),
			),
		);
	for (const delivery of deliveries) {
		const message: WebhookRetryMessage = { kind: "webhook.retry", deliveryId: delivery.id };
		await env.OUTBOUND_QUEUE.send(message, { delaySeconds: delayUntil(delivery.nextRetryAt) });
	}

	return { sends: jobs.length, expired: expired.length, webhooks: deliveries.length };
}
