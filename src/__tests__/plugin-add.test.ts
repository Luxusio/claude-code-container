import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { splitUpload } from "../../web/plugins/add.js";
import type { Plugin } from "../../web/plugins/model.js";
import { review } from "../../web/plugins/review.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

describe("splitUpload",() => {
    it("splits ASCII, multibyte Korean, emoji surrogate boundaries, empty strings, and tiny limits safely by UTF-8 bytes",() => {
        expect(splitUpload("")).toEqual([]);
        const ascii = "a".repeat(180001), asciiParts = splitUpload(ascii,90000);
        expect(asciiParts.map(p => Buffer.byteLength(p,"utf8"))).toEqual([90000,90000,1]);
        expect(asciiParts.join("")).toBe(ascii);

        const korean = "가".repeat(40000), koreanParts = splitUpload(korean,90000);
        expect(koreanParts).toHaveLength(2);
        expect(koreanParts.every(p => Buffer.byteLength(p,"utf8") <= 90000)).toBe(true);
        expect(koreanParts.join("")).toBe(korean);

        const boundary = "a".repeat(89999) + "😀a", emojiParts = splitUpload(boundary,90000);
        expect(emojiParts).toEqual(["a".repeat(89999),"😀a"]);
        expect(emojiParts.every(p => Buffer.byteLength(p,"utf8") <= 90000)).toBe(true);
        expect(emojiParts[0].endsWith("\ud83d")).toBe(false);

        expect(splitUpload("😀",2)).toEqual(["😀"]);
    });
});

describe("review pluginTitle resolution",() => {
    beforeEach(() => { standInPage(); vi.stubGlobal("HTMLElement",StandInElement); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it("renders human-readable pluginTitle for needs[] and falls back to plugin ID",() => {
        const plugin = {
            id:"alerts",name:"알림",description:"",follow:true,state:"review",projects:[],
            source:{type:"folder",path:"/p"},versions:[],settings:[],contributions:[],output:"",inUse:0,omitted:[],doubtful:[],
            waiting:{revision:"a".repeat(64),version:"1.0.0",at:1,approved:false,ran:false,files:[],
                permissions:[],provides:[],domains:[],skills:[],servers:[],automations:["알림"],views:[],
                needs:[{plugin:"slack"},{plugin:"other-kit"}],
                added:{permissions:[],provides:[],domains:[],main:false,servers:false}},
        } as unknown as Plugin;
        const node = review(plugin,false,{projects:"all",approve:() => undefined,decline:() => undefined,pluginTitle:id => id === "slack" ? "슬랙 연동" : id}) as unknown as StandInElement;
        expect(node.textContent).toContain("자동화에 함께 필요한 플러그인: 슬랙 연동, other-kit");
    });
});
