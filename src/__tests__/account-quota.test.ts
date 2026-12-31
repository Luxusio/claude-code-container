import { expect, it } from "vitest";
import { exhausted } from "../credentials/domain/index.js";

it("does not wait for ever for a limit that never says when it resets", () => {
    const hour = 3600000, now = 100 * hour, empty = {label:"주간",remaining:0};
    expect([exhausted([empty],now,now - hour),exhausted([empty],now,now - 6 * hour)]).toEqual([{until:undefined},undefined]);
    // A limit with a reset counts until then, however long ago the CLI said it.
    expect(exhausted([{...empty,reset:now + 1}],now,now - 50 * hour)).toEqual({until:now + 1});
    expect(exhausted([{...empty,reset:now - 1}],now)).toBeUndefined();
});

it("treats multi-group Antigravity quotas as exhausted only when every model group is exhausted", () => {
    const hour = 3600000, now = 100 * hour;
    const geminiEmpty = [
        {label:"5시간",remaining:0,reset:now + 2 * hour,models:"Gemini Models"},
        {label:"주간",remaining:0,reset:now + 10 * hour,models:"Gemini Models"},
    ];
    const thirdPartyFull = [
        {label:"5시간",remaining:100,models:"Claude and GPT models"},
        {label:"주간",remaining:100,models:"Claude and GPT models"},
    ];
    // Only Gemini exhausted -> Claude & GPT still available -> not exhausted.
    expect(exhausted([...geminiEmpty,...thirdPartyFull],now)).toBeUndefined();
    // Both groups exhausted -> earliest group reset (Gemini needs 10h for both windows, 3P needs 3h).
    const thirdPartyEmpty = [
        {label:"5시간",remaining:0,reset:now + 3 * hour,models:"Claude and GPT models"},
        {label:"주간",remaining:50,reset:now + 20 * hour,models:"Claude and GPT models"},
    ];
    expect(exhausted([...geminiEmpty,...thirdPartyEmpty],now)).toEqual({until:now + 3 * hour});
    // One group unknown reset + one group known reset -> known reset; both unknown -> until: undefined.
    const unknownReset = [{label:"주간",remaining:0,models:"Claude and GPT models"}];
    expect(exhausted([...geminiEmpty,...unknownReset],now)).toEqual({until:now + 10 * hour});
    expect(exhausted([{label:"주간",remaining:0,models:"Gemini Models"},...unknownReset],now)).toEqual({until:undefined});
});
