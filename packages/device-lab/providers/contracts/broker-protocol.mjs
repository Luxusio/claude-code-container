// One wire contract shared by the MCP, host CLI and integration runners.
// Bump for incompatible changes or fixes that require replacing an older broker.
// Package releases alone do not change compatibility.
// Version 11 also requires native iOS Shutdown confirmation before stopped publication.
// Version 12 admits macOS snapshot methods with destructive confirmation at the broker.
// Version 13 requires one guarded iOS shutdown reissue within the original allowance.
// Version 14 requires the staged, verified Hyper-V elevation loader and its shared expiry.
// Version 15 resets previous Windows Sandbox connection evidence on runtime start/stop.
// Version 16 replaces brokers from before the checks and records of the device commands were rewritten (2026-12-28).
// Version 17 replaces brokers that keep an undrawn page without a picture (2026-12-29).
// A broker outlives an update of CCC: raise the number in every release or installed build that changes its program.
// Replace older daemons before reusing their in-memory adapter implementation.
export const DEVICE_BROKER_PROTOCOL_VERSION = 17;
export function isCompatibleBrokerProtocol(value) {
    return value === DEVICE_BROKER_PROTOCOL_VERSION;
}
