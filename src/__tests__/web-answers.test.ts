import { expectTypeOf, it } from "vitest";
import type { createAccounts } from "../account/application/accounts.js";
import type { createEnvironments } from "../environment/application/environments.js";
import type { Notice } from "../inbox/domain/notice.js";
import type { createProjects } from "../project/application/projects.js";
import type { Answers } from "../../web/app/answers";

/** Nothing runs here. `npm run typecheck:tests` fails when the server makes something else than web/app/answers.ts tells the page. */
it("tells the page what the server really answers",() => {
    expectTypeOf<ReturnType<ReturnType<typeof createAccounts>["list"]>>().toExtend<Answers["accountList"]>();
    expectTypeOf<ReturnType<ReturnType<typeof createEnvironments>["list"]>>().toExtend<Answers["environmentList"]>();
    expectTypeOf<ReturnType<ReturnType<typeof createProjects>["shown"]>>().toExtend<Answers["projectList"]["projects"]>();
    type Shared = Exclude<keyof Notice & keyof Answers["inboxList"]["notices"][number],"state">;
    expectTypeOf<Pick<Notice,Shared>>().toExtend<Pick<Answers["inboxList"]["notices"][number],Shared>>();
});
