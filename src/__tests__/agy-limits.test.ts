import { describe, expect, it } from "vitest";
import { agyQuotaWindows } from "../agent/domain/index.js";
import { staysOpen } from "../terminal/domain/held.js";

describe("agyQuotaWindows",() => {
    it("parses the live agy 1.6.7 usage --json groups into ordered CCC limit windows",() => {
        const windows = agyQuotaWindows([
            {
                name:"Gemini Models",
                buckets:[
                    {id:"gemini-weekly",name:"Weekly Limit Remaining",window:"weekly",remaining_fraction:0.21930532,reset_time:"2027-01-01T11:55:27Z"},
                    {id:"gemini-5h",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:0.65774846,reset_time:"2026-12-31T21:49:39Z"},
                ],
            },
            {
                name:"Claude and GPT models",
                buckets:[
                    {id:"3p-weekly",name:"Weekly Limit Remaining",window:"weekly",remaining_fraction:1},
                    {id:"3p-5h",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:1},
                ],
            },
        ]);
        expect(windows).toEqual([
            {label:"5시간",remaining:66,reset:Date.parse("2026-12-31T21:49:39Z"),models:"Gemini Models"},
            {label:"주간",remaining:22,reset:Date.parse("2027-01-01T11:55:27Z"),models:"Gemini Models"},
            {label:"5시간",remaining:100,models:"Claude and GPT models"},
            {label:"주간",remaining:100,models:"Claude and GPT models"},
        ]);
    });

    it("handles boundary fractions, custom window labels, invalid resets, empty groups, and 10-window cap",() => {
        expect(agyQuotaWindows([])).toEqual([]);
        expect(agyQuotaWindows([{name:"   ",buckets:[{window:"5h",remaining_fraction:0.5}]}])).toEqual([]);
        expect(agyQuotaWindows([
            {
                name:"Custom",
                buckets:[
                    {window:"daily",remaining_fraction:0,reset_time:"not-a-date"},
                    {window:"30m",remaining_fraction:0.001,reset_time:""},
                    {window:"24h",remaining_fraction:1.5},
                    {window:"2d",remaining_fraction:-0.2},
                    {name:"Burst",remaining_fraction:0.5},
                ],
            },
        ])).toEqual([
            {label:"30분",remaining:0.1,models:"Custom"},
            {label:"1일",remaining:0,models:"Custom"},
            {label:"24시간",remaining:100,models:"Custom"},
            {label:"2일",remaining:0,models:"Custom"},
            {label:"Burst",remaining:50,models:"Custom"},
        ]);

        const many = Array.from({length:6},(_,g) => ({
            name:"Group " + g,
            buckets:[
                {window:"5h",remaining_fraction:0.5},
                {window:"weekly",remaining_fraction:0.8},
            ],
        }));
        expect(agyQuotaWindows(many)).toHaveLength(10);
        expect(staysOpen("agy",["usage","--json"])).toBe(false);
        expect(staysOpen("agy",[])).toBe(true);
    });
});
