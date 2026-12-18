import { newId } from "@/lib/ids";
import { getCopyForwardDestinations, MAILFLARE_FORWARDED_HEADER } from "@/lib/email/account-forwarding";
import { buildForwardCopy, deliverCopyForwards, normalizeForwardAddress } from "@/lib/email/forward-destinations";
import { resolveIncomingMail } from "@/lib/email/incoming";
import type { InboundQueueMessage } from "@/lib/email/inbound";
import type { IntakeActions, IntakeInput, IntakeResult } from "@/lib/email/intake-types";
import { isAutomatedForCopyForwarding } from "@/lib/email/intake-utils";

/**
 * What the Worker `email` handler does, for runtimes that hand us the whole
 * message as bytes (an SMTP listener, or the Cloudflare relay webhook):
 * resolve domain rules, act on reject and forward through the supplied
 * callbacks, then store the raw MIME and enqueue it for parsing.
 */
export async function intakeIncomingMail(env: CloudflareEnv, input: IntakeInput, actions: IntakeActions): Promise<IntakeResult> {
	const decision = await resolveIncomingMail(env, input.from, input.to);

	if (decision?.action === "reject") {
		const reason = decision.rejectReason ?? "Message rejected by routing rule";
		await actions.reject?.(reason);
		return { action: "reject", reason };
	}

	let forwardedTo: string | null = null;
	let forwardFailed = false;
	if (decision?.action === "forward" && decision.forwardTo) {
		// Sent like a copy forward: wrapped, with the recipient address as MAIL FROM.
		// An outbound relay only accepts our own domains as sender, so relaying the
		// original with the outside sender's MAIL FROM was refused. (The Cloudflare
		// relay ignores these options and forwards the live message itself.)
		const recipient = normalizeForwardAddress(input.to);
		const destination = decision.forwardTo;
		let forwarded = false;
		try {
			forwarded = (await actions.forward?.(
				destination,
				{ [MAILFLARE_FORWARDED_HEADER]: "1" },
				recipient.includes("@")
					? {
						raw: buildForwardCopy({ mailbox: recipient, destination, originalFrom: input.from, original: new Uint8Array(input.raw) }),
						envelopeFrom: recipient,
					}
					: undefined,
			)) ?? false;
		} catch (error) {
			// A relay refusal throws; fall through to keep the message (or temp-fail it) below.
			console.error(`Forward ${input.to} -> ${destination} failed`, error);
		}
		if (forwarded) forwardedTo = decision.forwardTo;
		if (forwarded && !decision.keepCopy) return { action: "forward", forwardedTo };
		if (!forwarded) {
			// Never lose mail silently: keep it in the rule's mailbox, or bounce it
			// back to the sender when the rule has nowhere to keep it.
			if (!decision.mailbox) {
				const reason = "Message could not be forwarded";
				await actions.reject?.(reason, { temporary: true });
				return { action: "reject", reason };
			}
			forwardFailed = true;
		}
	}

	const alreadyForwarded = input.headers[MAILFLARE_FORWARDED_HEADER.toLowerCase()] === "1" || input.headers[MAILFLARE_FORWARDED_HEADER] === "1";
	if (!alreadyForwarded && !isAutomatedForCopyForwarding(input.from, input.headers)) {
		const exclude = decision?.action === "forward" ? [decision.forwardTo] : [];
		const destinations = await getCopyForwardDestinations(env, input.to, exclude);
		await deliverCopyForwards(input.to, destinations, (destination) => {
			const mailbox = normalizeForwardAddress(input.to);
			if (!mailbox.includes("@")) return Promise.resolve(false);
			const copy = buildForwardCopy({
				mailbox,
				destination,
				originalFrom: input.from,
				original: new Uint8Array(input.raw),
			});
			// MAIL FROM is the mailbox, not the outside sender. The relay only
			// accepts and DKIM-signs our domains; the destination then keeps the copy.
			return actions.forward?.(destination, { [MAILFLARE_FORWARDED_HEADER]: "1" }, {
				raw: copy,
				envelopeFrom: mailbox,
			}) ?? Promise.resolve(false);
		});
	}

	const rawR2Key = `inbound/${Date.now()}-${newId()}.eml`;
	await env.BUCKET.put(rawR2Key, input.raw, {
		httpMetadata: { contentType: "message/rfc822" },
		// forwardFailed rides along so a replay after a restart still keeps the message.
		customMetadata: { from: input.from, to: input.to, ...(forwardFailed ? { forwardFailed: "1" } : {}) },
	});
	const payload: InboundQueueMessage = {
		from: input.from,
		to: input.to,
		rawR2Key,
		headers: input.headers,
		...(forwardFailed ? { forwardFailed: true } : {}),
	};
	await env.INBOUND_QUEUE.send(payload);
	return { action: "store", rawR2Key, forwardedTo };
}
