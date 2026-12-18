/**
 * Guard for server-side requests to user-supplied URLs (webhooks). Without it
 * a webhook could target 127.0.0.1, the Docker network or a cloud metadata
 * endpoint, and the stored response snippet would read the answer back.
 */

export function ipv4Parts(host: string): number[] | null {
	const parts = host.split(".");
	if (parts.length !== 4) return null;
	const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
	return numbers.every((value) => value >= 0 && value <= 255) ? numbers : null;
}

/** The eight 16-bit groups of an IPv6 literal (a trailing dotted IPv4 is allowed), or null. */
export function ipv6Groups(host: string): number[] | null {
	if (!host.includes(":")) return null;
	let text = host;
	let v4Tail: number[] | null = null;
	const lastColon = text.lastIndexOf(":");
	const v4 = ipv4Parts(text.slice(lastColon + 1));
	if (v4) {
		v4Tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
		text = `${text.slice(0, lastColon + 1)}0:0`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	let words: string[];
	if (halves.length === 1) words = head;
	else {
		const fill = 8 - head.length - rest.length;
		if (fill < 1) return null;
		words = [...head, ...Array<string>(fill).fill("0"), ...rest];
	}
	if (words.length !== 8 || !words.every((word) => /^[0-9a-f]{1,4}$/.test(word))) return null;
	const groups = words.map((word) => parseInt(word, 16));
	if (v4Tail) groups.splice(6, 2, ...v4Tail);
	return groups;
}

/**
 * The IPv4 address an IPv6 literal carries, if any: IPv4-mapped (::ffff:a.b.c.d,
 * which URL parsing turns into ::ffff:7f00:1), IPv4-compatible (::a.b.c.d),
 * NAT64 (64:ff9b::/96) and 6to4 (2002::/16). Each can reach the IPv4 host.
 */
function embeddedIpv4(groups: number[]): string | null {
	const toV4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
	const zeroUntil = (end: number) => groups.slice(0, end).every((group) => group === 0);
	// IPv4-mapped: every value is an IPv4 address, including ::ffff:0.0.0.0 (localhost on Linux).
	if (zeroUntil(5) && groups[5] === 0xffff) return toV4(groups[6], groups[7]);
	// IPv4-compatible, except :: and ::1, which are IPv6 unspecified/loopback (checked below).
	if (zeroUntil(6) && (groups[6] !== 0 || groups[7] > 1)) return toV4(groups[6], groups[7]);
	if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) return toV4(groups[6], groups[7]);
	if (groups[0] === 0x2002) return toV4(groups[1], groups[2]);
	return null;
}

/** Loopback, private, link-local, CGNAT, multicast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
	const host = address.replace(/^\[|\]$/g, "").toLowerCase();
	const groups = ipv6Groups(host);
	const embedded = groups ? embeddedIpv4(groups) : null;
	if (embedded) return isPrivateAddress(embedded);
	const v4 = ipv4Parts(host);
	if (v4) {
		const [a, b] = v4;
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 192 && b === 0) ||
			(a === 198 && (b === 18 || b === 19)) ||
			a >= 224
		);
	}
	if (groups) {
		const unspecifiedOrLoopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] <= 1;
		// Teredo (2001:0::/32) tunnels to an IPv4 host; nothing legitimate needs it for a webhook.
		const teredo = groups[0] === 0x2001 && groups[1] === 0;
		if (unspecifiedOrLoopback || teredo) return true;
	}
	if (host.includes(":")) {
		return (
			host === "::" ||
			host === "::1" ||
			host.startsWith("fc") ||
			host.startsWith("fd") ||
			host.startsWith("fe8") ||
			host.startsWith("fe9") ||
			host.startsWith("fea") ||
			host.startsWith("feb") ||
			host.startsWith("ff")
		);
	}
	return false;
}

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);

/** Cheap checks that need no DNS: scheme, credentials and literal private hosts. */
export function getPublicUrlProblem(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "Enter a valid URL";
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return "Use an http or https URL";
	if (url.username || url.password) return "URLs with credentials are not allowed";
	const host = url.hostname.toLowerCase();
	if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
		return "Webhooks must point to a public address";
	}
	if (isPrivateAddress(host)) return "Webhooks must point to a public address";
	return null;
}
