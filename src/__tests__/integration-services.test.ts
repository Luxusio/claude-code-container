import { afterEach, expect, it, vi } from "vitest";
import { github, gitlab, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { ensureMergeRequest, findCreated } from "../integration/application/index.js";
import { serviceAddress } from "../integration/adapters/http.js";
import { addedService } from "../integration/adapters/contributed.js";
import { service } from "../integration/adapters/service.js";
import { createdQuery, IntegrationError, issueKey, needsRepair, sameRepository, type BuiltinKind } from "../integration/domain/index.js";

const open: {close(): void}[] = [];
afterEach(() => { for (const s of open.splice(0)) s.close(); });
const token = "tok-SECRET-1";
const connect = (kind: BuiltinKind, baseUrl: string, value = token, timeoutMs = 20000) =>
    service({id:"1",kind,name:"테스트",baseUrl,...(kind === "jira-cloud" ? {email:"me@example.com"} : {})},() => value,{timeoutMs,shortWaitMs:1500});
const fields = ["fixVersions","Release Cycle"];

it.each([false,true])("reads all pages of Jira and finds custom fields by name (cloud: %s)", async cloud => {
    const evil = "<img src=x onerror=alert(1)>\u202e\u0000`rm`";
    const s = await jira(token,[1,2,3,4,5].map(n => ({key:"AB-" + n,title:n === 1 ? evil : "t" + n,versions:["TMF 1"],cycle:"정기"})),cloud);
    open.push(s);
    const c = connect(cloud ? "jira-cloud" : "jira-server",s.url);
    expect((await c.me()).name).toBe("Me");
    const page = await c.search("assignee = currentUser()",fields,200);
    expect(page).toMatchObject({complete:true});
    expect(page.issues.map(i => i.key)).toEqual(["AB-1","AB-2","AB-3","AB-4","AB-5"]);
    expect(page.issues[0]).toMatchObject({title:"<img src=x onerror=alert(1)> `rm`",url:s.url + "/browse/AB-1",fields:{fixVersions:["TMF 1"],"Release Cycle":["정기"],assignee:[cloud ? "me-1" : "me"]}});
    expect(await c.search("x",fields,3)).toMatchObject({complete:false});
    expect((await c.get("AB-2",fields)).fields["Release Cycle"]).toEqual(["정기"]);
    await expect(c.search("broken = 1",fields,10)).rejects.toMatchObject({code:"refused",message:"테스트에서 요청을 거부했습니다. 조건이나 입력한 내용을 확인하세요: Field 'broken' does not exist."});
    await expect(c.get("AB-99",fields)).rejects.toMatchObject({code:"not-found"});
});
it("never takes the fields that Jira shows to a stranger for all of them", async () => {
    const s = await jira(token,[{key:"AB-1",cycle:"정기"}]);
    open.push(s);
    const c = connect("jira-server",s.url);
    s.faults.push({match:"/field",status:200,body:"[]"},{match:"/myself",status:401});
    await expect(c.get("AB-1",fields)).rejects.toMatchObject({code:"login"});
    expect((await c.get("AB-1",fields)).fields["Release Cycle"]).toEqual(["정기"]);
});
it("reads issues and repositories of GitHub and GitLab and ignores their addresses", async () => {
    const hub = await github(token), lab = await gitlab(token);
    open.push(hub,lab);
    hub.issues.push(...Array.from({length:130},(_,n) => ({number:n + 1,title:"t",repository:"team/app",labels:[{name:"x"}],assignees:[{login:"me"}],html_url:"javascript:1"})));
    const gh = connect("github",hub.url), gl = connect("gitlab",lab.url);
    const found = await gh.search("assignee:@me",[],200);
    expect(found.issues).toHaveLength(130);
    expect(hub.requests[0].query.get("q")).toBe("assignee:@me is:issue");
    expect(found.issues[0]).toMatchObject({key:"team/app#1",url:hub.url + "/team/app/issues/1",fields:{labels:["x"],repository:["team/app"]}});
    expect(await gh.repositories!("")).toEqual([{id:"1",name:"team/app",cloneUrl:hub.url + "/team/app.git",defaultBranch:"main",url:hub.url + "/team/app"}]);
    lab.issues.push(...[1,2,3].map(iid => ({iid,title:"t",state:"opened",references:{full:"group/sub/app#" + iid},labels:["a"],milestone:{title:"TMF 1"},assignees:[{username:"me"}]})));
    expect((await gl.search("labels=a",[],200)).issues.map(i => i.key)).toEqual([1,2,3].map(n => "group/sub/app#" + n));
    expect(await gl.get("group/sub/app#2",[])).toMatchObject({fields:{milestone:["TMF 1"]}});
    expect(lab.requests.at(-1)!.path).toBe("/api/v4/projects/group%2Fsub%2Fapp/issues/2");
    await expect(gl.search("private_token=x",[],10)).rejects.toMatchObject({code:"invalid"});
    expect(await gl.repositories!("app")).toMatchObject([{name:"group/sub/app"}]);
});
it("handles refusal, limits, slowness and redirects without showing the token", async () => {
    const s = await jira(token,[{key:"AB-1"}]);
    open.push(s);
    const wrong = await connect("jira-server",s.url,"other").me().catch(e => e);
    expect(wrong).toMatchObject({code:"login"});
    expect(wrong.message).not.toMatch(/secret|other|http/i);
    const c = connect("jira-server",s.url);
    s.faults.push({match:"/myself",status:429,headers:{"Retry-After":"1"}});
    const from = Date.now();
    expect(await c.me()).toMatchObject({id:"me"});
    expect(Date.now() - from).toBeGreaterThanOrEqual(950);
    s.faults.push({match:"/myself",status:429,headers:{"Retry-After":"120"}});
    const limited = await c.me().catch(e => e);
    expect(limited).toMatchObject({code:"limited"});
    expect(limited.retryAt - Date.now()).toBeGreaterThan(110000);
    const count = s.requests.length;
    await expect(c.me()).rejects.toMatchObject({code:"limited"});
    expect(s.requests).toHaveLength(count);
    const d = connect("jira-server",s.url);
    s.faults.push({match:"/myself",until:new Promise(() => {})});
    await expect(connect("jira-server",s.url,token,400).me()).rejects.toMatchObject({code:"unreachable"});
    s.faults.push({match:"/myself",status:302,headers:{Location:"http://127.0.0.1:1/steal"}});
    await expect(d.me()).rejects.toMatchObject({code:"redirected"});
    s.faults.push({match:"/myself",status:200,body:"<html>"});
    await expect(d.me()).rejects.toMatchObject({code:"failed"});
});
it("tells a refusal of one issue from a failure of the whole connection", async () => {
    const s = await jira(token,[{key:"AB-1"}]);
    open.push(s);
    for (const [status,code] of [[401,"login"],[403,"refused"],[410,"not-found"],[301,"redirected"],[500,"failed"],[501,"failed"],[408,"failed"],[503,"unreachable"]] as const) {
        s.faults.push({match:"/issue/AB-1",status});
        await expect(connect("jira-server",s.url).get("AB-1",["fixVersions"]),String(status)).rejects.toMatchObject({code});
    }
});
it("answers with the present key of an issue that was moved, on GitHub and GitLab", async () => {
    const hub = await github(token), lab = await gitlab(token);
    open.push(hub,lab);
    const gh = connect("github",hub.url), gl = connect("gitlab",lab.url), {port} = new URL(hub.url);
    hub.issues.push({number:9,title:"t",repository:"other/app"});
    hub.moved = {"team/app#1":{id:77,repository:"other/app",number:9}};
    expect(await gh.get("team/app#1",[])).toMatchObject({key:"other/app#9",url:hub.url + "/other/app/issues/9",fields:{repository:["other/app"]}});
    // Never to another address, and to nothing else at this one.
    for (const Location of ["http://127.0.0.1:1/api/v3/repositories/77/issues/9","http://x@127.0.0.1:" + port + "/api/v3/repositories/77/issues/9",hub.url + "/api/v3/user"]) {
        const before = hub.requests.length;
        hub.faults.push({match:"/issues/1",status:301,headers:{Location}});
        await expect(gh.get("team/app#1",[]),Location).rejects.toMatchObject({code:"redirected"});
        expect(hub.requests).toHaveLength(before + 1);
    }
    const raw = (id: number, full: string, more = {}) => ({id,iid:Number(full.split("#")[1]),title:"같은 제목",state:"opened",references:{full},...more});
    lab.issues.push(raw(100,"group/app#1",{state:"closed",moved_to_id:101}),raw(101,"group/other#5"),raw(102,"group/third#6"));
    expect(await gl.get("group/app#1",[])).toMatchObject({key:"group/other#5"});
    // Its successor is out of sight.
    lab.issues.splice(1,1);
    expect(await gl.get("group/app#1",[])).toMatchObject({key:"group/app#1"});
    lab.faults.push({match:"/issues/6",status:301,headers:{Location:"/api/v4/projects/7/issues/6"}});
    expect(await gl.get("old/name#6",[])).toMatchObject({key:"group/third#6"});
});
it.each(["github","gitlab"] as const)("goes on with merge requests and issues of a repository that has a new name: %s", async kind => {
    const s = kind === "github" ? await github(token) : await gitlab(token), at = "team/app", now = "group/shop";
    open.push(s);
    const c = connect(kind,s.url), forge = c.mergeRequests!(), request = {repository:at,source:"fix",target:"main",title:"t",body:""};
    const first = await ensureMergeRequest(forge,request,async () => undefined);
    s.issues.push({number:4,iid:4,title:"t",repository:now} as never);
    s.renamed[at] = now;
    Object.assign(s.merges[0],{state:kind === "github" ? "closed" : "merged",merged:true});
    // Whoever knows only the earlier name sees that it is merged.
    expect(await forge.list(at,"fix","main")).toMatchObject([{id:first.id,state:"merged",url:expect.stringContaining("/" + now + "/")}]);
    expect(await forge.create({...request,source:"next"})).toMatchObject({id:"2",state:"open"});
    await forge.review!(at,"2",["me"]);
    expect(s.merges).toMatchObject([{source:"fix"},{source:"next",reviewers:[kind === "github" ? "me" : 7]}]);
    const changes = c.changes!();
    await changes.comment(at + "#4","다 됐습니다");
    expect(await changes.commented(at + "#4","다 됐습니다",0)).toBe(true);
    // Nothing leads on from a refusal at the present name.
    const before = s.requests.length;
    s.faults.push({match:"POST",status:403});
    await expect(forge.create({...request,repository:now,source:"third"})).rejects.toMatchObject({code:"refused"});
    expect([s.requests.length - before,s.merges.length]).toEqual([2,2]);
});
it("calls only a refused change a thing that exists already", async () => {
    const hub = await github(token);
    open.push(hub);
    hub.faults.push({match:"/search/issues",status:422,body:{message:"Validation Failed",errors:[{message:"The listed repositories cannot be searched"}]}});
    const error = await connect("github",hub.url).search("repo:team/ap",[],10).catch((e: unknown) => e);
    expect(error).toMatchObject({code:"refused",message:expect.stringContaining("cannot be searched")});
    expect(needsRepair(error)).toBe(true);
});
it("accepts keys of a plugin only if they are harmless, and compares its addresses with a remote", () => {
    const kind = "a.b/c" as const;
    for (const key of ["12","AB-1","team/app#7","a.b_c"]) expect(issueKey(kind,key)).toBe(key);
    for (const key of ["-x","a b","a/../b","a//b","a/","/a","a.lock","a.","$(x)","a\nb","가-1","a".repeat(201)]) expect(() => issueKey(kind,key),key).toThrow();
    expect(sameRepository("https://h.example/team/app.git","git@h.example:team/app.git")).toBe(true);
    expect(sameRepository("https://h.example/team/app","https://h.example/team/app.git")).toBe(true);
    for (const remote of ["https://h.example/other/app.git","https://h.example.evil/team/app.git","https://h.example:8443/team/app.git","git@other:team/app.git"]) expect(sameRepository("https://h.example/team/app.git",remote),remote).toBe(false);
});
it("does not take a merge request to another target for its own", async () => {
    const other = {id:"5",url:"",state:"open" as const,source:"feature/AB-1",target:"hotfix"}, request = {repository:"r",source:"feature/AB-1",target:"develop",title:"t",body:""};
    const create = vi.fn(async () => { throw new IntegrationError("unconfirmed","?"); }), forge = {list:async () => [other],create};
    // Nobody can tell whether ours exists behind it.
    expect(await findCreated(forge,request,true)).toBeUndefined();
    await expect(ensureMergeRequest(forge,request,async () => undefined)).rejects.toMatchObject({code:"unconfirmed"});
    expect(create).toHaveBeenCalledTimes(1);
});
it("accepts only https or loopback addresses", () => {
    expect(serviceAddress(" https://jira.example/jira/ ")).toBe("https://jira.example/jira");
    expect(serviceAddress("http://127.0.0.1:80")).toBe("http://127.0.0.1");
    for (const bad of ["http://jira.example","https://u:p@jira.example","https://jira.example/?a=1","file:///etc","http://127.0.0.1.example","x"]) expect(() => serviceAddress(bad),bad).toThrow();
});
it.each(["github","gitlab"] as const)("creates one merge request on %s, also after a lost or slow answer", async kind => {
    const s = await (kind === "github" ? github : gitlab)(token);
    open.push(s);
    const wait = vi.fn(async () => undefined);
    const forge = connect(kind,s.url).mergeRequests!();
    const request = {repository:"team/app",source:"feature/AB-1",target:"main",title:"$(x)",body:""};
    const creations = () => s.requests.filter(r => r.method === "POST").length;
    expect(await findCreated(forge,request,true)).toBe("not-done");
    expect(await findCreated(forge,request,false)).toBeUndefined();
    s.faults.push({match:"POST",lose:true});
    const made = await ensureMergeRequest(forge,request,wait);
    expect(made).toMatchObject({id:"1",state:"open",source:"feature/AB-1",target:"main"});
    expect(made.url.startsWith(s.url + "/team/app/")).toBe(true);
    expect(await ensureMergeRequest(forge,request,wait)).toEqual(made);
    expect(creations()).toBe(1);
    expect(await findCreated(forge,request,false)).toEqual({result:made});
    // Refused as a duplicate because someone else was faster.
    const racing = {...forge,list:vi.fn(forge.list).mockResolvedValueOnce([])};
    expect(await ensureMergeRequest(racing,request,wait)).toEqual(made);
    // The service received nothing: the outcome stays open and nothing is sent again.
    s.faults.push({match:"POST",status:502});
    await expect(ensureMergeRequest(forge,{...request,source:"feature/AB-2"},wait)).rejects.toMatchObject({code:"unconfirmed"});
    expect(s.merges).toHaveLength(1);
    expect(creations()).toBe(3);
    if (kind === "github") await expect(ensureMergeRequest(forge,{...request,source:"not-pushed"},wait)).rejects.toMatchObject({code:"exists",message:expect.stringContaining("head is invalid")});
    await expect(ensureMergeRequest(forge,{...request,source:"main"},wait)).rejects.toMatchObject({code:"invalid"});
});
it("stops reading when a service announces pages without end", async () => {
    const lab = await gitlab(token), counted = (s: {requests: unknown[]}) => s.requests.length;
    open.push(lab);
    lab.endless = true;
    expect(await connect("gitlab",lab.url).search("",[],200)).toEqual({issues:[],complete:false});
    expect(counted(lab)).toBe(1);
    lab.fresh = true;
    expect((await connect("gitlab",lab.url).search("",[],200)).complete).toBe(false);
    expect(counted(lab)).toBeLessThanOrEqual(21);
    for (const cloud of [false,true]) {
        const s = await jira(token,[{key:"AB-1"}],cloud);
        open.push(s);
        s.endless = true;
        expect(await connect(cloud ? "jira-cloud" : "jira-server",s.url).search("x",[],200)).toMatchObject({issues:[{key:"AB-1"}],complete:false});
        expect(counted(s)).toBe(2);
    }
    const slow = await gitlab(token);
    open.push(slow);
    slow.fresh = slow.endless = true;
    // Each page is answered quickly enough, but they never end.
    slow.faults.push(...Array.from({length:200},() => ({match:"/issues",delay:60})));
    await expect(service({id:"1",kind:"gitlab",name:"느림",baseUrl:slow.url},() => token,{searchMs:200}).search("",[],200)).rejects.toMatchObject({code:"unreachable",message:expect.stringContaining("늦어")});
    expect(slow.faults.length).toBeGreaterThan(0);
});
it("reads issues of managed Enterprise users and leaves out only an entry it cannot read", async () => {
    const hub = await github(token);
    open.push(hub);
    hub.issues.push({number:1,title:"a",repository:"team/app"},{number:2,title:"b",repository:"mona_acme/notes"},{number:3,title:"c",repository:"-odd/x y"});
    expect((await connect("github",hub.url).search("x",[],200)).issues.map(i => i.key)).toEqual(["team/app#1","mona_acme/notes#2"]);
});
it("tells where a moved GitLab issue went when only its ID is known, and lists no closed remains", async () => {
    const lab = await gitlab(token), gl = connect("gitlab",lab.url), raw = (id: number, full: string, more = {}) => ({id,iid:Number(full.split("#")[1]),title:"제목 " + id,state:"opened",references:{full},...more});
    open.push(lab);
    // The title was changed after the move, so the search finds nothing.
    lab.issues.push(raw(100,"group/app#1",{state:"closed",moved_to_id:101}),raw(101,"group/other#5"));
    expect(await gl.get("group/app#1",[])).toMatchObject({key:"group/app#1",movedTo:"101"});
    expect(await gl.get("group/other#5",[])).toMatchObject({key:"group/other#5",uid:"101"});
    expect((await gl.search("state=all",[],10)).issues.map(i => i.key)).toEqual(["group/other#5"]);
    // A refused search does not hide that it was moved.
    for (const status of [400,403,404]) {
        lab.faults.push({match:"GET /api/v4/issues",status});
        expect(await gl.get("group/app#1",[]),String(status)).toMatchObject({key:"group/app#1",movedTo:"101"});
    }
    // A search that fails tells nothing.
    lab.faults.push({match:"GET /api/v4/issues",status:500});
    await expect(gl.get("group/app#1",[])).rejects.toMatchObject({code:"failed"});
});
it("looks for a merge request when a plugin fails without a clear answer, and never sends it twice", async () => {
    const request = {repository:"a/b",source:"s",target:"t",title:"",body:""}, tried = async (error: object, made: boolean) => {
        const merges: object[] = [];
        let sent = 0;
        const provider = {id:"x/y",title:"",settings:[],plugin:{id:"x",version:"1",revision:"r"},
        search:async () => [],findMergeRequest:async () => merges[0] as never,
            async createMergeRequest() { sent++; if (made) merges.push({id:"1",url:"",state:"open",source:"s",target:"t"}); throw error; }};
        const added = addedService({id:"1",kind:"x/y",name:"X",baseUrl:""},{kind:() => ({kind:"x/y",plugin:"x",title:"",settings:[],provider}),shared:() => ({}),secrets:() => ({})});
        const result = await ensureMergeRequest(added.mergeRequests!(),request,async () => undefined).catch((e: {code?: string}) => e.code);
        return [typeof result === "string" ? result : result?.id,sent];
    };
    const plain = new TypeError("fetch failed"), coded = (code: string) => Object.assign(new Error(code),{code});
    expect(await tried(plain,true)).toEqual(["1",1]);
    for (const error of [plain,coded("timeout"),coded("crashed"),coded("unconfirmed")]) expect(await tried(error,false),String(error)).toEqual(["unconfirmed",1]);
    expect(await tried(coded("refused"),false)).toEqual(["refused",1]);
});

it("gives the secret of a plugin only to a connection with the address of the plugin", async () => {
    const settings = [{key:"address",title:"주소",type:"text" as const},{key:"token",title:"토큰",type:"secret" as const}], seen: unknown[] = [];
    const tracker = {id:"x/work",title:"Work",settings,plugin:{id:"x",version:"1",revision:"r"},
        search:async (given: object) => { seen.push(given); return []; },get:async () => undefined as never};
    const kind = {kind:"x/work" as const,plugin:"x",title:"Work",settings,tracker}, shared = {address:"https://mine.example",token:"SECRET"};
    const ask = (own: Record<string,string>, secrets: Record<string,string> = {}) =>
        addedService({id:"c",kind:"x/work",name:"Work",baseUrl:"",settings:own},{kind:() => kind,shared:() => shared,secrets:() => secrets}).search("",[],1);
    await ask({});
    await ask({address:"https://mine.example/"});
    await ask({address:"https://other.example"});
    await ask({address:"https://other.example"},{token:"own"});
    expect(seen).toEqual([shared,{address:"https://mine.example/",token:"SECRET"},
        {address:"https://other.example"},{address:"https://other.example",token:"own"}]);
});
it("keeps the secret of a plugin for names and for its default address, and says when it is withheld", async () => {
    const settings = [{key:"address",title:"주소",type:"text" as const,default:"https://mine.example"},{key:"user",title:"사용자",type:"text" as const},
        {key:"token",title:"토큰",type:"secret" as const}];
    const tracker = {id:"x/work",title:"Work",settings,plugin:{id:"x",version:"1",revision:"r"},get:async () => undefined as never,
        search:async (given: {token?: string}) => { if (given.token !== "SECRET") throw Object.assign(new Error("refused"),{code:"login"}); return []; }};
    const ask = (own: Record<string,string>) => addedService({id:"c",kind:"x/work",name:"Work",baseUrl:"",settings:own},
        {kind:() => ({kind:"x/work",plugin:"x",title:"Work",settings,tracker}),shared:() => ({token:"SECRET"}),secrets:() => ({})}).search("",[],1);
    const same: Record<string,string>[] = [{},{user:"kim"},{user:"kim@example.com"},{address:"https://mine.example/"}];
    for (const own of same) await expect(ask(own),JSON.stringify(own)).resolves.toMatchObject({issues:[]});
    await expect(ask({address:"https://other.example"})).rejects.toMatchObject({code:"login",message:expect.stringMatching(/refused.*이 연결에 저장하세요: 토큰/)});
});
it("withholds the secret of a plugin from another host name, site or number, whatever the setting is called", async () => {
    const own = [{key:"hostname",title:"호스트",type:"text" as const},{key:"site",title:"사이트",type:"text" as const},
        {key:"marked",title:"표시",type:"text" as const,address:true},{key:"tenant",title:"테넌트",type:"number" as const,address:true},
        {key:"size",title:"개수",type:"number" as const},{key:"user",title:"사용자",type:"text" as const,address:false}];
    const settings = [...own,{key:"token",title:"토큰",type:"secret" as const}], seen: {token?: string}[] = [];
    const tracker = {id:"x/work",title:"Work",settings,plugin:{id:"x",version:"1",revision:"r"},get:async () => undefined as never,
        search:async (given: object) => { seen.push(given); return []; }};
    const shared = {hostname:"intranet",site:"mine.example.com",marked:"mine",tenant:1,size:5,token:"SECRET"};
    const gets = async (values: Record<string,string | number>) => {
        await addedService({id:"c",kind:"x/work",name:"Work",baseUrl:"",settings:values},
            {kind:() => ({kind:"x/work",plugin:"x",title:"Work",settings,tracker}),shared:() => shared,secrets:() => ({})}).search("",[],1);
        return seen.at(-1)!.token !== undefined;
    };
    const sites = ["evil.example.com","evil","10.0.0.5","[::1]:80","build:8080/x"].map(site => ({site}));
    const elsewhere: Record<string,string | number>[] = [...sites,{hostname:"other"},{marked:"other"},{tenant:2}];
    for (const values of elsewhere)
        expect(await gets(values),JSON.stringify(values)).toBe(false);
    const same: Record<string,string | number>[] = [{hostname:"intranet"},{site:"mine.example.com/"},{tenant:1},{size:6},{user:"kim.lee"}];
    for (const values of same)
        expect(await gets(values),JSON.stringify(values)).toBe(true);
});

it("reads what waits for the review of the user, with the number of files where the service tells it", async () => {
    const hub = await github(token), lab = await gitlab(token);
    open.push(hub,lab);
    const waiting = (repository: string) => [{number:7,title:"배송지 저장",repository,author:"kim",files:9},{number:8,title:"문구 수정",repository,author:"lee"}];
    hub.reviews.push(...waiting("team/app"),{number:9,title:"x",repository:"../evil",author:"x"});
    lab.reviews.push(...waiting("group/sub/app"));
    const path = (at: string, repository: string, way: string) => [{repository,number:7,title:"배송지 저장",author:"kim",files:9,url:at + "/" + repository + way + "7"},{repository,number:8,title:"문구 수정",author:"lee",url:at + "/" + repository + way + "8"}];
    expect(await connect("github",hub.url).reviews!(20)).toEqual(path(hub.url,"team/app","/pull/"));
    expect(hub.requests[0].query.get("q")).toContain("review-requested:@me");
    expect(await connect("gitlab",lab.url).reviews!(20)).toEqual(path(lab.url,"group/sub/app","/-/merge_requests/"));
});

it.each([false,true])("changes the status, person and comments of a Jira issue (cloud: %s)", async cloud => {
    const s = await jira(token,[{key:"AB-1",created:"2026-12-01T09:00:00.000+0900"}],cloud);
    open.push(s);
    s.people.push({...(cloud ? {accountId:"kim-1"} : {name:"kim"}),displayName:"김하나",emailAddress:"kim@example.com"},{...(cloud ? {accountId:"kim-2"} : {name:"kim2"}),displayName:"김하나둘"});
    const c = connect(cloud ? "jira-cloud" : "jira-server",s.url), at = c.changes!(), [one] = s.issues, writes = () => s.requests.filter(r => /transitions$/.test(r.path) && r.method === "POST").length;
    expect(await c.get("AB-1",fields)).toMatchObject({created:Date.parse("2026-12-01T00:00:00Z"),fields:{reporter:[cloud ? "boss-1" : "boss"]}});
    expect(await at.text("AB-1")).toBe("");
    one.text = "첫 줄\n둘째 줄";
    expect(await at.text("AB-1")).toBe(one.text);
    // The project has its own words for it.
    expect(await at.status("AB-1","progress")).toBe("개발 중");
    expect([await at.status("AB-1","progress"),await at.status("AB-1","개발 중"),writes()]).toEqual(["개발 중","개발 중",1]);
    one.stuck = ["끝남"];
    await expect(at.status("AB-1","done")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("Open")});
    expect([await at.assign("AB-1"),one.assignee]).toEqual(cloud ? ["me-1","me-1"] : ["me","me"]);
    expect(await at.assign("AB-1","김하나")).toBe(cloud ? "kim-1" : "kim");
    await expect(at.assign("AB-1","김")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("김하나, 김하나둘")});
    // One hit that only holds the words is somebody else.
    await expect(at.assign("AB-1","하나둘")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("비슷한 사람: 김하나둘")});
    await expect(at.assign("AB-1","kim@example.co")).rejects.toMatchObject({code:"refused"});
    expect(one.assignee).toBe(cloud ? "kim-1" : "kim");
    s.people.push({...(cloud ? {accountId:"twin"} : {name:"twin"}),displayName:"김하나"});
    await expect(at.assign("AB-1","김하나")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("여럿")});
    // Jira finds a person by an address that it does not show.
    s.faults.push({match:"/user/search",status:200,body:[cloud ? {accountId:"lee-1",displayName:"이둘"} : {name:"lee",displayName:"이둘"}]});
    expect(await at.assign("AB-1","lee@example.com")).toBe(cloud ? "lee-1" : "lee");
    const text = "끝냈습니다.\n자세한 내용: https://example.com/a?b=1", from = Date.now() - 1000;
    expect(await at.commented("AB-1",text,from)).toBe(false);
    s.faults.push({match:"POST /rest/api/" + (cloud ? 3 : 2) + "/issue/AB-1/comment",lose:true});
    await expect(at.comment("AB-1",text)).rejects.toMatchObject({code:"unconfirmed"});
    expect([await at.commented("AB-1",text,from),await at.commented("AB-1",text,Date.now() + 5000),one.comments!.length]).toEqual([true,false,1]);
    if (cloud) expect(one.comments![0].body.content[1].content[1]).toMatchObject({text:"https://example.com/a?b=1",marks:[{type:"link"}]});
});
it("changes issues of GitHub and GitLab, where any other status is a label", async () => {
    const hub = await github(token), lab = await gitlab(token);
    open.push(hub,lab);
    hub.issues.push({number:1,title:"t",repository:"team/app",user:{login:"boss"},body:"내용"});
    lab.issues.push({iid:2,title:"t",state:"opened",description:"내용",references:{full:"a/b#2"}});
    lab.people.push({id:9,username:"kim"});
    const since = Date.now() - 1000;
    for (const [s,key,closed,opened] of [[connect("github",hub.url),"team/app#1","closed","open"],[connect("gitlab",lab.url),"a/b#2","closed","opened"]] as const) {
        const at = s.changes!();
        expect([await at.status(key,"done"),(await s.get(key,[])).status,await at.status(key,"progress"),(await s.get(key,[])).status]).toEqual([closed,closed,opened,opened]);
        expect(await at.text(key)).toBe("내용");
        await at.status(key,"검토 중");
        expect((await s.get(key,[])).fields.labels).toContain("검토 중");
        expect([await at.assign(key),await at.assign(key,"kim")]).toEqual(["me","kim"]);
        expect((await s.get(key,[])).fields.assignee).toContain("kim");
        await expect(at.assign(key,"stranger")).rejects.toMatchObject({code:"refused"});
        await at.comment(key,"안녕\n둘째 줄");
        expect([await at.commented(key,"안녕\n둘째 줄",since),await at.commented(key,"다른 글",since)]).toEqual([true,false]);
    }
});
it("keeps the others whom an issue of GitLab is assigned to", async () => {
    const lab = await gitlab(token);
    open.push(lab);
    lab.people.push({id:8,username:"lee"},{id:9,username:"kim"});
    lab.issues.push({iid:2,title:"t",state:"opened",references:{full:"a/b#2"},assignees:[{id:8,username:"lee"}]});
    const {assign} = connect("gitlab",lab.url).changes!(), sent = () => lab.requests.filter(r => r.method === "PUT").map(r => r.body);
    expect(await assign("a/b#2","kim")).toBe("kim");
    expect(await assign("a/b#2","kim")).toBe("kim");
    // Where only one is possible, the first one counts.
    expect(sent()).toEqual([{assignee_ids:[9,8]}]);
    lab.faults.push({match:"PUT",status:200,body:{assignees:[]}});
    await expect(assign("a/b#2")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("담당자가 될 수 없는")});
});
it("adds the people who should review, and keeps those who were asked already", async () => {
    const lab = await gitlab(token);
    open.push(lab);
    lab.people.push({id:8,username:"kim"});
    lab.merges.push({iid:1,state:"opened",source:"a",target:"main",reviewers:[5]});
    const review = connect("gitlab",lab.url).mergeRequests!().review!;
    await review("group/sub/app","1",["kim"]);
    expect(lab.merges[0].reviewers).toEqual([5,8]);
    await review("group/sub/app","1",["kim"]);
    expect(lab.requests.filter(r => r.method === "PUT")).toHaveLength(1);
});
it("reads lists, tables, breaks, links and people of a Jira document", async () => {
    const s = await jira(token,[{key:"AB-1"}],true), t = (text: string) => ({type:"text",text}), p = (...content: object[]) => ({type:"paragraph",content});
    open.push(s);
    const cell = (text: string) => ({type:"tableCell",content:[p(t(text))]});
    const description = {type:"doc",content:[{type:"heading",content:[t("할 일")]},{type:"bulletList",content:[{type:"listItem",content:[p(t("로그인 수정"))]},{type:"listItem",content:[p(t("테스트 추가"))]}]},
        p(t("첫 줄"),{type:"hardBreak"},t("둘째 줄 "),{type:"mention",attrs:{id:"1",text:"@Kim"}},t(" "),{type:"inlineCard",attrs:{url:"https://x.example/1"}}),
        {type:"table",content:[{type:"tableRow",content:[cell("가"),cell("나")]}]}]};
    s.faults.push({match:"/issue/AB-1",status:200,body:{key:"AB-1",fields:{description}}});
    expect(await connect("jira-cloud",s.url).changes!().text("AB-1")).toBe("할 일\n로그인 수정\n테스트 추가\n첫 줄\n둘째 줄 @Kim https://x.example/1\n가\n나");
});
it("tells the reason of a refusal in every form in which services give it", async () => {
    const s = await jira(token,[]), c = connect("jira-server",s.url);
    open.push(s);
    for (const [body,words] of [[{errorMessages:[],errors:{resolution:"필요합니다"}},"resolution: 필요합니다"],[{message:{base:["닫혔습니다"],title:["too long"]}},"닫혔습니다 title: too long"],
        [{message:"Validation Failed",errors:[{resource:"PullRequest",field:"head",code:"invalid"}]},"Validation Failed 작업 브랜치가 원격 저장소에 없습니다. 브랜치를 먼저 push하세요."],
        [{message:"Validation Failed",errors:[{field:"base",code:"missing"}]},"Validation Failed base: missing"],[{message:"m",errors:[{message:"n"}]},"m n"]] as const) {
        s.faults.push({match:"/myself",status:400,body});
        await expect(c.me()).rejects.toMatchObject({message:"테스트에서 요청을 거부했습니다. 조건이나 입력한 내용을 확인하세요: " + words});
    }
});
it("takes a plus in a filter of GitLab for a plus", async () => {
    const lab = await gitlab(token), gl = connect("gitlab",lab.url), asked = () => lab.requests.at(-1)!.query.get("labels");
    open.push(lab);
    await gl.search("labels=C++",[],10);
    expect(asked()).toBe("C++");
    await gl.search(createdQuery({kind:"gitlab"},"a/b","labels=C++,두 단어",0,at => new Date(at).toISOString()),[],10);
    expect(asked()).toBe("C++,두 단어");
    // Between two words it stood for a space before, and saved filters mean that.
    for (const [written,meant] of [["help+wanted","help wanted"],["도움+필요,C++17","도움 필요,C++17"],["c%2B%2B","c++"]]) {
        await gl.search("labels=" + written,[],10);
        expect(asked()).toBe(meant);
    }
});
it("asks for the new issues of one place, and refuses to watch everything", () => {
    const at = Date.parse("2026-12-21T00:00:00Z");
    const iso = (ms: number) => new Date(ms).toISOString();
    expect(createdQuery({kind:"jira-cloud"},"SHOP","labels = x",at,iso)).toBe('project = "SHOP" AND (labels = x) AND created >= -7d ORDER BY created DESC');
    expect(createdQuery({kind:"github"},"team/app","label:bug",at,iso)).toBe("repo:team/app label:bug created:>=2026-12-14 sort:created-desc");
    const lab = new URLSearchParams(createdQuery({kind:"gitlab"},"a/b","labels=bug&project=c/d",at,iso));
    expect([lab.getAll("project").at(-1),lab.get("labels"),lab.get("scope")]).toEqual(["a/b","bug","all"]);
    for (const kind of ["jira-cloud","github","gitlab"] as const) expect(() => createdQuery({kind},"  ","",at,iso)).toThrow(/정하세요/);
});
it.each([["told",true],["silent",true],["silent",false]] as const)("asks for a new sign-in instead of believing that every issue is gone (%s, cloud: %s)", async (stranger, cloud) => {
    const s = await jira(token,[{key:"AB-1"}],cloud);
    open.push(s);
    const c = connect(cloud ? "jira-cloud" : "jira-server",s.url);
    s.stranger = stranger;
    await expect(c.search("assignee = currentUser()",fields,200)).rejects.toMatchObject({code:"login"});
    await expect(c.get("AB-1",["fixVersions"])).rejects.toMatchObject({code:"login"});
    await expect(c.changes!().comment("AB-1","x")).rejects.toMatchObject({code:"login"});
    s.stranger = undefined;
    s.issues.length = 0;
    expect(await c.search("assignee = currentUser()",fields,200)).toEqual({issues:[],complete:true});
    await expect(c.get("AB-1",["fixVersions"])).rejects.toMatchObject({code:"not-found"});
});
it.each(["github","gitlab"] as const)("does not take a request from a fork for its own: %s", async kind => {
    const s = kind === "github" ? await github(token) : await gitlab(token), forge = connect(kind,s.url).mergeRequests!();
    open.push(s);
    s.merges.push({number:1,iid:1,state:kind === "github" ? "open" : "opened",source:"fix",target:"main",fork:true});
    expect(await forge.list("team/app","fix","main")).toEqual([]);
    s.merges.push({number:2,iid:2,state:kind === "github" ? "open" : "opened",source:"fix",target:"main"});
    expect(await forge.list("team/app","fix","main")).toMatchObject([{id:"2"}]);
});
it("says whom GitLab did not take as a reviewer", async () => {
    const lab = await gitlab(token), {review} = connect("gitlab",lab.url).mergeRequests!();
    open.push(lab);
    lab.single = true;
    lab.people.push({id:8,username:"kim"},{id:9,username:"lee"});
    lab.merges.push({iid:1,state:"opened",source:"a",target:"main"});
    await expect(review!("group/sub/app","1",["kim","lee"])).rejects.toMatchObject({code:"refused",message:expect.stringContaining("받지 않은 사람: lee.")});
    expect(lab.merges[0].reviewers).toEqual([8]);
});
it("changes an issue of GitHub where it is after a transfer", async () => {
    const hub = await github(token), {comment,commented,status,text} = connect("github",hub.url).changes!();
    open.push(hub);
    hub.issues.push({number:9,title:"t",body:"내용",repository:"other/app"});
    hub.moved = {"team/app#1":{id:77,repository:"other/app",number:9}};
    await comment("team/app#1","다 됐습니다");
    expect([await commented("team/app#1","다 됐습니다",0),await text("team/app#1"),await status("team/app#1","done")]).toEqual([true,"내용","closed"]);
    expect(hub.issues[0]).toMatchObject({state:"closed",said:[{body:"다 됐습니다"}]});
});
it("knows whether an account may write to a repository", async () => {
    const lab = await gitlab(token), hub = await github(token);
    open.push(lab,hub);
    const may = connect("gitlab",lab.url).mayWrite!, member = (own?: number, group?: number) => {
        const permissions = {project_access:own ? {access_level:own} : null,group_access:group ? {access_level:group} : null};
        for (let i = 0; i < 2; i++) lab.faults.push({match:"/projects/",status:200,body:{path_with_namespace:"a/b",permissions}});
    };
    for (const [own,group,answer] of [[30,undefined,true],[undefined,40,true],[20,undefined,false],[undefined,undefined,false]] as const) {
        lab.faults.length = 0;
        member(own,group);
        expect(await may("a/b")).toBe(answer);
    }
    hub.others = {reader:"read",stranger:"none"};
    expect([await connect("github",hub.url).mayWrite!("team/app"),await connect("github",hub.url,"reader").mayWrite!("team/app")]).toEqual([true,false]);
    await expect(connect("github",hub.url,"stranger").mayWrite!("team/app")).rejects.toMatchObject({code:"not-found"});
});
it("names a service that sends elsewhere without a guess at its last sound", async () => {
    const s = await jira(token,[]);
    open.push(s);
    s.faults.push({match:"/myself",status:302,headers:{Location:"http://127.0.0.1:1/x"}});
    await expect(connect("jira-server",s.url).me()).rejects.toMatchObject({message:"테스트에서 다른 주소로 이동시킵니다. 연결 주소를 확인하세요."});
});
