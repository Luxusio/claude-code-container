import { spawn, spawnSync } from "child_process";
import { bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, currentNativeRuntimeInvocation, type BoundNativeRuntimeRunner } from "./container-runtime.js";
import { captureInteractiveTerminal } from "./tooling/adapters/interactive-terminal.js";

export const sessionMarker = "CCC_TERMINAL_SESSION";
// Closing the docker client leaves its process in the container. Every process of
// the session inherited the marker, so this ends exactly those.
export const finishScript = `
for name in HUP KILL; do
  for dir in /proc/[0-9]*; do
    tr '\\0' '\\n' < "$dir/environ" 2>/dev/null | grep -qx "${sessionMarker}=$1" && kill -$name "\${dir#/proc/}" 2>/dev/null
  done
  [ $name = KILL ] || sleep 1
done
exit 0`;

/** `finish` ends what an interrupted command leaves in the container. It outlives this process, which cannot wait for it. */
export async function runContainerCommand(runtime: string, args: string[], interactive: boolean, runner?: BoundNativeRuntimeRunner, finish?: readonly string[]): Promise<number> {
    if (!runner && (runtime === "docker" || runtime === "podman")) {
        const current = currentNativeRuntimeInvocation();
        runner = bindNativeRuntimeInvocation(current?.runtime === runtime ? current : captureNativeRuntimeInvocation(runtime));
    }
    if (!interactive) return (runner ? runner.spawnSync(args, { stdio: "inherit" }) : spawnSync(runtime, args, { stdio: "inherit" })).status ?? 1;

    return new Promise<number>((resolve) => {
        const restoreTerminal = captureInteractiveTerminal();
        let child: ReturnType<typeof spawn>;
        try { child = runner ? runner.spawn(args, { stdio: "inherit" }) : spawn(runtime, args, { stdio: "inherit" }); }
        catch (error) { restoreTerminal(); throw error; }
        const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
        let settled = false;
        let interrupted = false;
        function settle(status: number): void {
            if (settled) return;
            settled = true;
            child.removeListener("close", onClose);
            child.removeListener("error", onError);
            for (const signal of signals) process.removeListener(signal, interrupt);
            restoreTerminal();
            resolve(status);
        }
        function onClose(code: number | null, signal: NodeJS.Signals | null): void {
            settle(!interrupted && signal === null && code !== null && Number.isFinite(code) ? code : 1);
        }
        function onError(): void { settle(1); }
        function interrupt(): void {
            interrupted = true;
            // Existing cleanup handlers exit synchronously, so a grace timer cannot run.
            try { child.kill("SIGKILL"); } catch { /* The owned client may already have exited. */ }
            if (finish) {
                try {
                    const own = [...finish], options = { stdio: "ignore", detached: true, windowsHide: true } as const;
                    const last = runner ? runner.spawn(own, options) : spawn(runtime, own, options);
                    last.on("error", () => { /* The container stays as it is. */ });
                    last.unref();
                } catch { /* The container stays as it is. */ }
            }
            settle(1);
        }
        child.once("close", onClose);
        child.once("error", onError);
        for (const signal of signals) process.prependListener(signal, interrupt);
    });
}
