export type OperatorCandidate = { organizationId: string; createdAt: Date | string | number };

/** The organization created first among the candidates; ties keep the earlier candidate. */
export function pickOperatorOrganization(candidates: OperatorCandidate[]): string | null {
	let best: { organizationId: string; time: number } | null = null;
	for (const candidate of candidates) {
		const time = new Date(candidate.createdAt).getTime();
		if (!candidate.organizationId || Number.isNaN(time)) continue;
		if (!best || time < best.time) best = { organizationId: candidate.organizationId, time };
	}
	return best?.organizationId ?? null;
}
