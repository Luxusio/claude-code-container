import { AutomationError, isObject, type JsonObject } from "../domain/json.js";
import { withProfile, type Definition } from "../domain/rule.js";
import type { Operation } from "../ports/engine.js";

/** What an operation gets for this input, in a run and in its preview: the account of the rule is filled in, and what does not fit is refused. */
export function accepted({profile}: Pick<Definition,"profile">, operation: Operation, input: unknown, invalid: (schema: Operation["input"], value: unknown) => string | undefined): JsonObject {
    if (!isObject(input)) throw new AutomationError("input","입력은 이름과 값의 묶음이어야 합니다.");
    const whole = withProfile({profile},input,operation), problem = invalid(operation.input,whole);
    if (problem) throw new AutomationError("input",problem);
    return whole;
}
