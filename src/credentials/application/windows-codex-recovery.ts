import type { WindowsCodexRecoveryPorts } from "../ports/windows-codex-recovery.js";
import { CccError } from "../../failure/domain/index.js";

export function createWindowsCodexRecovery<P, S>(ports: WindowsCodexRecoveryPorts<P, S>): { readonly run: () => undefined } {
    function run(): undefined {
        if (ports.probePrivateState() === "repair-required") {
            const { context, principal } = ports.qualifyPrivateState();
            for (const peer of ports.privateStatePeers(context)) {
                const user = ports.privatePeerUser(context, peer);
                if (user.kind === "unknown" || user.uid !== principal.uid) {
                    throw new CccError("in-use", "Codex private state is still used by a container with another user; stop that container before retrying");
                }
            }
            ports.repairPrivateState(context);
        }
        if (ports.probeControlSocket() === "recognized-disconnected") {
            const context = ports.qualifyControlSocket();
            for (const peer of ports.otherControlSocketPeers(context)) {
                // The link belongs to that server. Codex starts in this container without it, as on a computer where links work.
                if (ports.controlPeerServer(context, peer) === "may-be-serving") return undefined;
            }
            ports.quarantineControlSocket(context);
        }
        return undefined;
    }
    return { run };
}
