/**
 * Bounces, delivery reports and auto-replies must not be copy-forwarded.
 * Copies go out with the mailbox as MAIL FROM, so a dead copy address bounces
 * back to the mailbox; copying that bounce to the same dead address again
 * would loop forever, and two auto-responders would answer each other.
 *
 * Other automated mail (`Auto-Submitted: auto-generated`: password resets,
 * sign-in codes, notifications) and list mail are still copied: those are
 * exactly what a forwarding address is for.
 */
export function isAutomatedForCopyForwarding(envelopeFrom: string, headers: Record<string, string>): boolean {
	const lowerCased = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value ?? "")]));
	const header = (name: string) => (lowerCased.get(name) ?? "").trim().toLowerCase();
	const sender = envelopeFrom.trim().replace(/^<|>$/g, "").toLowerCase();
	if (!sender) return true;
	if (/^(mailer-daemon|postmaster)@/.test(sender)) return true;
	if (header("auto-submitted").startsWith("auto-replied")) return true;
	return header("content-type").startsWith("multipart/report");
}
