import { describe, expect, it } from "vitest";
import { dockerInfo, engineRefused, rememberDockerInfo, rememberedDockerInfo } from "../runtime/adapters/docker-info.js";
import { dockerInfoAnswer } from "./helpers/docker-info.js";
import { nativeRuntimeInvocationFixture } from "./helpers/native-runtime-fixture.js";

describe("what Docker says about itself", () => {
    it("is read from one answer", () => {
        expect(dockerInfo(dockerInfoAnswer("Docker Desktop", { security: ["name=seccomp", "name=rootless"], version: "29.1.0-rd" })))
            .toEqual({ system: "Docker Desktop", rootless: true, clientVersion: "29.1.0" });
        expect(dockerInfo(dockerInfoAnswer("Ubuntu"))).toEqual({ system: "Ubuntu", rootless: false });
        expect(dockerInfo('{"ID":"x","SecurityOptions":null,"ServerErrors":null,"ClientInfo":null}')).toEqual({ system: "", rootless: false });
    });

    it.each([
        ["only the program answered", '{"ID":"","ServerErrors":["Cannot connect to the Docker daemon"],"ClientInfo":{"Version":"27.1.1"}}'],
        ["it broke off", '{"ID":"x","OperatingSystem":"Ubuntu","ServerErrors":["unexpected EOF"]}'],
        ["it says nothing of an engine", '{"ClientInfo":{"Version":"27.1.1"}}'], ["no JSON", "Ubuntu"], ["nothing", ""], ["null", "null"], ["no output", undefined],
    ])("is no answer of the engine: %s", (_name, printed) => {
        const invocation = nativeRuntimeInvocationFixture();
        expect(dockerInfo(printed)).toBeUndefined();
        rememberDockerInfo(invocation, printed);
        expect(rememberedDockerInfo(invocation)).toBeUndefined();
    });

    it("names a refusal only when there is one", () => {
        expect(engineRefused('{"ServerErrors": [ "no" ]}')).toBe(true);
        for (const printed of ['{"ServerErrors":[]}', '{"ServerErrors":null}', dockerInfoAnswer("Ubuntu"), "", undefined]) expect(engineRefused(printed)).toBe(false);
    });

    it("is kept for the same engine only", () => {
        const first = nativeRuntimeInvocationFixture(), second = nativeRuntimeInvocationFixture();
        rememberDockerInfo(first, dockerInfoAnswer("Ubuntu"));
        expect([rememberedDockerInfo(first)?.system, rememberedDockerInfo(second)]).toEqual(["Ubuntu", undefined]);
    });
});
