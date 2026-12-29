// A home in which somebody has worked for months, long before today: projects, conversations of Claude and Codex, several profiles and what an older CCC noted.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getProjectId } from "@ccc/device-lab/project-identity.js";

const day = 86400000, stamp = at => new Date(at).toISOString();
/** The colours of a photograph do not get smaller in a file, so a picture is as large as a real one. */
const picture = Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC","base64"),Buffer.alloc(300_000,7)]).toString("base64");
export const place = (path, text, at) => { mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,text,{mode:0o600}); utimesSync(path,new Date(at),new Date(at)); return path; };

/** Two lines for each turn. `turns`: what was asked and answered, the oldest first. */
export function claudeLines({id,cwd,at,turns,image,old}) {
    let parent = null, time = at - turns.length * 60_000;
    const common = () => ({parentUuid:parent,isSidechain:false,userType:"external",cwd,sessionId:id,version:old ? "1.0.44" : "2.1.300",gitBranch:"main",...(old ? {} : {entrypoint:"cli"})});
    const lines = old ? [] : [{type:"mode",mode:"normal",sessionId:id}];
    turns.forEach(([asked,answer],n) => {
        const user = {...common(),type:"user",message:{role:"user",content:image && !n ? [{type:"text",text:asked},{type:"image",source:{type:"base64",media_type:"image/png",data:picture}}] : asked},uuid:randomUUID(),timestamp:stamp(time += 30_000)};
        parent = user.uuid; lines.push(user);
        const said = {...common(),type:"assistant",message:{id:"msg_" + n + user.uuid.slice(0,8),type:"message",role:"assistant",model:"claude-sonnet-4-5",content:[{type:"text",text:answer}],stop_reason:"end_turn",stop_sequence:null,usage:{input_tokens:3,output_tokens:9}},uuid:randomUUID(),timestamp:stamp(time += 30_000)};
        parent = said.uuid; lines.push(said);
    });
    return lines;
}
function codexLines({id,cwd,at,turns,image,old}) {
    let time = at - turns.length * 60_000;
    const line = (type, payload) => ({timestamp:stamp(time),type,payload}), message = (role, content) => line("response_item",{type:"message",role,content});
    const lines = [line("session_meta",{id,timestamp:stamp(time),cwd,originator:"codex_cli_rs",cli_version:old ? "0.42.0" : "0.170.0",...(old ? {instructions:null} : {source:"cli",model_provider:"stand"})}),
        message("user",[{type:"input_text",text:`<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>`}])];
    turns.forEach(([asked,answer],n) => {
        time += 30_000;
        lines.push(message("user",[{type:"input_text",text:asked},...(image && !n ? [{type:"input_image",image_url:"data:image/png;base64," + picture}] : [])]),line("event_msg",{type:"user_message",message:asked,images:[]}));
        time += 30_000;
        lines.push(line("event_msg",{type:"agent_message",message:answer}),message("assistant",[{type:"output_text",text:answer}]));
    });
    return lines;
}
export const text = lines => lines.map(l => JSON.stringify(l) + "\n").join("");
/** Claude names the folder of a project after its path, and every letter that is not Latin becomes the same sign. */
export const claudeName = path => path.replace(/[^a-zA-Z0-9]/g,"-");
/** What containers call the folder of a project. */
const inside = path => "/project/" + getProjectId(path);

/**
 * Fills the home of `t`. Gives the projects by what became of them, and every conversation with its words.
 * @returns {{projects: {id: string, name: string, path: string, is: string}[], talks: {id: string, tool: string, cwd: string, title: string, at: number, kind: string}[]}}
 */
export function longUsedHome(t, now = Date.now()) {
    const {home} = t, ccc = join(home,".ccc"), projects = [], talks = [];
    const identity = path => { const s = statSync(path,{bigint:true}); return {device:String(s.dev),inode:String(s.ino),born:String(s.birthtimeNs)}; };
    const listed = (name, path, is, more = {}) => { const one = {id:randomUUID(),name,path,is,identity:identity(path),...more}; projects.push(one); return one; };
    const folder = (name, git = true) => t.folder(join("일",name),{git,files:{"읽어보기.md":"# " + name + "\n"}});
    const shop = listed("가게 shop",folder("가게 shop"),"big"), team = listed("팀 일정",folder("팀 일정"),"threads");
    const goods = ["책방","사진첩","메뉴판","예약","정산","재고","배송","쿠폰","회원","알림","지도","날씨","가계부","일기","운동","레시피","여행","독서","음악","할일"];
    for (const name of goods) listed(name,folder(name),"there");
    for (const name of ["예전 블로그","예전 이력서","예전 실험"]) listed(name,folder(name),"archived",{archived:true});
    for (const name of ["옮긴 노트","옮긴 지갑","옮긴 달력"]) {
        const one = listed(name,folder(name),"moved");
        mkdirSync(join(home,"새 자리"),{recursive:true}); renameSync(one.path,one.now = join(home,"새 자리",name));
    }
    for (const name of ["지운 시안","지운 연습","지운 과제"]) { const one = listed(name,folder(name),"deleted"); rmSync(one.path,{recursive:true}); }
    listed("새 이름의 방송",folder("방송"),"renamed"); listed("새 이름의 강의",folder("강의"),"renamed");
    // The folder of an external disk that is not connected any more.
    const disk = listed("외장 디스크 자료",t.folder(join("disk","자료"),{git:true}),"gone"); rmSync(join(home,"disk"),{recursive:true});
    // The same repository twice: cloned a second time, and as another working tree.
    const twice = listed("앱",folder("앱"),"twice"), second = join(home,"둘째","앱"); mkdirSync(dirname(second),{recursive:true}); t.git(home,"clone","-q",twice.path,second);
    listed("앱",second,"twice"); const tree = join(home,"일","앱--실험"); t.git(twice.path,"worktree","add","-q","-b","실험",tree);
    // One that is reached by a link, and one without Git.
    const linked = folder("진짜 자료"); symlinkSync(linked,join(home,"자료 링크")); listed("진짜 자료",linked,"there"); listed("그냥 폴더",folder("그냥 폴더",false),"there");
    const unlisted = [folder("CCC 밖 하나"),folder("CCC 밖 둘")];

    const words = (n, turn) => [`${n}번 ${turn}째 부탁: 화면의 글자를 고쳐 줘`,`${n}번 ${turn}째 답: 고쳤습니다. `.padEnd(120,"확인한 파일은 세 개입니다. ")];
    let count = 0;
    /** `kind`: what is special about it. Without one it is a short ordinary talk. */
    function talk(tool, cwd, {kind = "plain",age = 3 + (count * 7919 % 1500) / 10,title,turns = 2 + count % 5,where} = {}) {
        const n = ++count, id = randomUUID(), at = Math.round(now - age * day), old = age > 100, name = title ?? `${n}번 일`, all = Array.from({length:turns},(_,i) => i ? words(n,i + 1) : [name,`${n}번 첫 답: 시작합니다.`]);
        const root = where ?? join(home,tool === "claude" ? ".claude" : ".codex"), date = stamp(at).slice(0,19);
        const path = tool === "claude" ? join(root,"projects",claudeName(cwd),id + ".jsonl")
            : join(root,kind === "codex-archived" ? "archived_sessions" : join("sessions",...date.slice(0,10).split("-")),`rollout-${date.replaceAll(":","-")}-${id}.jsonl`);
        const body = kind === "empty" ? "" : text((tool === "claude" ? claudeLines : codexLines)({id,cwd,at,turns:all,image:kind === "picture",old}));
        // The computer went off while the last line was written.
        place(path,kind === "damaged" ? body + body.trimEnd().split("\n").at(-1).slice(0,90) : body,at);
        const one = {id,tool,cwd,title:name,at,kind,path,turns,last:all.at(-1)[1].trim(),n};
        talks.push(one);
        return one;
    }
    const said = {weeks:talk("claude",team.path,{kind:"said",age:24,title:"결제 화면의 보라색 단추를 옮겨 줘",turns:6}),codex:talk("codex",team.path,{kind:"said",age:31,title:"환불 규칙을 표로 정리해 줘",turns:6})};
    talk("claude",team.path,{kind:"long",age:2,title:"아주 긴 이야기 하나",turns:3000}); talk("codex",team.path,{kind:"long",age:4,title:"아주 긴 이야기 둘",turns:3000}); talk("claude",shop.path,{kind:"long",age:1,title:"아주 긴 이야기 셋",turns:3000});
    // 100 threads of one project, half of them of this week.
    for (let i = 0; i < 96; i++) talk(i % 3 ? "claude" : "codex",team.path,{age:i % 2 ? 0.2 + i / 20 : 8 + i,kind:i % 16 === 5 ? "picture" : i % 16 === 9 ? "damaged" : "plain"});
    // More than the list shows of one folder.
    for (let i = 0; i < 229; i++) talk(i % 4 ? "claude" : "codex",shop.path,{age:0.5 + i / 2});
    const others = [...projects.filter(p => !["big","threads"].includes(p.is)).map(p => p.path),tree,...unlisted];
    for (let i = 0; i < 30; i++) talk("codex",others[i % 20],{kind:"codex-archived"});
    for (let i = 0; i < 20; i++) talk(i % 2 ? "claude" : "codex",others[i % others.length],{kind:"empty"});
    const profiles = ["work","home"].map(name => ({name,claude:join(ccc,"profiles",name,"claude"),codex:join(ccc,"profiles",name,"codex")}));
    for (const {name,claude,codex} of [...profiles,{name:"default",claude:join(ccc,"claude"),codex:join(ccc,"codex")}]) {
        mkdirSync(claude,{recursive:true}); mkdirSync(codex,{recursive:true}); writeFileSync(name === "default" ? join(ccc,"claude.json") : join(dirname(claude),"claude.json"),"{}",{mode:0o600});
        for (let i = 0; i < 20; i++) { const p = projects[2 + i % 10]; Object.assign(talk(i % 2 ? "claude" : "codex",inside(p.path),{kind:"container",where:i % 2 ? claude : codex}),{profile:name}); }
    }
    while (count < 800) talk(count % 5 < 3 ? "claude" : "codex",others[count % others.length],{kind:count % 37 === 0 ? "picture" : count % 41 === 0 ? "damaged" : "plain"});

    // What the older CCC noted.
    const server = join(ccc,"server"); mkdirSync(server,{recursive:true,mode:0o700});
    const note = (name, value) => place(join(server,name),JSON.stringify(value),now - day);
    note("projects.json",{version:1,projects:projects.map(({id,name,path,identity,archived = false},i) => ({id,name,createdAt:now - (200 - i) * day,archived,checkouts:[{id:randomUUID(),path,identity}]}))});
    const put = talks.filter(one => one.tool === "claude" && one.kind === "plain" && one.cwd === team.path).slice(0,12);
    for (const one of put) one.archived = true;
    note("sessions/archived-talks.json",{version:1,content:Object.fromEntries(put.map(one => ["claude " + one.id,{archived:true,at:one.at + 1000,inTool:false}]))});
    note(`threads/${team.id}.json`,{version:5,content:{turns:12,most:3,notes:[],decisions:[{id:randomUUID(),topic:"색",text:"단추는 보라색으로 둔다",by:said.weeks.id,at:said.weeks.at}],heard:{}}});
    writeFileSync(join(ccc,"config.json"),JSON.stringify({remote:{host:"old"}}));
    // The program of a lock is long gone.
    place(join(ccc,"locks","shop-a1b2c3d4e5f6-" + randomUUID() + ".lock"),"999999",now - 40 * day);
    t.settleClaude(...projects.map(p => p.path),...unlisted,tree); t.settleCodex(...projects.map(p => p.path),...unlisted,tree);
    return {projects,talks,shop,team,said,unlisted,tree};
}
