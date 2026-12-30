import { expect, it } from "vitest";
import { codes, kindOf } from "../failure/domain/index.js";
import { RequestError } from "../../web/app/contract.js";
import "../../web/files/texts.js";
import { canOpenNext, explain, explainLine, hasPlace, hasText, placeOfNext, register, saysWay, setBuild, setNextPlace, usableNext } from "../../web/app/errors.js";
import "../../web/app/messages.js";
// Registers its texts.
import "../../web/repositories/panel.js";
// They register the texts of their area.
import "../../web/accounts/words.js";
import "../../web/boards/source.js";
import { explainCode } from "../../web/environments/words.js";
// They register the texts of their area.
import { containerOf } from "../../web/sessions/place.js";
import { refusal } from "../automation/domain/refusal.js";
import "../../web/plugins/words.js";
import "../../web/sessions/resume.js";

const secret = "ghp_VerySecretToken1234567890";
const failure = (code: string, more: ConstructorParameters<typeof RequestError>[3] = {}, details?: unknown) => new RequestError(code,"",details,more);

it("takes no folder of one project into another one", () => {
    const next = {label:"",panel:"environments",scope:{project:"a",checkout:"tree",profile:"work"}};
    expect(placeOfNext(next,{project:"b"})).toEqual({project:"b"});
    expect(placeOfNext(next,{project:"a",checkout:"main"})).toEqual({project:"a",checkout:"main",profile:"work"});
    expect(placeOfNext(next)).toEqual(next.scope);
    expect(placeOfNext({label:"",panel:"install",scope:{tool:"codex"}},{project:"b"})).toEqual({project:"b",tool:"codex"});
});
it("offers no step to the tool of a project for a request that was about none", () => {
    const next = {label:"",panel:"repositories"}, asked = failure("folder-missing",{action:"projectOpen"});
    expect([hasPlace(next,asked),hasPlace(next,asked,undefined,"a")]).toEqual([false,false]);
    expect(hasPlace(next,asked,{project:"b"},"a")).toBe(true);
    expect(hasPlace({...next,scope:{project:"b"}},failure("folder-missing",{action:"gitState",about:{project:"b"}}))).toBe(true);
    expect(hasPlace(next,failure("folder-missing"),undefined,"a")).toBe(true);
});
it("shows nothing for what the user cancelled", () => {
    expect(explain(failure("aborted"))).toBeUndefined();
    expect(explain(new DOMException("x","AbortError"))).toBeUndefined();
});

it("takes the kind from the server, and never calls an answer without one an error of the user", () => {
    expect(explain(failure("engine-unavailable",{kind:"outside"}))).toMatchObject({kind:"outside",title:"Docker를 사용할 수 없습니다",
        text:expect.stringContaining("Docker가 꺼져")});
    expect(explain(failure("something-new",{kind:"input"}))).toMatchObject({kind:"input",text:expect.stringMatching(/\(something-new\)$/)});
    expect(explain(failure("invalid"))?.kind).toBe("state");
});

it.each([["engine-forbidden",/권한이 없습니다.*usermod.*docker-users/],["engine-context-missing",/docker context use default/],
    ["engine-remote",/다른 컴퓨터.*DOCKER_HOST/],["engine-colima",/colima start/]])("says why Docker cannot be reached and what to do, everywhere: %s",(code,text) => {
    for (const shown of [explain(failure(code,{kind:"outside"})),explainCode(code)])
        expect(shown).toMatchObject({title:"Docker를 사용할 수 없습니다",text:expect.stringMatching(text),next:{panel:"environments"}});
    expect(containerOf({ready:false,reason:"unavailable",code}).text).toMatch(text);
    expect(refusal(code)).toMatchObject({means:"user",about:"container",text:expect.stringMatching(text)});
});

it("says how many sessions fill a project and which of them rest", () => {
    const text = (details?: object) => explain(failure("limit",{kind:"state"},details))?.text;
    expect(text({running:8,resting:["로그인 고치기","Claude 2"]})).toMatch(/8개.*종료하세요.*‘로그인 고치기’, ‘Claude 2’/);
    expect(text({running:8,resting:[]})).not.toContain("쉬고 있는");
    // All projects together are full, or the program that holds the terminals is of an earlier version.
    expect(text()).toContain("열린 터미널이 너무 많습니다");
});

it("names the next step, and the time when a limit ends", () => {
    const shown = explain(failure("account-limit",{kind:"outside"},{retryAt:Date.UTC(2026,0,2,3)}));
    expect(shown).toMatchObject({text:expect.stringMatching(/초기화: .*1월/),next:{panel:"accounts"}});
});

it("says for the start of a session that its container has to be replaced, and where", () => {
    const shown = explain(failure("replace-needed",{action:"sessionStart",original:"This project's container can control the Docker of this computer."}));
    expect(shown).toMatchObject({text:expect.stringMatching(/실행 환경에서 교체하세요\.$/),next:{panel:"environments"}});
});

it("shows a defect with its number, and says when something may have changed", () => {
    setBuild("abc");
    const shown = explain(failure("internal",{kind:"defect",incident:"1234-5678",action:"gitRun",uncertain:true,original:"CCC failed."}));
    expect(shown).toMatchObject({kind:"defect",title:"CCC 내부 오류",incident:"1234-5678",text:expect.stringContaining("일부 적용됐을 수")});
    expect(shown?.copy).toMatch(/1234-5678[\s\S]*gitRun[\s\S]*internal[\s\S]*abc/);
    expect(explain(failure("bad-request",{kind:"defect"}))?.text).toContain("새로고침");
});

it("prefers the words of the feature, then a Korean message of the server, then the general ones", () => {
    register("trial",{conflict:"이미 쓰는 이름입니다. 바꾸세요.",busy:{text:d => d.by + "이(가) 사용 중입니다.",next:{label:"열기",panel:"x"}}});
    register("trialDeep",{conflict:"더 정확한 글을 보세요."});
    const text = (code: string, action: string, original = "", details?: unknown) => explain(failure(code,{action,original},details))?.text;
    expect(text("conflict","trialSave")).toBe("이미 쓰는 이름입니다. 바꾸세요.");
    expect(text("conflict","trialDeepSave")).toBe("더 정확한 글을 보세요.");
    expect(text("conflict","trialSave","The name 로그인 is taken.")).toBe("이미 쓰는 이름입니다. 바꾸세요.");
    expect(text("conflict","other","서버가 쓴 글입니다.")).toBe("서버가 쓴 글입니다. 목록을 새로 읽어 현재 상태를 확인하세요.");
    expect(text("conflict","other","English")).toMatch(/^같은 요청이 다른 내용으로 이미 처리되었습니다/);
    expect(explain(failure("busy",{action:"trialSave"},{by:"app"}))).toMatchObject({text:"app이(가) 사용 중입니다.",next:{panel:"x"}});
    expect(() => register("trial",{})).toThrow();
});

it("adds nothing to what a field takes, because that says what to correct", () => {
    const text = (details?: unknown) => explain(failure("invalid",{kind:"input",original:"별칭은 1자부터 60자까지 쓸 수 있습니다."},details))?.text;
    expect(text({field:"alias"})).toBe("별칭은 1자부터 60자까지 쓸 수 있습니다.");
    expect(text()).toMatch(/고친 뒤 다시 시도하세요\.$/);
});
it("tells the last folder of a project from one in use, wherever it is disconnected", () => {
    const text = (code: string) => explain(failure(code,{action:"other"}))?.text;
    expect(text("in-use")).toBe("이 폴더에서 실행 중인 세션을 먼저 종료하세요.");
    expect(text("last-folder")).toContain("마지막 폴더");
});

it("calls an exception of the page a defect, one number for one place, without its message or the private address", () => {
    const broken = (message: string) => { const error = new TypeError(message); error.stack = "TypeError: " + message + "\n    at x (http://127.0.0.1:1/"
        + secret + "/app.js:1:2)\n    at chunk-A1.js:3:4"; return error; };
    const first = explain(broken("cannot read " + secret)), again = explain(broken("other"));
    expect(first).toMatchObject({kind:"defect",incident:expect.stringMatching(/^P-\d{4}-\d{4}$/)});
    expect(again?.incident).toBe(first?.incident);
    expect(first?.copy).toContain("app.js:1:2");
    expect(JSON.stringify(first)).not.toContain(secret);
    expect(explain("thrown text " + secret)).toMatchObject({kind:"defect",copy:expect.not.stringContaining(secret)});
});

it("names in a failure of the repositories what a request left behind and what Git answered", () => {
    const text = (code: string, details?: unknown, action = "repositoryFork") => explain(failure(code,{action,original:"English"},details))?.text;
    expect(text("filter-local",{left:["/a/b"]})).toMatch(/Git 필터[\s\S]*남겨 둔 폴더: \/a\/b$/);
    expect(text("files-changed",{files:["1","2","3","4","5","6"]})).toMatch(/파일: 1, 2, 3, 4, 5 등$/);
    expect(text("git-failed",{reason:"cannot lock ref"})).toMatch(/Git의 답: cannot lock ref$/);
    expect(text("provider-failed",{service:"GitHub"},"repositorySearch")).toMatch(/^GitHub에서 답을 받지 못했습니다/);
    expect(text("base-missing")).toBe("기준 브랜치나 커밋을 찾을 수 없습니다. 이름을 확인하세요.");
    // Unsaved work, a folder that needs this one, and a place that nobody could read are three reasons.
    expect(text("submodule-work",undefined,"repositoryClean")).toMatch(/^서브모듈에 다른 곳에 없는 작업이 있습니다/);
    expect(text("used-elsewhere",undefined,"repositoryClean")).toMatch(/^다른 폴더가 이 사본 안의 저장소를 사용합니다/);
    expect(text("not-readable",undefined,"repositoryClean")).toMatch(/무엇이 사라지는지 알 수 없어 정리하지 않습니다/);
});

it("explains a failure of the repositories in Korean also if the English message holds a Korean name", () => {
    const text = (code: string, original: string, details?: unknown, action = "repositoryFork") => explain(failure(code,{action,original},details))?.text;
    expect(text("base-missing","The base 없는가지 does not exist in this repository. Fetch it or choose another one."))
        .toBe("기준 브랜치나 커밋을 찾을 수 없습니다. 이름을 확인하세요.");
    expect(text("folder-in-way","A folder is already at /a/work--로그인. Move it or choose another branch name.",{left:["/a/로그인"]}))
        .toMatch(/^만들 위치에 이미 폴더가 있습니다[\s\S]*남겨 둔 폴더: \/a\/로그인$/);
    expect(text("git-failed","Git could not do this. cannot lock ref 'refs/heads/잠금'",{reason:"cannot lock ref 'refs/heads/잠금'"}))
        .toBe("원인을 해결한 뒤 다시 시도하세요.\nGit의 답: cannot lock ref 'refs/heads/잠금'");
    for (const action of ["checkoutConnect","repositoryRelink"])
        expect(text("folder-taken","This folder is connected to the project 가계부.",undefined,action)).toMatch(/^이미 다른 프로젝트에 연결된 폴더입니다/);
});

it("explains a damaged file in Korean also if its path is Korean, and names the file", () => {
    const file = "/Users/홍길동/.ccc/server/repositories/records.json";
    const shown = explain(failure("state-unreadable",{kind:"outside",action:"repositoryOverview",
        original:"This saved state is damaged. It was left unchanged: " + file},{file}));
    expect(shown?.text).toMatch(/^CCC가 저장한 상태를 읽을 수 없습니다\. 파일은 바꾸지 않았습니다\./);
    expect(shown?.text.endsWith("\n파일: " + file)).toBe(true);
    const log = "/Users/홍길동/.ccc/server/pty/owner.log";
    expect(explain(failure("owner-not-started",{action:"sessionStart",original:"The terminal owner did not start. See " + log},{file:log}))?.text)
        .toMatch(/^터미널 프로세스를 시작하지 못했습니다/);
    // A sentence that CCC wrote for the user still says more.
    const sentence = "이전 세션 목록(/a/b)을 읽을 수 없습니다. 새 세션을 열면 계속합니다.";
    expect(explain(failure("state-unreadable",{action:"sessionList",original:sentence}))?.text).toMatch(new RegExp("^" + sentence.replace(/[()/.]/g,"\\$&")));
});

it("does not send the user to another project if the folder belongs to this one", () => {
    const shown = explain(failure("folder-connected",{kind:"input",action:"repositoryRelink",original:"This folder is already connected to this project."}));
    expect(shown).toMatchObject({kind:"input",text:"이미 이 프로젝트에 연결된 폴더입니다. 다른 폴더를 고르세요."});
});

it("names what stops Git from writing into a repository, and what to do about it", () => {
    const path = "/r/.git/config.worktree";
    const said = (details: object) => explain(failure("not-permitted",{action:"repositoryPrepare",original:"Git would change files elsewhere."},details));
    expect(said({path,to:"/home/u/.bashrc"})).toMatchObject({next:{panel:"git"},text:expect.stringMatching(/변경 화면.*허용[\s\S]*\n링크: \/r\/\.git\/config\.worktree → \/home\/u\/\.bashrc$/)});
    expect(said({path})?.text).toMatch(/지우거나[\s\S]*\n항목: \/r\/\.git\/config\.worktree$/);
});

it("explains a code that a finished operation left like the same failure of a request", () => {
    expect(explainCode("interrupted")).toMatchObject({kind:"unsure",text:expect.stringContaining("현재 상태를 확인하세요")});
    expect(explainCode("engine-missing")).toMatchObject({kind:"outside",title:"Docker를 사용할 수 없습니다"});
    expect(explain(failure("name-taken",{kind:"input",action:"accountPreview"}))?.text).toMatch(/^이미 쓰는 프로필 이름입니다/);
    expect(explain(failure("invalid-name",{kind:"input",action:"accountPreview"}))?.text).toMatch(/예약어.*입력하세요\.$/);
    expect(explain(failure("file-binary",{kind:"input",action:"fileWrite"}))?.text).toMatch(/저장하지 않았습니다.*다시 저장하세요\.$/);
    expect(explain(failure("remains",{action:"repositoryClean"}))?.text).toMatch(/정리가 중간에 끊겨/);
    expect(explain(failure("remains",{action:"repositoryClean"}))?.text).not.toContain("(remains)");
    expect(explain(failure("environment-unknown",{action:"repositoryClean"}))?.text).toMatch(/Docker 컨테이너/);
    expect(explain(failure("environment-unknown",{action:"repositoryClean"}))?.text).not.toContain("(environment-unknown)");
});

/** They show the general sentence of their kind and the code, until their feature registers a text. The list may only become shorter. */
const withoutText = `
    cancelled code confirm conflicts contribution-refused delivery-missing diverged duplicate ended exists fetch-first
    gone held here hidden id-changed inbox-full incompatible input integrity lost-commits main manifest-invalid merge-commit
    missing no-amend no-author no-branch no-channel no-commit no-match no-operation no-remote not-a-repository not-allowed not-configured
    not-connected not-linked nothing nothing-staged options others-staged output outside overlap overwrites package-invalid
    package-too-large package-unsafe permission-review place-unknown plugin-missing project-needed raced replay repository-invalid
    review-needed running same sessions setting-invalid several-addresses staged step-missing stopped target-folder too-large unauthorized
    uncertain unknown-session unknown-state untrusted up-to-date upload-incomplete whole-file
`.trim().split(/\s+/);
/** No request is answered with them, so the page never shows them. */
const onlyInLog = ["links-not-saved","messages-unreadable"];
it("lists the codes without a text of their own", () => {
    expect(Object.values(codes).flat().filter(code => !onlyInLog.includes(code) && code !== "aborted" && kindOf(code) !== "defect" && !hasText(code)).sort()).toEqual(withoutText);
    expect(withoutText.length).toBeLessThanOrEqual(76);
});

it("says the one reason why a folder cannot be disconnected", () => {
    const refused = (code: string, message: string) => explain(new RequestError(code,message,undefined,{action:"checkoutDisconnect"}))?.text;
    expect(refused("in-use","End the sessions in this folder first.")).toBe("이 폴더에서 실행 중인 세션을 먼저 종료하세요.");
    expect(refused("in-use","이 폴더에서 세션이 시작되고 있습니다. 먼저 끝내세요.")).toBe("이 폴더에서 세션이 시작되고 있습니다. 먼저 끝내세요.");
    expect(refused("last-folder","Archive the project instead of removing its last folder.")).toMatch(/^프로젝트의 마지막 폴더라 .*보관하세요\.$/);
});

it("keeps a Korean server reason for plugin-stopped and falls back to Korean text otherwise", () => {
    const serverReason = "이 프로젝트에서는 쓰지 않는 플러그인입니다. 플러그인 설정에서 사용할 프로젝트에 넣으세요.";
    expect(explain(failure("plugin-stopped",{kind:"state",action:"pluginOpen",original:serverReason}))).toMatchObject({text:serverReason,next:{panel:"plugins"}});
    expect(explain(failure("plugin-stopped",{kind:"state",action:"pluginOpen",original:"stopped"}))).toMatchObject({text:"이 플러그인은 꺼져 있습니다. 설정에서 켜세요.",next:{panel:"plugins"}});
});

it("drops unusable project-tool next steps and restores fallback guidance without repeating titles", () => {
    try {
        setNextPlace(panel => panel === "repositories",() => undefined);
        const err = failure("folder-missing",{kind:"state",action:"projectOpen",original:"missing"});
        const raw = explain(err,"‘열기 하세요’:")!;
        expect(raw.next?.panel).toBe("repositories");
        expect(canOpenNext(raw.next!,err,undefined,undefined)).toBe(false);
        const fixed = usableNext(raw,err,undefined,undefined,"‘열기 하세요’:");
        expect(fixed.next).toBeUndefined();
        expect(saysWay(fixed.text)).toBe(true);
        const kept = usableNext(raw,err,{project:"a"},undefined,"‘열기 하세요’:");
        expect(kept.next?.panel).toBe("repositories");
    } finally {
        setNextPlace(() => false,() => undefined);
    }
    for (const code of ["abort-failed","commit-failed","remote-unreachable","login","not-saved","prepare-failed","redirected","not-responding","disk"]) {
        const shown = explain(failure(code,{kind:"outside",original:"failed"}))!;
        expect(saysWay(shown.text),code).toBe(true);
        expect(shown.text.startsWith(shown.title),code).toBe(false);
    }
});

it("explains offline reads distinctly, applies titlesByCode across kinds without hijacking, supports explainLine, and marks busy retryable (R3 L2, R4 L7, L12, L15)", () => {
    // R4 L7 & R6 L1: offline read vs plain offline write vs partial post-mutation offline write.
    const readOff = explain(failure("offline",{kind:"outside",action:"threadRead"},{read:true}))!;
    const writeOff = explain(failure("offline",{kind:"outside",action:"threadFinish"}))!;
    const partialOff = explain(failure("offline",{kind:"outside",action:"dashboardSave"},{partial:true}))!;
    expect(readOff.text).toContain("내용을 새로 읽지 못했습니다");
    expect(writeOff.text).toContain("요청을 보내지 못했습니다");
    expect(partialOff.text).toContain("앞선 단계");
    expect(partialOff.text).toContain("보내지 못했습니다");
    expect(saysWay(partialOff.text)).toBe(true);

    // R3 L2: explainLine prepends specific code titles (like disk) while skipping generic kind titles and avoiding duplicate prefixes.
    const diskShown = explain(failure("disk",{kind:"outside",original:"ENOSPC"}))!;
    expect(explainLine(diskShown)).toBe("디스크에 저장하지 못했습니다. 남은 공간과 폴더 권한을 확인하세요.");
    const limitShown = explain(failure("limit",{kind:"state",original:"자리가 없습니다."}))!;
    expect(explainLine(limitShown)).toBe(limitShown.text);
    expect(explainLine(limitShown).startsWith("지금은 할 수 없습니다")).toBe(false);
    expect(explain(failure("refused",{kind:"state",original:"꺼져 있습니다."}))?.title).toBe("지금은 할 수 없습니다");
    expect(explain(failure("refused",{kind:"outside",original:"denied"}))?.title).toBe("서비스가 거부했습니다");
    expect(explainLine({title:"폴더를 찾을 수 없습니다",text:"폴더를 찾을 수 없습니다. 다시 연결하세요."})).toBe("폴더를 찾을 수 없습니다. 다시 연결하세요.");

    // R4 L12: accurate file/folder titles across state/input kinds, without hijacking unrelated state/input prefixes.
    expect(explain(failure("file-readonly",{kind:"state",action:"fileWrite"}))?.title).toBe("파일을 저장할 수 없습니다");
    expect(explain(failure("folder-readonly",{kind:"state",action:"fileWrite"}))?.title).toBe("폴더에 저장할 수 없습니다");
    expect(explain(failure("file-unreadable",{kind:"state",action:"fileRead"}))?.title).toBe("파일이나 폴더를 읽을 수 없습니다");
    expect(explain(failure("folder-missing",{kind:"state",action:"fileList"}))?.title).toBe("폴더가 없습니다");
    expect(explain(failure("folder-unreadable",{kind:"input",action:"fileList"}))?.title).toBe("폴더에 접근할 수 없습니다");
    for (const [code,kind] of [["file-readonly","state"],["folder-readonly","state"],["file-unreadable","state"],["folder-missing","state"],["folder-unreadable","input"],["folder-replaced","state"],["folder-away","state"]] as const) {
        const shown = explain(failure(code,{kind,action:"fileRead"}))!;
        expect(shown.text.startsWith(shown.title),code).toBe(false);
    }
    expect(explain(failure("plugin-stopped",{kind:"state",action:"pluginOpen"}))?.title).toBe("지금은 할 수 없습니다");
    expect(explain(failure("environment-not-ready",{kind:"state",action:"threadSay"}))?.title).toBe("지금은 할 수 없습니다");
    expect(explain(failure("branch-exists",{kind:"state",action:"gitRun"}))?.title).toBe("지금은 할 수 없습니다");
    expect(explain(failure("fetch-first",{kind:"state",action:"gitRun"}))?.title).toBe("지금은 할 수 없습니다");

    // R4 L15: transient state codes busy/changing are retryable, while permanent file-binary is not.
    expect(explain(failure("busy",{kind:"state",action:"fileWrite"}))?.retryable).toBe(true);
    expect(explain(failure("changing",{kind:"state",action:"gitRun"}))?.retryable).toBe(true);
    expect(explain(failure("file-binary",{kind:"state",action:"fileRead"}))?.retryable).toBeUndefined();

    // R5 L1: page-outdated delivers server's Korean reload advice on threadSay and has fallback text containing 새로고침.
    expect(explain(failure("page-outdated",{kind:"state",action:"threadSay",original:"다른 창에서 메인 대화가 바뀌었거나 이전 화면입니다. 페이지를 새로고침한 뒤 다시 보내세요."}))?.text).toContain("새로고침");
    expect(explain(failure("page-outdated",{kind:"state"}))?.text).toContain("새로고침");
});
