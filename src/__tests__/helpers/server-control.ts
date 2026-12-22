import type { FeatureContext } from "../../server/presentation/feature.js";

/** The server of a feature that has no business with it: ending or replacing it is a mistake. */
export function untouchedServer(): FeatureContext["server"] {
    const refuse = () => { throw new Error("This feature must not end the server."); };
    return {id:"server",release:"1.0.0",startedAt:0,entry:"/ccc/index.js",replace:refuse,end:refuse};
}
