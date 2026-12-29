import { expect, it } from "vitest";
import { assignmentId, checkMapping, decide, emptyMapping, expandPrompt, hostOf, issueBranch, issueKey, issueUrl, matches, nextDelay, repositoryAt, targetBranch, type Connection, type Mapping } from "../integration/domain/index.js";
import { fieldsOf } from "../../web/integrations/model.js";
import { work } from "./helpers/limits.js";

const mapping: Mapping = {...emptyMapping(),prompt:"/talos:develop {{issue.key}}",solutions:[
    {id:"tmf",name:"TMF",match:["TMF *","TMF-LTS"],project:"p1",repositories:[
        {repository:"web",mode:"fork",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]},
        {repository:"api",mode:"shared",bases:[{cycle:"정기",branch:"main"},{branch:"release"}]}]},
    {id:"qms",name:"QMS",match:["QMS*"],project:"p2",runtime:"codex",prompt:"",repositories:[{repository:"qms",mode:"shared",bases:[]}]}]};
const issue = (versions: string[], cycle: string[] = []) => ({key:"AB-1",url:"https://jira/browse/AB-1",fields:{fixVersions:versions,"Release Cycle":cycle}});

it("chooses solution, repositories and base branches, and explains each choice", () => {
    const regular = decide(mapping,issue(["TMF 5.1"],["정기"]));
    expect(regular).toMatchObject({state:"ready",prompt:"/talos:develop AB-1",plan:{solution:"tmf",project:"p1",runtime:"claude",profile:"default",environment:"local",
        repositories:[{repository:"web",mode:"fork",base:"develop"},{repository:"api",mode:"shared",base:"main"}]}});
    expect(regular.explanation).toEqual(["fixVersions \"TMF 5.1\" → TMF","Release Cycle \"정기\" → 기준 브랜치 develop","Release Cycle \"정기\" → 병합 대상 main, 연결된 폴더의 현재 브랜치에서 작업"]);
    expect(decide(mapping,issue(["tmf-lts"],["비정기 "]))).toMatchObject({plan:{repositories:[{base:"hotfix"},{base:"release"}]}});
    const plain = decide(mapping,issue(["QMS 1"]));
    expect(plain).toMatchObject({state:"ready",plan:{runtime:"codex",repositories:[{repository:"qms",mode:"shared"}]}});
    expect(plain).not.toHaveProperty("prompt");
});
it("waits when something is missing or ambiguous instead of guessing", () => {
    expect(decide(mapping,issue([]))).toMatchObject({state:"waiting",problem:"missing",about:"solution"});
    expect(decide(mapping,issue(["Other 1"]))).toMatchObject({state:"waiting",problem:"missing",about:"solution"});
    expect(decide(mapping,issue(["TMF 1","QMS 1"]))).toMatchObject({state:"waiting",problem:"ambiguous",about:"solution"});
    expect(decide(mapping,issue(["TMF 1","TMF 2"],["정기"]))).toMatchObject({state:"ready"});
    expect(decide(mapping,issue(["TMF 1"]))).toMatchObject({state:"waiting",problem:"missing",about:"cycle"});
    expect(decide(mapping,issue(["TMF 1"],["긴급"]))).toMatchObject({state:"waiting",problem:"missing",about:"base"});
    expect(decide(mapping,issue(["TMF 1"],["정기","비정기"]))).toMatchObject({state:"waiting",problem:"ambiguous",about:"cycle"});
    expect(decide({...mapping,solutionField:"constructor"},issue(["TMF 1"]))).toMatchObject({state:"waiting",problem:"missing"});
    expect(decide(emptyMapping(),issue(["TMF 1"]))).toMatchObject({state:"waiting",problem:"missing"});
});
it("puts only the checked key and address of an issue into the command", () => {
    expect(expandPrompt("/x {{issue.key}} {{ issue.url }}",{key:"A-1",url:"u"})).toBe("/x A-1 u");
    for (const prompt of ["{{issue.title}}","{{constructor}}","{{}}"," --dangerous"]) expect(() => checkMapping({...mapping,prompt}),prompt).toThrow();
    for (const key of ["AB-1; rm","-1","AB-1\nX","../x-1"]) expect(() => issueKey("jira-server",key)).toThrow();
    expect(issueKey("jira-cloud"," ab-12 ")).toBe("AB-12");
    for (const key of ["a/../b#1","a/b/c#1","a/..#1","-a b/c#1"]) expect(() => issueKey("github",key),key).toThrow();
    expect(issueBranch(issueKey("gitlab","group/sub/app#4"))).toBe("feature/group/sub/app-4");
    expect(matches("a*b*c","aXbYc") && !matches("ab*bc","abc") && matches("*","") && !matches("TMF","TMF 1")).toBe(true);
});
it("gives one ID to one assignment, links only to the configured address, and slows down after failures", () => {
    const c: Connection = {id:"1",kind:"github",name:"x",baseUrl:"https://github.com"};
    const i = {key:"Team/App#3",title:"t",url:"",status:"open",fields:{assignee:["z","me"]}};
    expect(assignmentId(c,i,"me")).toBe(assignmentId({...c,id:"2"},{...i,title:"other",fields:{assignee:["me"]}},"me"));
    expect(assignmentId(c,i,undefined)).not.toBe(assignmentId(c,i,"me"));
    expect(issueUrl(c,"team/app#3")).toBe("https://github.com/team/app/issues/3");
    const every = {everySeconds:60};
    expect(nextDelay(every,0,0,0)).toBe(54000);
    expect(nextDelay(every,2,0.5,0)).toBe(240000);
    expect(nextDelay(every,30,1,0)).toBe(1980000);
    expect(nextDelay(every,1,0,1000,9e6)).toBe(9e6 - 1000);
});
it("recognizes git remotes of a configured service only", () => {
    const lab: Connection = {id:"1",kind:"gitlab",name:"x",baseUrl:"https://git.example:8443/scm"};
    for (const remote of ["https://git.example:8443/scm/group/sub/app.git","https://user:pw@git.example:8443/scm/group/sub/app","git@git.example:group/sub/app.git","ssh://git@git.example:2222/group/sub/app.git"])
        expect(repositoryAt(lab,remote),remote).toBe("group/sub/app");
    for (const remote of ["https://git.example/scm/group/app","https://git.example:8443/other/group/app","git@other.example:group/app","/local/group/app","git@git.example:../app"]) expect(repositoryAt(lab,remote),remote).toBeUndefined();
    expect(repositoryAt({...lab,kind:"github",baseUrl:"https://github.com"},"git@github.com:team/app.git")).toBe("team/app");
});
it("knows a server by its other SSH name", () => {
    const hub: Connection = {id:"1",kind:"github",name:"GitHub",baseUrl:"https://github.com"};
    expect(repositoryAt(hub,"ssh://git@ssh.github.com:443/team/app.git")).toBe("team/app");
    expect(repositoryAt(hub,"git@github-work:team/app.git")).toBeUndefined();
    expect([hostOf("git@github-work:team/app.git"),hostOf("https://me@h.example:8/a/b"),hostOf("/local/app")]).toEqual(["github-work","h.example",undefined]);
});
it("names a branch that Git takes for every repository", () => {
    expect(["team/app#1","org/.github#12","a.lock/b..c.#3"].map(key => issueBranch(key))).toEqual(["feature/team/app-1","feature/org/_github-12","feature/a_lock/b_.c.-3"]);
});
it("takes long hostile text in linear time", () => {
    const lab: Connection = {id:"1",kind:"gitlab",name:"x",baseUrl:"https://h"};
    expect(work(() => {
        expect(repositoryAt(lab,"https://h/a" + "/".repeat(500000) + "b")).toBeUndefined();
        expect(repositoryAt(lab,"https://h/a/b///")).toBe("a/b");
        for (let i = 0; i < 200; i++) checkMapping({...mapping,prompt:"{{" + " ".repeat(1998)});
    })).toBeLessThan(1000);
});
it("names the branch of the service that a base stands for, and nothing for a commit or tag", () => {
    const sha = "4f982034258229eb8571f68471e7c8a020f0cb49";
    for (const [base,refs,target] of [["develop",["refs/heads/develop"],"develop"],["origin/develop",["refs/remotes/origin/develop"],"develop"],["origin/develop",["refs/heads/origin/develop"],"origin/develop"],
        ["release/1",["refs/remotes/origin/release/1"],"release/1"],["refs/heads/a/b",[],"a/b"],["refs/remotes/up/a/b",[],"a/b"],["later",[],"later"],["v1",["refs/tags/v1"],undefined],["refs/tags/v1",[],undefined],[sha,[],undefined]] as const)
        expect(targetBranch(base,[...refs]),base).toBe(target);
});
it("says before anything starts that a place cannot carry the plan", () => {
    expect(decide({...mapping,environment:"docker"},issue(["TMF 5.1"],["정기"]))).toMatchObject({state:"waiting",problem:"unsupported",about:"environment"});
    expect(decide({...mapping,profile:"work"},issue(["TMF 5.1"],["정기"]))).toMatchObject({state:"waiting",problem:"unsupported"});
    expect(decide({...mapping,environment:"docker",profile:"work"},issue(["QMS 1"]))).toMatchObject({state:"ready"});
});
it("names the field and the value that no solution or more than one fits", () => {
    const solution = (name: string) => ({id:name,name,match:["TMF*"],project:"p",repositories:[]}), mapping = {...emptyMapping(),solutions:[solution("하나"),solution("둘")]};
    const why = (...fixVersions: string[]) => decide(mapping,{key:"A-1",url:"",fields:{fixVersions}}).explanation.at(-1);
    expect(why("QMS 2","X")).toBe("이 값에 연결된 솔루션이 없습니다: fixVersions \"QMS 2\", \"X\".");
    expect(why("TMF 1")).toBe("솔루션이 여러 개라 하나로 정할 수 없습니다: fixVersions \"TMF 1\" → 하나, 둘.");
    expect(why("y".repeat(5000))!.length).toBeLessThan(200);
});
it("fieldsOf returns strictly solutionField and cycleField without leaking the full Mapping object", () => {
    const withOverride = {...mapping,fields:[{connection:"c1",solutionField:"custom",cycleField:"sprint"}]};
    const fallback = fieldsOf(withOverride as never,"unknown-conn");
    expect(Object.keys(fallback).sort()).toEqual(["cycleField","solutionField"]);
    expect(fallback).toEqual({solutionField:mapping.solutionField,cycleField:mapping.cycleField});
    const own = fieldsOf(withOverride as never,"c1");
    expect(Object.keys(own).sort()).toEqual(["cycleField","solutionField"]);
    expect(own).toEqual({solutionField:"custom",cycleField:"sprint"});
});
