import { expect, it } from "vitest";
import { RequestError } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import "../../web/app/messages.js";
import type { Session } from "../../web/app/store.js";
import { whyNot } from "../../web/sessions/resume.js";

const explained = (session: Session, error: unknown) => explain(error,"",whyNot(session,error));
const shown = (code: string, refs: Session["refs"], kind: "state" | "outside" | "defect" = "state") =>
    explained({refs} as Session,new RequestError(code,"x",undefined,{kind,action:"sessionStart",incident:"1-2"}));

it("explains a refused conversation by where and with what it was started", () => {
    const docker = {runtime:"claude",environment:"docker"}, local = {runtime:"claude",environment:"local"}, last = {runtime:"antigravity",environment:"local"};
    expect(shown("other-account",docker)?.text).toMatch(/^이 프로필은 지금/);
    expect(shown("other-account",local)?.text).toMatch(/^이 컴퓨터에 지금 로그인된 계정이/);
    expect(shown("conversation-open",local)?.text).toMatch(/^이 대화는 다른 세션에서/);
    expect(shown("conversation-open",last)?.text).toMatch(/Antigravity 세션이 마지막 대화를/);
    // The next step stays, and so do the words for everything that is no matter of the conversation.
    expect(shown("account-login",docker,"outside")).toMatchObject({text:expect.stringMatching(/^이 대화를 시작한 계정이/),next:{panel:"accounts"}});
    expect(shown("runtime-missing",local)?.text).toBe("선택한 도구가 이 컴퓨터에 설치되어 있지 않습니다.");
});

it("keeps the request that failed in the report of a defect", () => {
    expect(shown("internal",{runtime:"claude"},"defect")?.copy).toContain("sessionStart");
    expect(explained({refs:{runtime:"claude"}} as Session,new Error("x"))?.text).toContain("화면에서 오류가 났습니다");
});
