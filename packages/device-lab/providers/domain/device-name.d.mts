/** What to say about an id that a new device cannot have, or null for a good one. */
export function newDeviceIdFault(id: string): string | null;
/** The id part of a name the user chose; different names give different ids. Empty only for an empty name. */
export function deviceNameSlug(value: unknown, options: { fallback: string; kept?: string; limit?: number }): string;
/** Whether two ids lead to one folder on Windows and macOS. */
export function sameDeviceFolder(one: unknown, other: unknown): boolean;
/** What to say when a new device cannot have this id beside the ones there are, or null. */
export function newDeviceFault(devices: {id?: unknown}[], id: string): string | null;
