import { expect, it, vi } from "vitest";
import type { Session } from "../../web/app/store.js";
import type { TerminalStatus } from "../../web/terminal/terminal.js";

vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn()}));
import { RequestError } from "../../web/app/contract.js";
import { standing } from "../../web/terminal/surface.js";
import { readProblem } from "../../web/terminal/texts.js";

const note = (exitCode: number, refs: Session["refs"]) => standing({state:"exited"} as TerminalStatus,{exitCode,refs,state:"exited",mode:"pty"} as Session)?.text;

it("says what helps when a tool of this computer ends with an error, and only then", () => {
    const failed = note(1,{runtime:"claude",environment:"local"});
    expect(failed).toMatch(/^오류로 종료됨 \(코드 1\)\. 출력은 그대로 볼 수 있습니다\. 먼저 위 출력의 오류 내용을 확인하세요\. 시작하자마자 끝났다면 계정 및 설정 > AI 도구에서 실행 파일과 버전을 확인하고, 필요하면 해당 도구를 직접 업데이트하거나 다시 설치하세요\.$/);
    const emptyFailed = standing({state:"exited",empty:true} as TerminalStatus,{exitCode:1,refs:{runtime:"claude",environment:"local"},state:"exited",mode:"pty"} as Session)?.text;
    expect(emptyFailed).not.toContain("출력의 오류 내용");
    expect(emptyFailed).toContain("계정 및 설정 > AI 도구");
    expect(note(0,{runtime:"claude",environment:"local"})).not.toContain("업데이트");
    expect(note(130,{runtime:"claude",environment:"local"})).not.toContain("업데이트");
    expect(note(130,{runtime:"claude",environment:"local"})).not.toContain("AI 도구");
    expect(note(1,{runtime:"shell",environment:"local"})).not.toContain("업데이트");
    // The tools of a container are not the ones of that page.
    expect(note(1,{runtime:"claude",environment:"docker"})).not.toContain("업데이트");
});

it("says that the program may go on, also if the connection found the server away before it knew what was asked", () => {
    for (const code of ["offline","unconfirmed"]) expect(readProblem(new RequestError(code,"",undefined,{kind:"outside"}))?.text).toContain("아직 실행 중일 수 있습니다");
});

it("does not claim an already-exited offline session may still run or that its output is visible (Pass 6 terminal #1)", () => {
    for (const code of ["offline","unconfirmed"]) {
        const text = readProblem(new RequestError(code,"",undefined,{kind:"outside"}),true)?.text ?? "";
        expect(text).toContain("출력을 읽지 못했습니다");
        expect(text).not.toContain("아직 실행 중일 수 있습니다");
    }
    const offlineExited = standing({state:"exited",connected:false} as TerminalStatus,{exitCode:0,refs:{runtime:"shell",environment:"local"},state:"exited",mode:"pty"} as Session)?.text ?? "";
    expect(offlineExited).toContain("종료됨.");
    expect(offlineExited).not.toContain("출력은 그대로 볼 수 있습니다");
    const offlineFailed = standing({state:"exited",connected:false} as TerminalStatus,{exitCode:1,refs:{runtime:"claude",environment:"local"},state:"exited",mode:"pty"} as Session)?.text ?? "";
    expect(offlineFailed).not.toContain("출력은 그대로 볼 수 있습니다");
    expect(offlineFailed).not.toContain("출력의 오류 내용");
    expect(offlineFailed).toContain("계정 및 설정 > AI 도구");
});
