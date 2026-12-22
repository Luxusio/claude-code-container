import type { CccError } from "./error.js";
import type { Kind } from "./kinds.js";

/** What a refused or failed request answers. The page reads `kind`, never the status. */
export interface FailureAnswer {
    code: string;
    kind: Kind;
    message: string;
    details?: unknown;
    /** Number of the entry in the output of the server. Only for a defect. */
    incident?: string;
    /** The defect happened while something was being changed, so that may have taken effect. */
    uncertain?: true;
}
const statuses: Record<Kind,number> = {input:400,state:409,outside:502,unsure:504,defect:500};
export const statusOf = (kind: Kind) => statuses[kind];
export const answerOf = ({code,kind,message,details}: CccError): FailureAnswer => ({code,kind,message,...(details === undefined ? {} : {details})});
