export function isDiscoveredAndroidSerial(serial: unknown): boolean;
export function isAndroidWifiSerial(serial: unknown): boolean;
export function parseAndroidWifiEndpoint(value: unknown, fallbackPort?: unknown): {host: string; port: number} | null;
export function androidWifiSerial(host: unknown, port?: unknown): string | null;
export function androidWifiTarget(host: unknown, port?: unknown, serial?: unknown): string | null;
export function androidWifiTransport(serial: unknown, host: unknown, port: unknown): {type: "wifi"; host: string | null; port: number | null};
export function androidWifiAttachNext(backend: unknown, target: unknown, fallbackPort?: unknown): {tool: string; arguments: {backend: unknown; connection: string; host: string; port: number}} | null;
