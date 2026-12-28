import { expect, it } from "vitest";
import { exhausted } from "../credentials/domain/index.js";

it("does not wait for ever for a limit that never says when it resets", () => {
    const hour = 3600000, now = 100 * hour, empty = {label:"주간",remaining:0};
    expect([exhausted([empty],now,now - hour),exhausted([empty],now,now - 6 * hour)]).toEqual([{until:undefined},undefined]);
    // A limit with a reset counts until then, however long ago the CLI said it.
    expect(exhausted([{...empty,reset:now + 1}],now,now - 50 * hour)).toEqual({until:now + 1});
    expect(exhausted([{...empty,reset:now - 1}],now)).toBeUndefined();
});
