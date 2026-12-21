import { expect, it } from "vitest";
import { portableSettings } from "../home/presentation/settings.js";

it("opens the web panel with legacy Gemini defaults", () => {
    expect(portableSettings({defaultTool:"gemini"}).defaultTool).toBe("agy");
});

it("exports only whitelisted portable fields", () => {
    const safe = portableSettings({defaultTool:"codex",remote:{key:"private"},credentials:"sensitive",inbox:{showRead:true}});
    expect(safe).toEqual({version:1,defaultTool:"codex",inbox:{showRead:true,refreshSeconds:10},usage:{warningPercent:20}});
    expect(()=>portableSettings({usage:{warningPercent:400}})).toThrow();
    expect(()=>portableSettings({inbox:{token:"secret"}})).toThrow();
});
