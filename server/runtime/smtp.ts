import { readFileSync } from "node:fs";
import { SMTPServer } from "smtp-server";
import type { SMTPServerSession } from "smtp-server";
import { intakeIncomingMail } from "@/lib/email/intake";
import { prependRawHeaders } from "@/lib/email/forward-destinations";
import { inboundAttachmentLimitReasonFromRaw } from "@/lib/email/inbound-attachments";
import type { Mailer } from "./mailer";
import { getDb } from "@/db";
import { resolveInboundAddress } from "@/lib/email/routing";

/** Recipients accepted per message; RFC 5321 requires servers to accept at least 100. */
const MAX_RECIPIENTS = 100;
/** Concurrent inbound connections. */
const MAX_CLIENTS = 200;

/**
 * Receive mail directly on port 25 (or wherever SMTP_INBOUND_PORT points).
 * One inbound connection per message; each envelope recipient is handed to
 * the same intake the Cloudflare handler uses. Rejected mail gets a 550
 * during DATA, so the sender sees the routing rule's reason.
 */
export function startSmtpListener(
	env: CloudflareEnv,
	mailer: Mailer,
	options: { port: number; host?: string; maxSize: number; hostname?: string; tls: { keyPath: string; certPath: string } | null },
) {
	// STARTTLS is only offered with a real certificate; smtp-server's built-in
	// one has a public private key, and advertising it would mislead senders.
	const server = new SMTPServer({
		name: options.hostname,
		authOptional: true,
		disabledCommands: options.tls ? ["AUTH"] : ["AUTH", "STARTTLS"],
		...(options.tls ? { key: readFileSync(options.tls.keyPath), cert: readFileSync(options.tls.certPath) } : {}),
		size: options.maxSize,
		banner: "Dispatch",
		maxClients: MAX_CLIENTS,
		// Refuse unroutable recipients up front. Accepting every RCPT let anyone
		// make the server store a full copy of a large message per bogus address.
		onRcptTo(address, session: SMTPServerSession, callback) {
			if (session.envelope.rcptTo.length >= MAX_RECIPIENTS) {
				callback(Object.assign(new Error("Too many recipients"), { responseCode: 452 }));
				return;
			}
			const sender = session.envelope.mailFrom ? session.envelope.mailFrom.address : null;
			resolveInboundAddress(getDb(env), address.address, sender)
				.then((decision) => {
					if (!decision) {
						callback(Object.assign(new Error("No such recipient here"), { responseCode: 550 }));
						return;
					}
					// Refuse a blocked recipient here, per recipient: at DATA one 550 would
					// bounce the whole message, including recipients that accepted it.
					if (decision.action === "reject") {
						callback(Object.assign(new Error(decision.rejectReason ?? "Message rejected by routing rule"), { responseCode: 550 }));
						return;
					}
					callback();
				})
				.catch((error) => {
					console.error(`SMTP recipient check failed for ${address.address}`, error);
					callback(Object.assign(new Error("Temporary failure, try again later"), { responseCode: 451 }));
				});
		},
		onData(stream, session: SMTPServerSession, callback) {
			const chunks: Buffer[] = [];
			// smtp-server only flags an oversized message and keeps streaming it; stop
			// buffering at the limit so a huge DATA cannot exhaust memory before the 552.
			stream.on("data", (chunk: Buffer) => {
				if (!stream.sizeExceeded) chunks.push(chunk);
			});
			stream.on("end", async () => {
				if (stream.sizeExceeded) {
					const error = Object.assign(new Error("Message exceeds size limit"), { responseCode: 552 });
					callback(error);
					return;
				}
				const raw = Buffer.concat(chunks);
				let attachmentLimitReason: string | null;
				try {
					attachmentLimitReason = await inboundAttachmentLimitReasonFromRaw(toArrayBuffer(raw));
				} catch (error) {
					console.error("SMTP attachment inspection failed", error);
					callback(Object.assign(new Error("Temporary failure, try again later"), { responseCode: 451 }));
					return;
				}
				if (attachmentLimitReason) {
					callback(Object.assign(new Error(attachmentLimitReason), { responseCode: 552 }));
					return;
				}
				const from = session.envelope.mailFrom ? session.envelope.mailFrom.address : "";
				const headers = parseHeaders(raw);
				// Nothing on this path checks SPF/DKIM/DMARC, so any Authentication-Results
				// header here was written by the sender. The spam engine trusts that header
				// (it scores dmarc=pass as a strong ham signal), so it must not survive intake.
				delete headers["authentication-results"];
				delete headers["arc-authentication-results"];
				let rejectReason: string | null = null;
				let rejectTemporary = false;
				let stored = 0;
				for (const recipient of session.envelope.rcptTo) {
					const result = await intakeIncomingMail(
						env,
						{ from, to: recipient.address, raw: toArrayBuffer(raw), headers },
						{
							reject: (reason, rejectOptions) => {
								rejectReason = reason;
								if (rejectOptions?.temporary) rejectTemporary = true;
							},
							forward: async (destination, extra, options) => {
								// Send failures throw. A routing forward then temp-fails the sender so
								// it can be retried. Copy forwards catch that throw and still store the mail.
								const envelopeFrom = options?.envelopeFrom || from;
								const bytes = options?.raw ?? prependRawHeaders(raw, extra ?? {});
								const sent = await mailer.sendRaw(envelopeFrom, destination, Buffer.from(bytes));
								if (!sent && !mailer.configured) {
									console.error(`SMTP forward skipped for ${recipient.address} -> ${destination}: outbound mail is not configured`);
								}
								return sent;
							},
						},
					).catch((error) => {
						console.error(`SMTP intake failed for ${recipient.address}`, error);
						return null;
					});
					if (!result) {
						callback(Object.assign(new Error("Temporary failure, try again later"), { responseCode: 451 }));
						return;
					}
					if (result.action !== "reject") stored += 1;
				}
				if (rejectReason) {
					// One DATA reply covers every recipient. A temporary failure becomes 451 only
					// when nothing was stored; otherwise a retry would duplicate the stored copies.
					const responseCode = rejectTemporary && stored === 0 ? 451 : 550;
					callback(Object.assign(new Error(rejectReason), { responseCode }));
					return;
				}
				callback();
			});
		},
	});
	server.on("error", (error) => console.error("SMTP listener error", error));
	server.listen(options.port, options.host ?? "0.0.0.0", () => {
		console.log(`SMTP inbound listening on ${options.host ?? "0.0.0.0"}:${options.port}`);
	});
	return server;
}

/** Header map in the shape the Worker handler provides: lower-cased names, folded lines joined. */
export function parseHeaders(raw: Buffer): Record<string, string> {
	const text = new TextDecoder("latin1").decode(raw.subarray(0, Math.min(raw.length, 256 * 1024)));
	const end = text.search(/\r?\n\r?\n/);
	const block = (end >= 0 ? text.slice(0, end) : text).replace(/\r?\n[ \t]+/g, " ");
	const headers: Record<string, string> = {};
	for (const line of block.split(/\r?\n/)) {
		const index = line.indexOf(":");
		if (index <= 0) continue;
		const name = line.slice(0, index).trim().toLowerCase();
		if (!(name in headers)) headers[name] = line.slice(index + 1).trim();
	}
	return headers;
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
	return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}
