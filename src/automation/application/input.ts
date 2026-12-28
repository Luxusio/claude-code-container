import { AutomationError, isObject, type JsonObject } from "../domain/json.js";
import { withProfile, type Definition } from "../domain/rule.js";
import type { Operation } from "../ports/engine.js";

/** The input of an operation with the account of the rule filled in. */
export const completed = ({profile}: Pick<Definition,"profile">, operation: Operation, input: unknown) => isObject(input) ? withProfile({profile},input,operation) : undefined;
/** What an operation gets for this input, in a run and in its preview: completed, and what does not fit is refused. */
export function accepted(definition: Pick<Definition,"profile">, operation: Operation, input: unknown, invalid: (schema: Operation["input"], value: unknown) => string | undefined): JsonObject {
    const whole = completed(definition,operation,input);
    if (!whole) throw new AutomationError("input","입력은 이름과 값의 묶음이어야 합니다.");
    const problem = invalid(operation.input,whole);
    if (problem) throw new AutomationError("input",problem);
    return whole;
}
