import { validateNativeRuntimeInvocation } from "../../runtime/adapters/container-runtime-invocation.js";
import { NATIVE_RUNTIME_SELECTOR_KEYS } from "../../runtime/ports/container-runtime-invocation.js";

/** What CCC notes down about a local Docker, for a test that starts no container: the computer may have no Docker. */
export const dockerInvocation = () => validateNativeRuntimeInvocation({
    version:1,runtime:"docker",executable:"/fixture/runtime/docker",
    transport:{kind:"docker",host:"unix:///fixture/engine.sock",configDirectory:"/fixture/config",tls:{enabled:false,verify:false,caFile:null,certFile:null,keyFile:null}},
    selectors:Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key,null])),
});
