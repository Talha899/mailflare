/**
 * The message to show for an API error body. Routes return either a string or
 * zod's `error.flatten()` ({ formErrors: string[], fieldErrors: { field: string[] } });
 * the latter used to surface as a bare "Request failed".
 */
export function getApiErrorMessage(error: unknown, fallback: string): string {
	if (typeof error === "string" && error.trim()) return error;
	if (error && typeof error === "object") {
		const { formErrors, fieldErrors } = error as { formErrors?: unknown; fieldErrors?: unknown };
		if (Array.isArray(formErrors)) {
			const first = formErrors.find((message): message is string => typeof message === "string" && !!message);
			if (first) return first;
		}
		if (fieldErrors && typeof fieldErrors === "object") {
			for (const [field, messages] of Object.entries(fieldErrors as Record<string, unknown>)) {
				const first = Array.isArray(messages) ? messages.find((message) => typeof message === "string" && message) : null;
				if (first) return `${field}: ${first}`;
			}
		}
	}
	return fallback;
}
