import { expect, it, vi } from "vitest";
import type { Session } from "../../web/app/store.js";
import type { TerminalStatus } from "../../web/terminal/terminal.js";

vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn()}));
import { RequestError } from "../../web/app/contract.js";
import { standing } from "../../web/terminal/surface.js";
import { readProblem } from "../../web/terminal/texts.js";

const note = (exitCode: number, refs: Session["refs"]) => standing({state:"exited"} as TerminalStatus,{exitCode,refs,state:"exited",mode:"pty"} as Session)?.text;

it("says what helps when a tool of this computer ends with an error, and only then", () => {
    expect(note(1,{runtime:"claude",environment:"local"})).toMatch(/^오류로 종료됨 \(코드 1\)\. .*AI 도구에서 버전을 확인하고.*업데이트하거나 다시 설치하세요\.$/);
    expect(note(0,{runtime:"claude",environment:"local"})).not.toContain("업데이트");
    expect(note(1,{runtime:"shell",environment:"local"})).not.toContain("업데이트");
    // The tools of a container are not the ones of that page.
    expect(note(1,{runtime:"claude",environment:"docker"})).not.toContain("업데이트");
});

it("says that the program may go on, also if the connection found the server away before it knew what was asked", () => {
    for (const code of ["offline","unconfirmed"]) expect(readProblem(new RequestError(code,"",undefined,{kind:"outside"}))?.text).toContain("아직 실행 중일 수 있습니다");
});
