import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanName, firstLine, nameFrom } from "../agent/domain/name.js";
import { wakingWords } from "../agent/domain/message.js";
import { applySettings, generalSettings, namesFromPrompt, portableSettings, readSettingsFile } from "../home/presentation/settings.js";
import { sessionNames } from "../server/adapters/names.js";
import { shortFolder } from "./helpers/short-folder.js";

let home: string;
beforeEach(() => { home = shortFolder("ccc-n-"); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("makes one short clean line of a prompt", () => {
    expect(nameFrom("로그인 오류를 고쳐줘")).toBe("로그인 오류를 고쳐줘");
    expect(nameFrom("a\u202eb\u0007 c")).toBe("a b  c");
    expect([...nameFrom("가".repeat(80))!]).toHaveLength(60);
    expect([...cleanName("😀".repeat(80))]).toHaveLength(60);
    // Emoji are joined to one picture, and a Mac gives Korean in parts.
    for (const name of ["👨‍👩‍👧 가족 ❤️","👩🏽‍💻 일","❤️‍🔥"]) expect(cleanName(name)).toBe(name);
    expect(cleanName("a\u200db\u200d")).toBe("a b");
    expect(cleanName("한글 이름 ".repeat(8).normalize("NFD"))).toBe("한글 이름 ".repeat(8).trim());
    expect(cleanName("👨‍👩‍👧".repeat(9),12)).toBe("👨‍👩‍👧".repeat(2) + "…");
    for (const command of ["","/clear","/model opus",wakingWords,"  " + wakingWords + "  "]) expect(nameFrom(command)).toBeUndefined();
    expect(nameFrom("/Users/me/app 폴더의 테스트를 고쳐줘")).toContain("/Users/me/app");
    expect(firstLine("Delegated task:\n\n  검토해줘\n둘째 줄")).toBe("검토해줘");
});

it("takes no name from a line that could hold a secret, and lets ordinary work through", () => {
    for (const line of ["ghp_abcdefghijklmnop1234 로 로그인해","password: hunter2","비밀번호는 바다1234","내 토큰은 abc 이야",
        "API key = 12ab","DB_PASSWORD=x npm test","curl https://me:pw@example.com",
        "Tr0ub4dor&3","deploy with 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "use aB3dE5gH7jK9mN1pQ3sT5vW7 now","AKIAIOSFODNN7EXAMPLE 확인",
        "DB 비번 qwer1234 로 접속해서 확인해줘","비밀번호 hunter2로 로그인해줘","비밀번호를 hunter2로 바꿔줘","비밀번호는hunter2",
        "비번은바다1234야","비밀번호는 hunter 야","hunter2 비밀번호로 접속해줘","비밀번호 1234로 들어가","PIN 482913 으로 인증",
        "use password hunter2 for admin","the password for admin is hunter2","my password is swordfish","password P@ssword please",
        "passwords: a, b","login admin/hunter2!","로그인 admin / hunter2","mysql -uroot -phunter2","mysql -u root -psecret shop",
        "sshpass -p swordfish ssh me@host","curl -u admin:hunter2 http://x","curl --user admin:pw http://x","tool --password swordfish"])
        expect(nameFrom(line),line).toBeUndefined();
    for (const line of ["src/server/composition/user-server.ts 정리","PAY-1234 결제 오류","비밀번호 찾기 화면 만들기","token 만료 처리 추가",
        "fix createSessionNameFromPromptFeature","claude-code-container-2 문서 갱신","2026-12-22 배포 확인",
        "https://example.com/a/b 읽고 요약해줘",
        "토큰이 만료되면 로그인 화면으로 보내줘","비밀번호가 틀렸을 때 메시지를 고쳐줘","비밀번호는 필수로 바꿔줘",
        "token is not refreshed after login, fix it","password is wrong error on login page","비밀번호는 8자 이상으로 검사해줘",
        "비밀번호 해시를 sha256에서 argon2로 바꿔줘","token v2 로 옮겨줘","OAuth2 token 갱신 추가","토큰 PAY-1234 이슈 처리",
        "비밀번호 화면 login2.ts 정리","token 만료를 15m 으로 줄여줘","fix the password check!","로그인 page/form 정리",
        "mkdir -p src/a1 하고 파일 옮겨줘","docker run -p8080:80 -u 1000:1000 추가","pin node version in CI"])
        expect(nameFrom(line),line).toBe(line);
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
    // A line with a secret is not kept anywhere and changes nothing. The next prompt gives the name.
    names.expect(project,c);
    naming.offer(c,"password: hunter2");
    expect(naming.wanted(c)).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(home,".ccc/server/sessions/names.json"),"utf8")).not.toContain("hunter2");
    naming.offer(c,"테스트도 추가해줘");
    expect([names.read(project).get(c),naming.wanted(c)]).toEqual(["테스트도 추가해줘",false]);
    names.rename(project,c,"");
    names.given(other,randomUUID(),"Delegated task:\n다른 일");
    expect(names.read(project,new Set([a])).size).toBe(3); // too young to be missed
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

it("never takes the line above a delegated task for its name", () => {
    const names = sessionNames({enabled:() => true,report:vi.fn()}), project = randomUUID(), naming = names.of(project,vi.fn());
    for (const task of ["/review 결제 모듈","비밀번호는 hunter2 로 접속해서 확인"]) {
        const id = randomUUID();
        names.given(project,id,"Delegated task:\n" + task);
        // The hook of the first prompt sends its first line.
        naming.offer(id,"Delegated task:");
        expect(naming.wanted(id),task).toBe(true);
        naming.offer(id,"결제 오류를 고쳐줘");
        expect(names.read(project).get(id)).toBe("결제 오류를 고쳐줘");
    }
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
