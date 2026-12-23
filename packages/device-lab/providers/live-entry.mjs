#!/usr/bin/env node
// Shows one live screen over standard input and output. The program that starts it owns the
// connection, so no port is opened and the screen is let go when that program ends.
import { createLiveControl } from "./application/live-control.mjs";
import { encodeLiveEvent, encodeLiveFrame, readLiveLines } from "./contracts/live-wire.mjs";
import { listWebScreens, openWebScreen } from "./display/web-live.mjs";
import { createX11LiveSource, listX11Screens } from "./display/x11-live.mjs";

const [id, ...rest] = process.argv.slice(2);
if (id === "list" && !rest.length) {
    process.stdout.write(JSON.stringify((await Promise.all([listWebScreens(), listX11Screens()])).flat()) + "\n");
    process.exit(0);
}
const source = rest.length ? null : id === "x11" ? createX11LiveSource() : openWebScreen(id ?? "");
if (!source) {
    process.stderr.write("Usage: live-entry.mjs list|<screen id>\n");
    process.exit(2);
}
const control = createLiveControl(source, {
    event(event) {
        const message = encodeLiveEvent(event);
        if (event.type === "ended") process.stdout.write(message, () => process.exit(0)); else process.stdout.write(message);
    },
    frame(number, frame) { process.stdout.write(encodeLiveFrame(number, frame)); },
});
const stop = reason => void control.stop(reason).catch(() => process.exit(1));
const read = readLiveLines(request => control.receive(request));
process.stdin.on("data", chunk => { try { read(chunk); } catch { stop("input-invalid"); } });
process.stdin.on("end", () => stop("viewer-left"));
process.stdout.on("error", () => stop("viewer-left"));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop("stopped"));
control.start().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : "live-start-failed"}\n`);
    process.exit(1);
});
