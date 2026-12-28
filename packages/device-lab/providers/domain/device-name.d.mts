/** The id part of a name the user chose; different names give different ids. Empty only for an empty name. */
export function deviceNameSlug(value: unknown, options: { fallback: string; kept?: string; limit?: number }): string;
