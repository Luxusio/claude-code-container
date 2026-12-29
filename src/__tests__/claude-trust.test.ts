import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkTrustedByClaude, isTrustedByClaude } from "../server/adapters/claude-trust.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real files and the real Git. What Claude Code 2.1.358 itself asks about was tried in a terminal for each of these cases.
let home: string, shop: string;
const noted = (paths: string[], file = join(home,".claude.json")) => {
    writeFileSync(file,JSON.stringify({projects:Object.fromEntries(paths.map(p => [p.replaceAll("\\","/"),{hasTrustDialogAccepted:true}]))}));
};
beforeEach(() => {
    home = realpathSync.native(temporaryHome()); shop = join(home,"work","shop");
    vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); vi.stubEnv("CLAUDE_CONFIG_DIR",undefined);
    mkdirSync(join(shop,"src"),{recursive:true}); mkdirSync(join(home,"away"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("counts what the user answered for a folder or one above it, and nothing else", () => {
    expect(isTrustedByClaude(shop)).toBe(false);
    noted([join(home,"work")]);
    expect([shop,join(shop,"src"),join(home,"away")].map(isTrustedByClaude)).toEqual([true,true,false]);
    noted([join(shop,"src")]); expect(isTrustedByClaude(shop)).toBe(false);
    writeFileSync(join(home,".claude.json"),"{"); expect(isTrustedByClaude(shop)).toBe(false);
});

it("counts the answer about a repository for its other working trees", () => {
    const git = (...args: string[]) => execFileSync("git",["-c","user.name=a","-c","user.email=a@example.com",...args],{cwd:shop,stdio:"ignore"});
    git("init","-q"); git("commit","-q","--allow-empty","-m","x"); git("worktree","add","-q",join(home,"away","tree"));
    noted([shop]); expect(isTrustedByClaude(join(home,"away","tree"))).toBe(true);
    const bare = join(home,"shop.git"); execFileSync("git",["clone","-q","--bare",shop,bare],{stdio:"ignore"}); execFileSync("git",["-C",bare,"worktree","add","-q",join(home,"away","own")],{stdio:"ignore"});
    expect(isTrustedByClaude(join(home,"away","own"))).toBe(false); noted([bare]); expect(isTrustedByClaude(join(home,"away","own"))).toBe(true);
    symlinkSync(join(home,"away","tree",".git"),join(home,"away",".git")); noted([shop]); expect([join(home,"away"),join(home,"away","tree")].map(isTrustedByClaude)).toEqual([false,true]); rmSync(join(home,"away",".git"));
    // One about a folder above the repository says nothing about them.
    noted([join(home,"work")]); expect(isTrustedByClaude(join(home,"away","tree"))).toBe(false);
});

it("asks about each repository by itself", () => {
    const git = (cwd: string) => execFileSync("git",["init","-q"],{cwd,stdio:"ignore"}), inner = join(shop,"inner"), tree = join(home,"away","tree");
    git(shop); noted([join(home,"work")]); expect([shop,join(shop,"src")].map(isTrustedByClaude)).toEqual([false,false]);
    const lost = join(home,"work","lost"); mkdirSync(lost); symlinkSync(join(home,"nowhere"),join(lost,".git")); expect(isTrustedByClaude(lost)).toBe(true);
    mkdirSync(inner); git(inner); noted([shop]); expect([shop,join(shop,"src"),inner].map(isTrustedByClaude)).toEqual([true,true,false]);
    // Its own files name another repository, which does not know it.
    mkdirSync(join(tree,"fake"),{recursive:true}); writeFileSync(join(tree,".git"),"gitdir: ./fake\n");
    for (const [name,text] of [["commondir",join(shop,".git")],["gitdir","../.git"],["HEAD","ref: refs/heads/main"]]) writeFileSync(join(tree,"fake",name),text + "\n");
    expect(isTrustedByClaude(tree)).toBe(false);
});

it("looks where Claude keeps its settings, and says what the user can do", () => {
    const own = join(home,"own"); mkdirSync(own); vi.stubEnv("CLAUDE_CONFIG_DIR",own);
    noted([shop]); expect(() => checkTrustedByClaude(shop)).toThrow(expect.objectContaining({code:"folder-untrusted"}));
    noted([shop],join(own,".claude.json")); expect(() => checkTrustedByClaude(shop)).not.toThrow();
    expect(() => checkTrustedByClaude(home)).toThrow(expect.objectContaining({code:"home-untrusted"}));
});
