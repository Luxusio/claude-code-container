import type { LiveEvent, LiveFrame } from '../ports/live-control.mjs';
export const LIVE_WIRE_VERSION: number;
export function encodeLiveEvent(event: LiveEvent): Buffer;
export function encodeLiveFrame(number: number, frame: LiveFrame): Buffer;
export function readLiveMessages(onMessage: (message: { event: LiveEvent; frame?: undefined } | { frame: LiveFrame & { frame: number }; event?: undefined }) => void): (chunk: Buffer) => void;
export function readLiveLines(onRequest: (request: unknown) => void): (chunk: Buffer) => void;
