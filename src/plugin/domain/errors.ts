import { CccError, kindOf } from "../../failure/domain/index.js";

/** The message is shown to the user. */
export class PluginError extends CccError {
    constructor(code: string, message: string) {
        // A plugin can choose any code. Its failure is never one of CCC.
        const kind = kindOf(code);
        super(code,message,{kind:kind === undefined || kind === "defect" ? "outside" : kind});
        this.name = "PluginError";
    }
}
