import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { portableSettings, settingsProblem } from "../home/presentation/settings.js";

let home = "";
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-settings-"))); vi.stubEnv("HOME",home); mkdirSync(join(home,".ccc")); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
/** The settings of a computer whose config.json holds `config`. */
const saved = (config: object) => { writeFileSync(join(home,".ccc/config.json"),JSON.stringify(config)); return portableSettings(); };

it("opens the web panel with legacy Gemini defaults", () => {
    expect(saved({defaultTool:"gemini"}).defaultTool).toBe("agy");
});

it("exports only whitelisted portable fields", () => {
    expect(saved({defaultTool:"codex",remote:{key:"private"},credentials:"sensitive",inbox:{showRead:true}}))
        .toEqual({version:1,defaultTool:"codex",inbox:{showRead:true,refreshSeconds:10},usage:{warningPercent:20}});
    expect(settingsProblem()).toEqual({});
    // A value that is not allowed is named, and only its part falls back.
    expect(saved({usage:{warningPercent:400},inbox:{showRead:true}})).toMatchObject({usage:{warningPercent:20},inbox:{showRead:true}});
    expect(settingsProblem().problem).toContain("usage.warningPercent");
    expect(JSON.stringify(saved({inbox:{token:"secret"}}))).not.toContain("secret");
    expect(settingsProblem().problem).toMatch(/inbox\.token(?!.*secret)/);
});
    expect(safe).toEqual({version:1,defaultTool:"codex",inbox:{showRead:true,refreshSeconds:10},usage:{warningPercent:20}});
    expect(()=>portableSettings({usage:{warningPercent:400}})).toThrow();
    expect(()=>portableSettings({inbox:{token:"secret"}})).toThrow();
});
