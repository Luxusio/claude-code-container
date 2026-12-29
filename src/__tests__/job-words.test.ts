import { expect, it } from "vitest";
import { jobWords, resultForUser } from "../agent/domain/job-words.js";

it("tells the user in their language what CCC says about a job without an answer, and leaves an answer alone", () => {
    for (const words of Object.values(jobWords)) expect(resultForUser(words)).toMatch(/[가-힣].*확인하세요\.$/);
    expect(resultForUser("Done. 3 tests pass.")).toBe("Done. 3 tests pass.");
});
