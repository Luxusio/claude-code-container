import { expect, it } from "vitest";
import { replacementDeclined, replacementQuestion } from "../container/domain/container-replacement.js";

const old = { containerId: "a".repeat(64), running: false, reason: "unexpected mount /home/ccc/.gemini/tmp" };

it("says in words that a container has a folder from an earlier CCC, and which sign-ins do not stay", () => {
    for (const text of [replacementQuestion(old), replacementDeclined(old, false, "docker")]) {
        expect(text).toContain("no longer shares, /home/ccc/.gemini/tmp");
        expect(text).not.toContain("unexpected mount");
    }
    expect(replacementQuestion({ ...old, sharedTools: true })).toMatch(/Kept: .*Claude and Codex[^]*OpenCode: you sign in once/);
    // One that has folders of its own loses no sign-in.
    expect(replacementQuestion(old)).toMatch(/Kept: .*AI logins/);
    expect(replacementQuestion(old)).not.toContain("OpenCode");
    expect(replacementQuestion({ ...old, reason: "container contract changed" })).toContain("container contract changed");
});
