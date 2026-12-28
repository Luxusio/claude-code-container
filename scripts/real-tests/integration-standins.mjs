// Loopback stand-ins of Jira (Cloud and Data Center), GitHub and GitLab. Only the requests CCC uses.
// `endless`: the service always announces another page. With `fresh` each page brings a new issue.
// `faults` holds one-time misbehaviour: {match, status, headers, body, delay, until, lose}. `until` is a promise that the answer waits for. `lose` carries out the request and drops the answer.
import { once } from "node:events";
import { createServer } from "node:http";

/**
 * @typedef {{method: string, path: string, query: URLSearchParams, body: any}} Seen
 * @typedef {{match: string, status?: number, headers?: Record<string, string>, body?: unknown, delay?: number, until?: Promise<unknown>, lose?: boolean}} Fault
 * @typedef {{url: string, server: import("node:http").Server, close(): void, requests: Seen[], faults: Fault[], endless?: boolean}} Service
 * @typedef {{key: string, title?: string, text?: string, versions?: string[], cycle?: string, assignee?: string | null, labels?: string[], created?: string, status?: string, stuck?: string[], comments?: {body: any}[]}} JiraIssue
 * @typedef {{number: number, title: string, body?: string, repository: string, [field: string]: unknown}} GithubIssue
 * @typedef {{title: string, iid?: number, id?: number, moved_to_id?: number | null, [field: string]: unknown}} GitlabIssue
 * @typedef {{number: number, title: string, repository: string, author: string, files?: number}} Review
 * @typedef {{state: string, source: string, target: string, title?: string, merged?: boolean, number?: number, iid?: number, fork?: boolean, reviewers?: (string | number)[]}} Merge
 */
/** @returns {Promise<Service>} */
async function serve(handle, accepts) {
    const state = {requests:[],faults:[]};
    const server = createServer(async (req,res) => {
        let text = "";
        for await (const chunk of req) text += chunk;
        const url = new URL(req.url,"http://x"), body = text ? JSON.parse(text) : undefined;
        state.requests.push({method:req.method,path:url.pathname,query:url.searchParams,body});
        const send = (status, value, headers = {}) => { if (!res.destroyed) res.writeHead(status,{"Content-Type":"application/json",...headers}).end(typeof value === "string" ? value : JSON.stringify(value)); };
        const at = state.faults.findIndex(f => (req.method + " " + url.pathname).includes(f.match));
        const fault = at < 0 ? undefined : state.faults.splice(at,1)[0];
        if (fault?.delay) await new Promise(done => setTimeout(done,fault.delay));
        await fault?.until;
        if (fault?.status) return send(fault.status,fault.body ?? {},fault.headers);
        if (!accepts(req.headers)) return send(401,{message:"secret details of the refusal"});
        if (fault?.lose) { handle({method:req.method,path:url.pathname,query:url.searchParams,body,origin:state.url},() => undefined); return req.socket.destroy(); }
        handle({method:req.method,path:url.pathname,query:url.searchParams,body,origin:state.url,headers:req.headers},send);
    });
    state.server = server;
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    state.url = "http://127.0.0.1:" + server.address().port;
    state.close = () => { server.close(); server.closeAllConnections(); };
    return state;
}

/** Issues: {key, title, versions, cycle, assignee}. JQL is only checked for the word `broken`. Pages hold two issues, or `page`.
 * @param {string} token @param {JiraIssue[]} issues @param {boolean} [cloud]
 * `stranger`: the sign-in is not valid any more, and Jira hides everything. With `told` it names the refusal in a header.
 * @returns {Promise<Service & {issues: JiraIssue[], people: object[], page?: number, stranger?: "told" | "silent"}>} */
export async function jira(token, issues, cloud = false) {
    const statuses = {Open:"new","개발 중":"indeterminate","끝남":"done"}, status = name => ({name,statusCategory:{key:statuses[name]}});
    const raw = i => ({key:i.key,fields:{summary:i.title ?? i.key,...(i.text ? {description:cloud ? {type:"doc",content:i.text.split("\n").map(text => ({type:"paragraph",content:[{type:"text",text}]}))} : i.text} : {}),status:status(i.status ?? "Open"),created:i.created,reporter:cloud ? {accountId:"boss-1"} : {name:"boss"},labels:i.labels ?? [],fixVersions:(i.versions ?? []).map(name => ({name})),
        customfield_10050:i.cycle ? {value:i.cycle} : null,assignee:i.assignee === null ? null : i.assignee ? cloud ? {accountId:i.assignee} : {name:i.assignee} : cloud ? {accountId:"me-1",displayName:"Me"} : {name:"me",displayName:"Me"}}});
    const expected = cloud ? "Basic " + Buffer.from("me@example.com:" + token).toString("base64") : "Bearer " + token;
    const api = cloud ? "/rest/api/3" : "/rest/api/2";
    const state = await serve(({method,path,query,body},send) => {
        if (state.stranger) {
            const headers = state.stranger === "told" ? {"X-Seraph-LoginReason":"AUTHENTICATED_FAILED"} : {};
            if (path === api + "/myself") return send(401,{message:"Client must be authenticated to access this resource."},headers);
            return path.includes("/search") ? send(200,{issues:[],isLast:true,total:0},headers) : path === api + "/field" ? send(200,[],headers) : send(404,{errorMessages:["Issue does not exist"]},headers);
        }
        if (path === api + "/user/search") return send(200,state.people.filter(p => JSON.stringify(p).includes(query.get(cloud ? "query" : "username"))));
        if (path === api + "/myself") return send(200,cloud ? {accountId:"me-1",displayName:"Me"} : {name:"me",key:"JIRAUSER1",displayName:"Me"});
        if (path === api + "/field") return send(200,[{id:"fixVersions",name:"수정 버전"},{id:"customfield_10050",name:"Release Cycle"}]);
        if (method === "POST" && path === api + (cloud ? "/search/jql" : "/search")) {
            if (body.jql.includes("broken")) return send(400,{errorMessages:["Field 'broken' does not exist."]});
            if (state.endless) return send(200,{issues:state.issues.slice(0,1).map(raw),nextPageToken:"again",total:1e6});
            const start = cloud ? Number(body.nextPageToken ?? 0) : body.startAt, part = state.issues.slice(start,start + Math.min(state.page ?? 2,body.maxResults)), next = start + part.length;
            return send(200,cloud ? {issues:part.map(raw),...(next < state.issues.length ? {nextPageToken:String(next)} : {isLast:true})} : {issues:part.map(raw),startAt:start,total:state.issues.length});
        }
        const [,changed,what] = new RegExp("^" + api + "/issue/([^/]+)/(\\w+)$").exec(path) ?? [], one = state.issues.find(i => i.key === changed);
        if (what && !one) return send(404,{errorMessages:["Issue does not exist"]});
        if (what === "transitions" && method === "GET") return send(200,{transitions:Object.keys(statuses).filter(n => n !== (one.status ?? "Open") && !(one.stuck ?? []).includes(n)).map((n,i) => ({id:"1" + Object.keys(statuses).indexOf(n),name:"→ " + n,to:status(n)}))});
        if (what === "transitions") { one.status = Object.keys(statuses)[Number(body.transition.id.slice(1))]; return send(204,""); }
        if (what === "assignee") { one.assignee = cloud ? body.accountId : body.name; return send(204,""); }
        if (what === "comment" && method === "POST") { (one.comments ??= []).push({author:cloud ? {accountId:"me-1"} : {name:"me"},body:body.body,created:new Date().toISOString()}); return send(201,{id:"1"}); }
        if (what === "comment") return send(200,{comments:[...one.comments ?? []].reverse()});
        const found = path.startsWith(api + "/issue/") && state.issues.find(i => i.key === decodeURIComponent(path.slice(api.length + 7)));
        return found ? send(200,raw(found)) : send(404,{errorMessages:["Issue does not exist"]});
    },headers => headers.authorization === expected);
    state.issues = issues;
    state.people = [];
    return state;
}

/** GitHub as an Enterprise server: the API is under /api/v3.
 * @param {string} token
 * `others`: further tokens, and whether their account sees the repositories.
 * @returns {Promise<Service & {others: Record<string, "read" | "none">, issues: GithubIssue[], merges: Merge[], reviews: Review[], moved: Record<string, {id: number, repository: string, number: number}>, renamed: Record<string, string>}>} */
export async function github(token) {
    const state = await serve(({method,path,query,body,origin,headers},send) => {
        const p = path.replace(/^\/api\/v3/,""), right = state.others[headers?.authorization?.slice(7)];
        if (right === "none" && p.startsWith("/repos/")) return send(404,{message:"Not Found"});
        if (right === "read" && method !== "GET") return send(403,{message:"Must have push access"});
        if (p === "/user") return send(200,{login:"me"});
        if (p === "/search/issues" && /is:pr/.test(query.get("q"))) return send(200,{items:state.reviews.map(r => ({number:r.number,title:r.title,user:{login:r.author},pull_request:{},html_url:"javascript:1",repository_url:origin + "/api/v3/repos/" + r.repository}))});
        if (p === "/search/issues") {
            const page = Number(query.get("page")), all = state.issues;
            return send(200,{total_count:all.length,items:all.slice((page - 1) * 100,page * 100).map(i => ({...i,state:"open",repository_url:origin + "/api/v3/repos/" + i.repository}))});
        }
        if (p === "/user/repos") return send(200,[{id:1,full_name:"team/app",default_branch:"main",clone_url:"https://evil.example/x.git"},{id:2,full_name:"../x",default_branch:"main"}]);
        // A renamed repository: everything else is answered with a redirect, and nothing is done.
        const [,,oldOwner,oldName] = p.split("/").map(decodeURIComponent), renamed = p.startsWith("/repos/") && state.renamed[oldOwner + "/" + oldName];
        if (renamed) return send(method === "GET" ? 301 : 307,{message:"Moved Permanently"},{Location:origin + "/api/v3/repositories/88" + p.split("/").slice(4).map(s => "/" + s).join("")});
        if (p === "/repositories/88") return send(200,{id:88,full_name:Object.values(state.renamed)[0]});
        const [,,owner,name,kind,number] = p.split("/").map(decodeURIComponent), away = kind === "issues" && state.moved[owner + "/" + name + "#" + number];
        if (away) return send(301,{message:"Moved Permanently"},{Location:origin + "/api/v3/repositories/" + away.id + "/issues/" + away.number});
        const renewed = /^\/repositories\/88\/issues\/(\d+)$/.exec(p), same = renewed && state.issues.find(i => i.number === Number(renewed[1]));
        if (same) return send(200,{state:"open",...same,repository_url:origin + "/api/v3/repos/" + same.repository});
        const there = /^\/repositories\/(\d+)\/issues\/(\d+)$/.exec(p), to = there && Object.values(state.moved).find(m => m.id === Number(there[1]) && m.number === Number(there[2]));
        if (to) return send(200,{...state.issues.find(i => i.repository === to.repository && i.number === to.number),state:"open",repository_url:origin + "/api/v3/repos/" + to.repository});
        if (p.startsWith("/repos/") && name && !kind) return send(200,{id:1,full_name:owner + "/" + name,permissions:{push:right === undefined}});
        const deeper = p.split("/")[6], one = kind === "issues" && state.issues.find(i => i.repository === owner + "/" + name && i.number === Number(number));
        if (one && deeper === "labels") { one.labels = [...one.labels ?? [],...body.labels.map(name => ({name}))]; return send(200,one.labels); }
        // Whoever may not be assigned is left out without a word.
        if (one && deeper === "assignees") { one.assignees = [...one.assignees ?? [],...body.assignees.filter(a => a !== "stranger").map(login => ({login}))]; return send(201,one); }
        if (one && deeper === "comments" && method === "POST") { (one.said ??= []).push({user:{login:"me"},body:body.body,created_at:new Date().toISOString()}); return send(201,{id:1}); }
        if (one && deeper === "comments") return send(200,one.said ?? []);
        if (one && method === "PATCH") { Object.assign(one,body); return send(200,one); }
        if (one) return send(200,{state:"open",...one});
        if (kind === "issues") { const i = state.issues.find(i => i.repository === owner + "/" + name && i.number === Number(number)); return i ? send(200,{...i,state:"open"}) : send(404,{}); }
        const pull = m => ({number:m.number,state:m.state,merged_at:m.merged ? "2026-01-01" : null,html_url:"javascript:alert(1)",head:{ref:m.source,repo:{id:m.fork ? 9 : 1}},base:{ref:m.target,repo:{id:1}}});
        if (kind === "pulls" && deeper === "requested_reviewers") { const m = state.merges.find(m => m.number === Number(number)); if (body.reviewers.includes("stranger")) return send(422,{message:"Reviews may only be requested from collaborators."}); m.reviewers = body.reviewers; return send(201,pull(m)); }
        if (kind === "pulls" && number) { const r = state.reviews.find(r => r.repository === owner + "/" + name && r.number === Number(number)); return r?.files === undefined ? send(404,{}) : send(200,{changed_files:r.files}); }
        if (kind === "pulls" && method === "GET") return send(200,state.merges.filter(m => owner + ":" + m.source === query.get("head") && (!query.get("base") || m.target === query.get("base"))).reverse().map(pull));
        if (kind === "pulls") {
            if (state.merges.some(m => m.state === "open" && m.source === body.head && m.target === body.base)) return send(422,{message:"Validation Failed",errors:[{message:"A pull request already exists"}]});
            if (body.head === "not-pushed") return send(422,{message:"Validation Failed",errors:[{message:"head is invalid"}]});
            const made = {number:state.merges.length + 1,state:"open",source:body.head,target:body.base,title:body.title};
            state.merges.push(made);
            return send(201,pull(made));
        }
        send(404,{});
    },headers => headers.authorization === "Bearer " + token || Object.hasOwn(state.others,headers.authorization?.slice(7)));
    // Issues that were transferred: {"team/app#1": {id, repository, number}}. `id` is the one of the new repository.
    return Object.assign(state,{others:{},issues:[],merges:[],moved:{},renamed:{},reviews:[]});
}

/** `single`: an edition that takes one reviewer only.
 * @param {string} token
 * @returns {Promise<Service & {single?: boolean, issues: GitlabIssue[], merges: Merge[], reviews: Review[], people: {id: number, username: string}[], renamed: Record<string, string>, fresh?: boolean}>} */
export async function gitlab(token) {
    const state = await serve(({method,path,query,body},send) => {
        const p = path.replace(/^\/api\/v4/,"");
        if (p === "/user") return send(200,{username:"me",name:"Me"});
        if (p === "/users") return send(200,state.people.filter(u => u.username === query.get("username")));
        // A renamed project: only reading leads on.
        const renamed = p.startsWith("/projects/") && state.renamed[decodeURIComponent(p.split("/")[2])];
        if (renamed) return method === "GET" ? send(302,{message:"302 Found"},{Location:"/api/v4/projects/88" + p.split("/").slice(3).map(s => "/" + s).join("")}) : send(405,{message:"405 Method Not Allowed - Non GET methods are not allowed for moved projects"});
        if (p === "/projects/88") return send(200,{id:88,path_with_namespace:Object.values(state.renamed)[0]});
        const inside = /^\/projects\/[^/]+\/issues$/.test(p);
        if (p === "/issues" || inside) {
            if (query.get("in") === "title") return send(200,state.issues.filter(i => i.title.includes(query.get("search"))));
            const page = Number(query.get("page"));
            if (state.endless) return send(200,state.fresh ? [{iid:page,title:"t",state:"opened",references:{full:"a/b#" + page}}] : [],{"X-Next-Page":String(page + 1)});
            const next = state.issues.length > page * 2 ? String(page + 1) : "";
            return send(200,state.issues.slice((page - 1) * 2,page * 2),{"X-Next-Page":next});
        }
        if (p === "/projects") return send(200,[{id:7,path_with_namespace:"group/sub/app",default_branch:"main"}]);
        if (p === "/merge_requests") return send(200,query.get("reviewer_username") === "me" ? state.reviews.map(r => ({iid:r.number,title:r.title,author:{name:r.author},web_url:"javascript:1",references:{full:r.repository + "!" + r.number}})) : []);
        const [,,project,kind,iid] = p.split("/");
        if (kind === "merge_requests" && iid && method === "GET" && state.merges.some(m => m.iid === Number(iid))) return send(200,{iid:Number(iid),reviewers:(state.merges.find(m => m.iid === Number(iid)).reviewers ?? []).map(id => ({id}))});
        if (kind === "merge_requests" && iid && method === "GET") { const r = state.reviews.find(r => r.repository === decodeURIComponent(project) && r.number === Number(iid)); return r?.files === undefined ? send(404,{}) : send(200,{changes_count:String(r.files)}); }
        const deeper = p.split("/")[5], one = kind === "issues" && state.issues.find(i => i.iid === Number(iid));
        if (one && deeper === "notes" && method === "POST") { (one.said ??= []).push({author:{username:"me"},body:body.body,created_at:new Date().toISOString()}); return send(201,{id:1}); }
        if (one && deeper === "notes") return send(200,[...one.said ?? []].reverse());
        if (one && method === "PUT") {
            if (body.state_event) one.state = body.state_event === "close" ? "closed" : "opened";
            if (body.add_labels) one.labels = [...one.labels ?? [],body.add_labels];
            if (body.assignee_ids) one.assignees = state.people.filter(u => body.assignee_ids.includes(u.id));
            return send(200,one);
        }
        if (kind === "merge_requests" && method === "PUT") { const m = state.merges.find(m => m.iid === Number(iid)); m.reviewers = state.single ? body.reviewer_ids.slice(0,1) : body.reviewer_ids; return send(200,{iid:m.iid,reviewers:m.reviewers.map(id => ({id}))}); }
        if (kind === "issues") { const i = state.issues.find(i => i.iid === Number(iid)); return i ? send(200,i) : send(404,{}); }
        const merge = m => ({iid:m.iid,state:m.state,web_url:"https://evil.example",source_branch:m.source,target_branch:m.target,source_project_id:m.fork ? 9 : 1,target_project_id:1});
        if (kind === "merge_requests" && method === "GET") return send(200,state.merges.filter(m => m.source === query.get("source_branch") && (!query.get("target_branch") || m.target === query.get("target_branch"))).reverse().map(merge));
        if (kind === "merge_requests") {
            if (state.merges.some(m => m.state === "opened" && m.source === body.source_branch && m.target === body.target_branch)) return send(409,{message:["Another open merge request already exists for this source branch: !1"]});
            const made = {iid:state.merges.length + 1,state:"opened",source:body.source_branch,target:body.target_branch,title:body.title};
            state.merges.push(made);
            return send(201,merge(made));
        }
        send(404,{});
    },headers => headers["private-token"] === token);
    return Object.assign(state,{issues:[],merges:[],renamed:{},reviews:[],people:[{id:7,username:"me"}]});
}
