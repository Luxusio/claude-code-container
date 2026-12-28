import { describe, expect, it, vi } from "vitest";
import { performIosControl } from "../../../packages/device-lab/providers/adapters/ios-control-transfer.mjs";
import { iosControlRequest } from "../../../packages/device-lab/providers/domain/ios-control-transfer.mjs";
import { createIosScreenScales, iosPixelsPerPoint, iosPlaceInPoints, iosSourceInPixels } from "../../../packages/device-lab/providers/domain/ios-screen.mjs";
import { pngSize } from "../../../packages/device-lab/providers/adapters/png.mjs";
import { fakeIosScreenInfo, fakeIosScreenshot, fakePng } from "../helpers/fake-png.js";

const encoded = (width: number, height: number) => fakePng(7, width, height).toString("base64");

describe("places on the screen of an iPhone", () => {
    it.each([
        ["an iPhone", fakeIosScreenInfo, fakeIosScreenshot, 3],
        ["a turned iPhone whose picture stands upright", { screenSize: { width: 844, height: 390 }, scale: 3 }, fakeIosScreenshot, 3],
        ["an iPhone that shrinks its screenshots", { screenSize: { width: 414, height: 736 }, scale: 3 }, encoded(1080, 1920), 1920 / 736],
        ["an old WebDriverAgent without a screen size", { scale: 2 }, encoded(750, 1334), 2],
        ["a picture that is none", fakeIosScreenInfo, "bm90aGluZw==", null],
        ["no answer", null, null, null],
    ])("reads the scale of %s", (_name, info, screenshot, scale) => expect(iosPixelsPerPoint(info, pngSize(screenshot))).toBe(scale));

    it("turns pixels into points and a described screen into pixels", () => {
        expect(iosPlaceInPoints({ x: 585, y: 1266, durationMs: 700 }, 3)).toEqual({ x: 195, y: 422, durationMs: 700 });
        expect(iosPlaceInPoints({ x1: 3, y1: 6, x2: 9, y2: 12, durationMs: 300 }, 3)).toEqual({ x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 300 });
        expect(iosSourceInPixels('<Button name="x=&quot;5&quot;" index="4" x="10" y="-2" width="100" height="20.5"/>', 2))
            .toBe('<Button name="x=&quot;5&quot;" index="4" x="20" y="-4" width="200" height="41"/>');
    });

    it("measures a session once, and again after a failure", async () => {
        const scale = createIosScreenScales(), info = vi.fn(async () => fakeIosScreenInfo), picture = vi.fn<() => Promise<unknown>>(async () => null);
        await expect(scale("one", { info, picture })).rejects.toThrow("Try again");
        picture.mockResolvedValue({ width: 1170, height: 2532 });
        expect([await scale("one", { info, picture }), await scale("one", { info, picture })]).toEqual([3, 3]);
        expect(picture).toHaveBeenCalledTimes(2);
    });

    it("describes a screen whose picture the phone refuses, and measures it again for a gesture", async () => {
        const scale = createIosScreenScales(), info = async () => fakeIosScreenInfo, refused = async () => { throw new Error("unable to capture screen"); };
        expect(await scale("one", { info, picture: refused }, true)).toBe(3);
        await expect(scale("one", { info, picture: refused })).rejects.toThrow("unable to capture screen");
        expect(await scale("one", { info, picture: async () => ({ width: 1125, height: 2436 }) })).toBeCloseTo(2.886, 3);
        await expect(scale("two", { info: async () => ({ screenSize: fakeIosScreenInfo.screenSize }), picture: refused }, true)).rejects.toThrow("Try again");
    });

    it.each([
        ["mobile_tap", { x: 300, y: 600 }, [[100, 200]]],
        ["mobile_swipe", { x1: 300, y1: 600, x2: 30, y2: 60 }, [[100, 200], [10, 20]]],
    ])("sends %s to where the screenshot shows it, and answers with the place that was asked for", async (name, args, places) => {
        const actions: any[] = [], session = { serverUrl: "http://phone", sessionId: name };
        const fetchJson = async (url: string, options: { body?: string }) => {
            if (url.endsWith("/screenshot")) return { value: fakeIosScreenshot };
            const body = JSON.parse(options.body!);
            if (body.script === "mobile: deviceScreenInfo") return { value: fakeIosScreenInfo };
            actions.push(...body.actions[0].actions);
            return {};
        };
        const request = iosControlRequest(name, args);
        if (!request || !("name" in request)) throw new Error("not admitted");
        expect(await performIosControl(fetchJson, session, request)).toEqual({ kind: "succeeded" });
        expect(actions.filter(step => step.type === "pointerMove").map(step => [step.x, step.y])).toEqual(places);
        expect(JSON.stringify(request.payload)).toContain("300");
    });

    it("touches nothing when the screen can not be measured", async () => {
        const urls: string[] = [], request = iosControlRequest("mobile_tap", { x: 1, y: 2 });
        if (!request || !("name" in request)) throw new Error("not admitted");
        const outcome = await performIosControl(async url => { urls.push(url); return { value: null }; }, { serverUrl: "http://dark", sessionId: "s" }, request);
        expect(outcome).toMatchObject({ kind: "failed", message: expect.stringContaining("Try again") });
        expect(urls.some(url => url.endsWith("/actions"))).toBe(false);
    });
});
