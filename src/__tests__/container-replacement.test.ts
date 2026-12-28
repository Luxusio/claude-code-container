import { expect, it } from "vitest";
import { replacementDeclined, replacementQuestion } from "../container/domain/container-replacement.js";

const command = "/work/app: ccc";
const old = { containerId: "a".repeat(64), running: false, reason: "unexpected mount /home/ccc/.gemini/tmp" };

it("says in words that a container has a folder from an earlier CCC, and which sign-ins do not stay", () => {
    for (const text of [replacementQuestion(old), replacementDeclined(old, false, "docker", command)]) {
        expect(text).toContain("no longer shares, /home/ccc/.gemini/tmp");
        expect(text).not.toContain("unexpected mount");
    }
    expect(replacementQuestion(old)).toMatch(/Kept: .*Claude and Codex/);
    expect(replacementQuestion(old)).toMatch(/OpenCode .*sign in once more/);
    expect(replacementQuestion(old)).toMatch(/OpenCode .*only be read \(opencode export <id>\), not continued/);
    expect(replacementQuestion({ ...old, reason: "mount access changed for /home/ccc/.ssh" })).toContain("an older CCC made it");
    expect(replacementQuestion({ ...old, reason: "image or user identity changed" })).toContain("older system image");
    expect(replacementQuestion(old)).toMatch(/Lost: .*\/etc, \/usr\/local, \/opt/);
    expect(replacementQuestion({ ...old, reason: "container contract changed" })).toContain("container contract changed");
});
