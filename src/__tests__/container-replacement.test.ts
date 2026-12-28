import { expect, it } from "vitest";
import { replacementDeclined, replacementQuestion } from "../container/domain/container-replacement.js";

const command = "/work/app: ccc";
const old = { containerId: "a".repeat(64), running: false, reason: "it has another folder of this computer at /home/ccc/.gemini/tmp" };

it("names the reason, and which sign-ins do not stay", () => {
    for (const text of [replacementQuestion(old), replacementDeclined(old, false, "docker", command)]) expect(text).toContain(old.reason);
    expect(replacementQuestion(old)).toMatch(/Lost: .*\/etc, \/usr\/local, \/opt/);
    expect(replacementQuestion(old)).toMatch(/Kept: .*Claude and Codex/);
    expect(replacementQuestion(old)).toMatch(/OpenCode .*sign in once more/);
    expect(replacementQuestion(old)).toMatch(/OpenCode .*only be read \(opencode export <id>\), not continued/);
});
