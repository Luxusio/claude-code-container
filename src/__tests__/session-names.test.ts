import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanName, firstLine, nameFrom } from "../agent/domain/name.js";
import { applySettings, generalSettings, namesFromPrompt, portableSettings, readSettingsFile } from "../home/presentation/settings.js";
import { sessionNames } from "../server/adapters/names.js";

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync("/tmp/ccc-n-")); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("makes one short clean line of a prompt", () => {
    expect(nameFrom("로그인 오류를 고쳐줘")).toEqual({name:"로그인 오류를 고쳐줘"});
    expect(nameFrom("a\u202eb\u0007 c")).toEqual({name:"a b  c"});
    expect([...nameFrom("가".repeat(80)).name!]).toHaveLength(60);
    expect([...cleanName("😀".repeat(80))]).toHaveLength(60);
    for (const command of ["","/clear","/model opus"]) expect(nameFrom(command)).toEqual({later:true});
    expect(nameFrom("/Users/me/app 폴더의 테스트를 고쳐줘").name).toContain("/Users/me/app");
    expect(firstLine("Delegated task:\n\n  검토해줘\n둘째 줄")).toBe("검토해줘");
});

it("takes no name from a line that could hold a secret, and lets ordinary work through", () => {
    for (const line of ["ghp_abcdefghijklmnop1234 로 로그인해","password: hunter2","비밀번호는 바다1234","내 토큰은 abc 이야",
        "API key = 12ab","DB_PASSWORD=x npm test","curl https://me:pw@example.com",
        "Tr0ub4dor&3","deploy with 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "use aB3dE5gH7jK9mN1pQ3sT5vW7 now","AKIAIOSFODNN7EXAMPLE 확인"])
        expect(nameFrom(line),line).toEqual({});
    for (const line of ["src/server/composition/user-server.ts 정리","PAY-1234 결제 오류","비밀번호 찾기 화면 만들기","token 만료 처리 추가",
        "fix createSessionNameFromPromptFeature","claude-code-container-2 문서 갱신","2026-12-22 배포 확인",
        "https://example.com/a/b 읽고 요약해줘"])
        expect(nameFrom(line).name,line).toBe(line);
});

it("puts the user's name above the automatic one, hands names on, and forgets sessions that are gone", () => {
    let now = 0;
    const report = vi.fn(), names = sessionNames({enabled:() => true,report,now:() => now}), project = randomUUID(), other = randomUUID();
    const [a,b,c] = [randomUUID(),randomUUID(),randomUUID()], changed = vi.fn(), naming = names.of(project,changed);
    expect(naming.wanted(a)).toBe(false); // a session of an earlier server is not asked
    names.expect(project,a);
    naming.offer(a,"/clear");
    expect(naming.wanted(a)).toBe(true);
    naming.offer(a,"첫 요청");
    naming.offer(a,"둘째 요청");
    expect(naming.wanted(a)).toBe(false);
    expect(names.read(project).get(a)).toBe("첫 요청");
    names.rename(project,a,"  내 이름\n ");
    expect(names.read(project).get(a)).toBe("내 이름");
    names.expect(project,b,a);
    expect([names.read(project).get(b),naming.wanted(b)]).toEqual(["내 이름",false]);
    names.rename(project,a,"");
    expect(names.read(project).get(a)).toBe("첫 요청");
    // A line with a secret is not kept anywhere, and the next prompt is not tried instead.
    names.expect(project,c);
    naming.offer(c,"password: hunter2");
    expect(naming.wanted(c)).toBe(false);
    expect(readFileSync(join(home,".ccc/server/sessions/names.json"),"utf8")).not.toContain("hunter2");
    names.given(other,randomUUID(),"Delegated task:\n다른 일");
    expect(names.read(project,new Set([a])).size).toBe(2); // too young to be missed
    now = 61000;
    expect([...names.read(project,new Set([a])).keys()]).toEqual([a]);
    expect([...names.read(project).keys()].filter(id => id === b)).toEqual([]);
    expect([...names.read(other).values()]).toEqual(["다른 일"]);
    expect(report).not.toHaveBeenCalled();
    // Without readable names the sessions still have to be listed.
    writeFileSync(join(home,".ccc/server/sessions/names.json"),"{");
    expect(names.read(project).size).toBe(0);
    expect(naming.wanted(a)).toBe(false);
    expect(() => names.rename(project,a,"x")).toThrow();
    expect(report).toHaveBeenCalled();
});

it("asks nothing after the setting was turned off, and keeps the settings of earlier versions valid", () => {
    expect(namesFromPrompt()).toBe(true);
    const before = portableSettings();
    expect(before).not.toHaveProperty("sessions");
    applySettings({...before,sessions:{nameFromPrompt:false}},before);
    expect(namesFromPrompt()).toBe(false);
    expect(generalSettings().sessions).toEqual({nameFromPrompt:false});
    expect(readSettingsFile({version:2,sessions:{nameFromPrompt:false}}).sessions).toEqual({nameFromPrompt:false});
    // A page of an earlier version does not know the setting and must not undo it.
    applySettings({...before,defaultTool:"codex"},portableSettings());
    expect(namesFromPrompt()).toBe(false);
    const names = sessionNames({enabled:namesFromPrompt,report:error => { throw error; }}), project = randomUUID(), id = randomUUID();
    names.expect(project,id);
    names.given(project,id,"일");
    expect(names.of(project,() => undefined).wanted(id)).toBe(false);
    expect(names.read(project).size).toBe(0);
    names.rename(project,id,"직접");
    expect(names.read(project).get(id)).toBe("직접");
});
