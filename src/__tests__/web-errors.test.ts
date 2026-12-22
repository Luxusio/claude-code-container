import { expect, it } from "vitest";
import { codes } from "../failure/domain/index.js";
import { RequestError } from "../../web/app/contract.js";
import { explain, hasText, register, setBuild } from "../../web/app/errors.js";
// They register the texts of their area.
import "../../web/accounts/words.js";
import { explainCode } from "../../web/environments/words.js";

const secret = "ghp_VerySecretToken1234567890";
const failure = (code: string, more: ConstructorParameters<typeof RequestError>[3] = {}, details?: unknown) => new RequestError(code,"",details,more);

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

it("names the next step, and the time when a limit ends", () => {
    const shown = explain(failure("account-limit",{kind:"outside"},{retryAt:Date.UTC(2026,0,2,3)}));
    expect(shown).toMatchObject({text:expect.stringMatching(/가장 이른 초기화: .*1월/),next:{panel:"accounts"}});
});

it("shows a defect with its number, and says when something may have changed", () => {
    setBuild("abc");
    const shown = explain(failure("internal",{kind:"defect",incident:"1234-5678",action:"gitRun",uncertain:true,original:"CCC failed."}));
    expect(shown).toMatchObject({kind:"defect",title:"CCC 내부 오류",incident:"1234-5678",text:expect.stringContaining("일부 적용됐을 수")});
    expect(shown?.copy).toMatch(/1234-5678[\s\S]*gitRun[\s\S]*internal[\s\S]*abc/);
    expect(explain(failure("bad-request",{kind:"defect"}))?.text).toContain("새로고침");
});

it("prefers the exact words of the server, then those of the feature, then the general ones", () => {
    register("trial",{conflict:"이미 쓰는 이름입니다.",busy:{text:d => d.by + "이(가) 사용 중입니다.",next:{label:"열기",panel:"x"}}});
    register("trialDeep",{conflict:"더 정확한 글"});
    const text = (code: string, action: string, original = "", details?: unknown) => explain(failure(code,{action,original},details))?.text;
    expect(text("conflict","trialSave")).toBe("이미 쓰는 이름입니다.");
    expect(text("conflict","trialDeepSave")).toBe("더 정확한 글");
    expect(text("conflict","trialSave","서버가 쓴 글")).toBe("서버가 쓴 글");
    expect(text("conflict","other","English")).toBe("같은 요청이 다른 내용으로 이미 처리되었습니다.");
    expect(explain(failure("busy",{action:"trialSave"},{by:"app"}))).toMatchObject({text:"app이(가) 사용 중입니다.",next:{panel:"x"}});
    expect(() => register("trial",{})).toThrow();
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

it("explains a code that a finished operation left like the same failure of a request", () => {
    expect(explainCode("interrupted")).toMatchObject({kind:"unsure",text:expect.stringContaining("현재 상태를 확인하세요")});
    expect(explainCode("engine-missing")).toMatchObject({kind:"outside",title:"Docker를 사용할 수 없습니다"});
    expect(explain(failure("name-taken",{kind:"input",action:"accountPreview"}))?.text).toBe("이미 쓰는 프로필 이름입니다.");
});

/** They show the general sentence of their kind and the code, until their feature registers a text. The list may only become shorter. */
const withoutText = `
    abort-failed activation-failed activation-timeout base-ambiguous base-missing branch-exists branch-failed branch-in-use
    branch-invalid cancel-ignored cancelled changing code commit-failed confirm conflicts container contribution-refused
    conversation-account conversation-open conversation-unknown crashed default-missing delivery-missing different-repository dirty disabled diverged
    duplicate ended events-dropped exists extension-error extension-missing extension-stopped failed fetch-failed fetch-first files-changed filter-local
    flood folder-in-way git-failed git-missing git-refused git-slow gone hang held here hidden host-unknown id-changed inbox-full incompatible input
    integrity invalid-name job-failed last-folder limited links-broken locked login login-renewing login-required lost-commits main
    manifest-invalid merge-commit missing nested no-amend no-author no-branch no-channel no-commit no-match no-operation no-remote no-shared
    no-target not-a-repository not-allowed not-configured not-connected not-linked not-ours not-permitted not-readable not-saved nothing
    nothing-staged operation options other-account others-staged output outside overlap overwrites package-invalid package-too-large package-unsafe
    permission-denied permission-review place-unknown project-needed protocol provider-failed push-refused raced redirected refused
    remote-unreachable replay repository-empty repository-invalid resolve-failed review-needed running same sessions setting-invalid
    several-addresses source-missing stage-failed staged stash-failed stash-partial step-missing stopped submodule-work switch-refused target-folder
    time-limit timeout too-large unauthorized unavailable uncertain unfinished unknown-copy unknown-operation unknown-provider
    unknown-repository unknown-session unknown-state unpushed unreachable unstage-failed untrusted up-to-date upload-incomplete url-invalid whole-file
    worktree-failed
`.trim().split(/\s+/);
it("lists the codes without a text of their own", () => {
    expect(Object.values(codes).flat().filter(code => code !== "aborted" && !hasText(code)).sort()).toEqual(withoutText);
    expect(withoutText.length).toBeLessThanOrEqual(157);
});
