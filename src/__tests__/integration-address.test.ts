import { expect, it } from "vitest";
import { leadingValues, leadsElsewhere, webAddress, withoutLogin, type Placed } from "../automation/domain/index.js";
import { declared, withValues, type AddedKind } from "../integration/adapters/extension.js";
import { serviceAddress } from "../integration/adapters/http.js";
import type { Connection } from "../integration/domain/index.js";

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
const address = "https://one.example", plain = kindWith(text("url"),{key:"tenant",type:"number"},text("token"));
const marked = kindWith(text("url"),{key:"tenant",type:"number",address:true},{key:"token",type:"secret"});
const made = (settings: Connection["settings"], before?: Connection, kind = plain) =>
    withValues(kind,{id:"1",kind:"x.y/z",name:"X",baseUrl:"",settings},before);
it("moves what became a secret out of the values, also of those of before", () => {
    const first = made({url:address,token:"OLD",gone:"?"}), second = made({url:"https://two.example",token:"NEWER"},first);
    const {connection,became} = declared(marked,second);
    expect(became).toEqual({token:"NEWER"});
    expect(connection).toMatchObject({baseUrl:"https://two.example",settings:{url:"https://two.example"},past:[{source:first.source,settings:{url:address,gone:"?"}}]});
    expect(JSON.stringify(connection)).not.toMatch(/OLD|NEWER/);
    expect(declared(marked,connection)).toEqual({connection,became:{}});
});
it("names the assignments of a connection anew only when the user leads it to another service", () => {
    const first = made({url:address,tenant:1,token:"a"});
    expect(made({url:address,tenant:1,token:"b"},first).source).toBe(first.source);
    // An update tells tenants apart. That alone is no change of the user.
    const {connection:updated} = declared(marked,first);
    expect(updated.service).not.toBe(first.service);
    expect(updated.source).toBe(first.source);
    let now = updated;
    for (let i = 0; i < 5; i++) for (const tenant of [2,3,1]) now = made({url:address,tenant,note:String(i)},now,marked);
    expect(now.source).toBe(first.source);
    expect(now.past).toHaveLength(2);
    // Connections without any address say nothing about their service.
    expect([made({tenant:1}).source,made({tenant:1}).service]).toEqual(["1",undefined]);
});
