import { expect, it } from "vitest";
import { leadingValues, leadsElsewhere, webAddress, withoutLogin, type Placed } from "../automation/domain/index.js";
import { decided, digest, pastWithout, scrubbed, settingsWithLogin } from "../integration/adapters/disclosure.js";
import type { AddedKind } from "../integration/adapters/extension.js";
import { serviceAddress } from "../integration/adapters/http.js";
import type { Connection, Past } from "../integration/domain/index.js";

const text = (key: string, more: Partial<Placed> = {}): Placed => ({key,type:"text",...more});
const login = "bob:pa55word@";

it.each([
    ["host",login + "one.example","one.example"],
    ["host","//" + login + "one.example","//one.example"],
    ["url",login + "one.example:8443/x","one.example:8443/x"],
    ["url","https://" + login + "one.example/a@b","https://one.example/a@b"],
    ["url","https:" + login + "one.example","https:one.example"],
    ["url","https://bob@one.example","https://one.example"],
    ["url","ht\ntps://" + login + "one.example","https://one.example"],
    ["repo","ssh://" + login + "one.example/x","ssh://one.example/x"],
    ["site",login + "one.example","one.example"],
    ["site",login + "build:8080","build:8080"],
    // No valid address, so nobody can tell where the password ends.
    ["url","https://bob:pa/55@w@one.example","https://one.example"],
    ["host","bob:pa/55@one.example","one.example"],
])("finds the login in %s: %s",(key,value,clean) => {
    const setting = text(key);
    expect(withoutLogin(setting,value)).toBe(clean);
    expect(JSON.stringify([leadingValues([setting],{[key]:value}),webAddress(setting,value)])).not.toMatch(/bob|pa.?55/);
});
it.each([
    ["url","https://one.example/@scope/x"],["url","one.example"],["host","one.example:8443/@a:b"],["url","git@one.example:team/app.git"],
    ["url","ssh://git@one.example/app"],["user","kim@example.com"],["query","project = X and label = a:b"],["note","ratio 1:2 @ home"],
])("leaves %s: %s alone",(key,value) => expect(withoutLogin(text(key),value)).toBeUndefined());
it("goes by what the extension says, but for a text with a scheme", () => {
    expect(withoutLogin(text("tenant",{address:true}),"bob:pa55word@one")).toBe("one");
    expect(withoutLogin(text("author",{address:false}),"author:kim@example.com")).toBeUndefined();
    expect(withoutLogin(text("filter",{address:false}),"https://" + login + "x.example")).toBe("https://x.example");
    expect(withoutLogin({key:"url",type:"secret"},"https://" + login + "x.example")).toBeUndefined();
    // The secret of the extension does not go to another host because a login hides its name.
    expect(leadsElsewhere([text("site")],{site:"one.example"},{site:login + "two.example"})).toBe(true);
});
it.each(["https://" + login + "one.example","https://bob@one.example","https://bob:pa/55@one.example"])("refuses %s for a built-in service", value => {
    expect(() => serviceAddress(value)).toThrow(expect.objectContaining({code:"invalid",message:expect.stringContaining("로그인 정보"),
        details:expect.objectContaining({field:"baseUrl"})}));
});

const kindWith = (...settings: Placed[]) => ({kind:"x.y/z",extension:"x.y",title:"X",settings:settings.map(s => ({...s,title:s.key}))}) as AddedKind;
const connection = (settings: Connection["settings"], more: Partial<Connection> = {}): Connection =>
    ({id:"1",kind:"x.y/z",name:"X",baseUrl:"",settings,...more});
it("decides once what the page gets, and keeps nothing that became secret", () => {
    const before = connection({url:"https://" + login + "one.example",token:"OLD",gone:"?"});
    const {connection:now,became} = decided(kindWith(text("url"),{key:"token",type:"secret"}),before);
    expect(now).toMatchObject({baseUrl:"https://one.example",shown:{url:"https://one.example"}});
    // The service still needs the login, until the user corrects it.
    expect(now.settings).toEqual({url:"https://" + login + "one.example",gone:"?"});
    expect([became,settingsWithLogin(now)]).toEqual([{token:"OLD"},["url"]]);
    // What a later version does not declare any more stays as it was decided.
    expect(decided(kindWith(),now).connection.shown).toEqual({url:"https://one.example"});
});
it("keeps only the hash of an address that held a login or a secret", () => {
    const plain = kindWith(text("url"),text("hook_url")), secret = kindWith(text("url"),{key:"hook_url",type:"secret"});
    const old = "https://one.example https://hook.example/S3CRET";
    const before = connection({url:"https://one.example",hook_url:"https://hook.example/S3CRET"},{baseUrl:old});
    const {connection:now} = decided(secret,before), past = pastWithout(before,now,() => secret)!;
    expect(past).toEqual([{kind:"x.y/z",baseUrl:"",name:digest(old),settings:{},unknown:[]}]);
    expect(pastWithout(before,decided(plain,connection({url:"https://two.example"})).connection,() => plain)![0].baseUrl).toBe(old);
    const named: Past = {kind:"x.y/z",baseUrl:"",service:JSON.stringify([["host",login + "one"]]),settings:{host:login + "one"}};
    expect(scrubbed(named,connection({}),() => kindWith(text("host")))).toMatchObject({baseUrl:"",name:expect.any(String),settings:{host:"one"}});
    // While the extension is off nobody knows what an earlier CCC stored.
    const unknown = pastWithout(connection({a:"b"},{baseUrl:old}),{id:"1",kind:"gitlab",name:"X",baseUrl:"https://x.example"},() => undefined);
    expect(JSON.stringify(unknown)).not.toContain("example");
});
it("keeps only the hash of an address whose setting is not declared any more", () => {
    const old = "https://" + login + "one.example", renamed = kindWith(text("url")), kindOf = () => renamed;
    const before = connection({address:old},{baseUrl:old}), {connection:now} = decided(renamed,before);
    const past = pastWithout(before,now,kindOf);
    expect(past).toMatchObject([{baseUrl:"",name:digest(old)}]);
    expect(JSON.stringify(past)).not.toContain("pa55word");
    // An earlier version of this rule kept it, and nothing else tells of the login any more.
    const kept: Past = {kind:"x.y/z",baseUrl:"https://two.example " + old,settings:{address:old}};
    expect(scrubbed(kept,connection({url:"https://one.example"}),kindOf))
        .toMatchObject({baseUrl:"",name:digest(kept.baseUrl),settings:{address:"https://one.example"}});
});
