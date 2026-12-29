import { expect, it, vi } from "vitest";
import type { Session } from "../../web/app/store.js";
import type { TerminalStatus } from "../../web/terminal/terminal.js";

vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn()}));
import { standing } from "../../web/terminal/surface.js";

const note = (exitCode: number, refs: Session["refs"]) => standing({state:"exited"} as TerminalStatus,{exitCode,refs,state:"exited",mode:"pty"} as Session)?.text;

it("says what helps when a tool of this computer ends with an error, and only then", () => {
    expect(note(1,{runtime:"claude",environment:"local"})).toMatch(/^오류로 종료됨 \(코드 1\)\. .*AI 도구에서 버전을 확인하고.*업데이트하거나 다시 설치하세요\.$/);
    expect(note(0,{runtime:"claude",environment:"local"})).not.toContain("업데이트");
    expect(note(1,{runtime:"shell",environment:"local"})).not.toContain("업데이트");
    // The tools of a container are not the ones of that page.
    expect(note(1,{runtime:"claude",environment:"docker"})).not.toContain("업데이트");
});

it("says how to go on when Codex looks for a conversation where its folder was before, and nothing of that for a deleted one", () => {
    const file = "/sessions/2026/12/29/rollout-2026-12-29T13-20-55-01a2c1f6-04d6-7b80-9e62-35a7fc83f010.jsonl";
    // As Codex 0.180 writes it. The terminal breaks the line anywhere.
    const says = (folder: string, word = "resume") => ("Error: Failed to " + word + " session from " + folder + file + ": thread/resume failed: no rollout found for thread id 01a2c1f6 (code -32600)").replace(/.{90}/g,"$&\n");
    const ended = (screen: string, options: object, refs: Session["refs"] = {runtime:"codex",environment:"local"}) => standing({state:"exited"} as TerminalStatus,{id:"0123456789",exitCode:1,refs,state:"exited",mode:"pty"} as Session,screen,options);
    const now = {codexFolder:"/home/new user's/.codex",platform:"linux"}, moved = ended(says("/home/old user/.codex"),now);
    expect(moved?.text).toMatch(/^Codex가 이 대화를 예전 폴더 위치에서 찾다가.*아무것도 지우지 않습니다.*‘대화 이어가기’/s);
    expect(moved?.output).toBe("codex app-server daemon stop\nmkdir '/home/new user'\\''s/.codex/old-01234567' && mv '/home/new user'\\''s/.codex/state_'* '/home/new user'\\''s/.codex/old-01234567'");
    expect(ended(says("/home/old user/.codex","fork"),now)?.output).toBe(moved?.output);
    for (const other of [ended(says(now.codexFolder),now),ended(says("/home/old/.codex"),{}),ended("Error: something else",now),ended(says("/home/old/.codex"),now,{runtime:"codex",environment:"docker"})]) expect(other?.output).toBeUndefined();
    const windows = {codexFolder:"C:\\Users\\홍 길동\\.codex",platform:"win32"}, there = file.replaceAll("/","\\");
    const onWindows = (folder: string) => ended("Failed to resume session from " + folder + there + ": thread/resume failed",windows)?.output;
    expect(onWindows("C:\\Users\\김 하루\\.codex")).toBe('codex app-server daemon stop\nmkdir "C:\\Users\\홍 길동\\.codex\\old-01234567"\nmove "C:\\Users\\홍 길동\\.codex\\state_*" "C:\\Users\\홍 길동\\.codex\\old-01234567"');
    expect(onWindows("\\\\?\\c:\\users\\홍 길동\\.codex")).toBeUndefined();
});
