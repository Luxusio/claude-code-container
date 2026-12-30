import { expect, it } from "vitest";
import { parsed, sources, type Catalog } from "../../web/automation/model.js";
import { definition } from "../automation/adapters/state.js";

const trigger = {type:"manual",settings:{}}, step = {id:"code",type:"code",input:{}};
const open = (value: unknown) => parsed(JSON.stringify(value));
const catalog: Catalog = {operations:[],triggers:[],events:[],codeError:null};

it("opens every document that the server keeps as a draft, also an unfinished one", () => {
    for (const value of [
        {trigger:{type:"schedule",settings:{time:"09:00",zone:"Asia/Seoul",missed:"once"}},steps:[],limit:3},
        {trigger,when:[{value:"{{a}}",is:"exists"}],steps:[{...step,when:[],code:"",grants:[],output:{}}],limit:1},
        {trigger,steps:[],limit:3,settings:[{name:"limit",title:"한도",value:3},{name:"ok",title:"켜기",value:true},{name:"tag",title:"태그",value:"a"}]},
    ]) {
        expect(definition.safeParse(value).success).toBe(true);
        expect(open(value)).toEqual(value);
    }
});

it("refuses shapes that the form cannot draw, which the server refuses too", () => {
    for (const value of [
        null,[],{},{trigger,limit:3},{trigger:{type:"manual",settings:[]},steps:[],limit:3},{trigger:{settings:{}},steps:[],limit:3},
        {trigger,steps:[],limit:3,when:{}},{trigger,steps:[],limit:3,when:[null]},{trigger,steps:[null],limit:3},
        ...[{},null,[null],[{}],[{name:"a",title:"A",value:null}],[{name:"a",title:"A",value:{}}],[{name:1,title:"A",value:"x"}]].map(settings => ({trigger,steps:[],limit:3,settings})),
        ...[{input:[]},{when:"x"},{code:5},{grants:"ask"},{output:null}].map(wrong => ({trigger,steps:[{...step,...wrong}],limit:3})),
    ]) {
        expect(definition.safeParse(value).success).toBe(false);
        expect(open(value)).toBeUndefined();
    }
    expect(parsed("{")).toBeUndefined();
});

it("offers the values of a step although its output format is unfinished", () => {
    const value = {trigger,steps:[{...step,output:{properties:{a:null,b:{type:"string"}}}}],limit:3};
    expect(definition.safeParse(value).success).toBe(true);
    expect(sources(open(value)!,1,catalog).map(s => s.path)).toContain("steps.code.b");
});
