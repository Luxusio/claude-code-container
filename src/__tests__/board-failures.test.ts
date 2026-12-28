import { expect, it } from "vitest";
import { RequestError } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import "../../web/app/messages.js";
// Registers its texts.
import "../../web/boards/source.js";

it("leads from a list of issues to the connection whose token is refused, with the name that the server gave", () => {
    const refused = (action: string) => explain(new RequestError("login","",undefined,{kind:"outside",action,original:"회사 Jira의 토큰이 거부되었습니다. 토큰을 확인하세요."}));
    for (const action of ["boardIssues","boardStart"]) expect(refused(action)).toMatchObject({text:"회사 Jira의 토큰이 거부되었습니다. 토큰을 확인하세요.",next:{panel:"integrations"}});
    // There the user is already.
    expect(refused("integrationConnectionTest")?.next).toBeUndefined();
});
