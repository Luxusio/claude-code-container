import { afterEach, describe, expect, it, vi } from "vitest";
import { changeSetting } from "../../web/app/setting.js";
import { firstPlace, remember, remembered } from "../../web/app/last.js";
import { containerOf, startButton, unusable } from "../../web/sessions/place.js";

afterEach(() => vi.unstubAllGlobals());

describe("the place where a page opens", () => {
    const projects = [{id:"old",archived:true},{id:"a",archived:false},{id:"b",archived:false}];
    const sessions = (project: string) => project === "b" ? [{id:"s1"}] : [];
    it("is the last session, then its project, then the first one", () => {
        expect(firstPlace({project:"b",session:"s1"},projects,sessions)).toEqual({project:"b",session:"s1"});
        expect(firstPlace({project:"b",session:"gone"},projects,sessions)).toEqual({project:"b"});
        // Archived or removed since. A session of another project must not be mixed in.
        expect(firstPlace({project:"old",session:"s1"},projects,sessions)).toEqual({project:"a"});
        expect(firstPlace({},[],sessions)).toBeUndefined();
    });
    it("survives a browser without storage and a damaged entry", () => {
        vi.stubGlobal("localStorage",{getItem() { throw new Error("denied"); },setItem() { throw new Error("denied"); }});
        remember({project:"a"});
        expect(remembered()).toEqual({});
        vi.stubGlobal("localStorage",{getItem:() => "{broken"});
        expect(remembered()).toEqual({});
        vi.stubGlobal("localStorage",{getItem:() => "null"});
        expect(remembered()).toEqual({});
    });
});

describe("the container of a new session", () => {
    it("says what the button will do and never offers a start that cannot work", () => {
        const button = (answer: Parameters<typeof containerOf>[0]) => startButton("docker",containerOf(answer),true);
        expect(button({ready:true})).toEqual({action:"시작"});
        for (const reason of ["none","stopped","busy"]) expect(button({ready:false,reason})).toEqual({action:"컨테이너 준비하고 시작"});
        for (const reason of ["unavailable","unverified","profile-missing","something-new"]) expect(button({ready:false,reason}).blocked).toBeTruthy();
        expect(startButton("local",unusable("x"),true)).toEqual({action:"시작"});
        expect(startButton("local",unusable("x"),false).blocked).toBeTruthy();
    });
    it("names the reason for choosing this computer", () => {
        expect(containerOf({ready:false,reason:"unavailable",code:"engine-missing"}).instead).toBe("Docker가 설치되어 있지 않아");
        expect(containerOf({ready:false,reason:"unavailable",code:"constructor"}).instead).toBe("Docker가 꺼져 있거나 응답하지 않아");
        expect(containerOf({ready:false,reason:"new"}).instead).toBeTruthy();
    });
});

describe("a changed setting", () => {
    const settings = (seconds: number, defaultTool = "claude") => ({defaultTool,inbox:{showRead:false,refreshSeconds:seconds},usage:{warningPercent:20}});
    it("keeps what another window changed meanwhile", async () => {
        let current = settings(10), other = true;
        const request = vi.fn(async (action: string, params?: {candidate: typeof current; expected: typeof current}) => {
            if (action === "pageSettings") return structuredClone(current);
            if (other) { other = false; current = settings(10,"codex"); }
            if (JSON.stringify(params!.expected) !== JSON.stringify(current)) throw Object.assign(new Error("changed"),{code:"changed"});
            return current = params!.candidate;
        });
        const {before,saved} = await changeSetting({request} as unknown as Parameters<typeof changeSetting>[0],"seconds",30);
        expect(before).toBe(10);
        expect(saved).toEqual(settings(30,"codex"));
    });
    it("gives up when the file changes all the time, and passes other failures on", async () => {
        const failing = (code: string) => vi.fn(async (action: string) => {
            if (action === "pageSettings") return settings(10);
            throw Object.assign(new Error(code),{code});
        });
        const busy = failing("changed"), refused = failing("invalid");
        await expect(changeSetting({request:busy} as never,"seconds",30)).rejects.toMatchObject({code:"changed"});
        expect(busy).toHaveBeenCalledTimes(6);
        await expect(changeSetting({request:refused} as never,"seconds",30)).rejects.toMatchObject({code:"invalid"});
        expect(refused).toHaveBeenCalledTimes(2);
    });
});
