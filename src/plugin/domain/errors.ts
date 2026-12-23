import { CccError, kindOf } from "../../failure/domain/index.js";

/** The message is shown to the user. */
export class ExtensionError extends CccError {
    constructor(code: string, message: string) {
        // An extension can choose any code. Its failure is never one of CCC.
        const kind = kindOf(code);
        super(code,message,{kind:kind === undefined || kind === "defect" ? "outside" : kind});
        this.name = "ExtensionError";
    }
}
