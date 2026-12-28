// Checked by the normal strict architecture compiler; never invoked.
import { PROXY_PORT } from '../../localhost-proxy.js';
import { setupLocalhostProxy } from '../../localhost-proxy-setup.js';
import { createLocalhostProxyVerifier } from '../../network/application/localhost-proxy-setup.js';
import type { LocalhostProxyVerifierPorts } from '../../network/ports/localhost-proxy-setup.js';

function contracts() {
    const literalPort: 19999 = PROXY_PORT;
    const configured: void = setupLocalhostProxy('owned');
    // @ts-expect-error listener presence remains a synchronous semantic boolean
    const asyncPresence: LocalhostProxyVerifierPorts['proxyListenerPresent'] = async () => true;
    // @ts-expect-error native process result carriers do not cross the setup port
    const nativeObservation: LocalhostProxyVerifierPorts['proxyListenerPresent'] = () => ({status:0});
    // @ts-expect-error unavailable notification cannot silently become asynchronous
    const asyncUnavailable: LocalhostProxyVerifierPorts['reportUnavailable'] = async () => {};
    // @ts-expect-error direct-reach notification cannot silently become asynchronous
    const asyncReachable: LocalhostProxyVerifierPorts['reportDirectReachable'] = async () => {};
    // @ts-expect-error direct-reach notification carries latency, not terminal prose
    const stringLatency: LocalhostProxyVerifierPorts['reportDirectReachable'] = (_message: string) => undefined;
    // @ts-expect-error direct reach retains the exact 1500ms caller budget
    const wrongReach: LocalhostProxyVerifierPorts['directReach'] = (_container: string, _timeout: 5000) => ({reachable:false,latencyMs:0});
    const verifier = createLocalhostProxyVerifier({
    platform: () => 'linux', containerHostRemote: () => false,
    directReach: (_container: string, _timeout: number) => ({reachable: false, latencyMs: 7}),
    proxyListenerPresent: (_container: string) => true,
    debugFlag: () => undefined, reportDirectReachable: (_latencyMs: number) => undefined, reportUnavailable: (_container: string) => undefined,
    });
    const verified: void = verifier.setup('owned');
    // @ts-expect-error verifier remains synchronous
    const asyncVerified: Promise<void> = verifier.setup('owned');

    void [literalPort, configured, asyncPresence, nativeObservation, asyncUnavailable, asyncReachable, stringLatency, wrongReach, verifier, verified, asyncVerified];
}
void contracts;
