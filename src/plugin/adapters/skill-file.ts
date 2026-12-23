import { parse } from "yaml";
import { describeSkill, skillParts } from "../domain/index.js";

export function readSkill(plugin: string, skill: string, text: string) {
    const {head,body} = skillParts(text);
    let read: {value: unknown} | undefined;
    // An alias could make a small file huge.
    try { read = {value:parse(head,{maxAliasCount:0,logLevel:"error"})}; } catch { /* told as a skill that nobody can call */ }
    return describeSkill(plugin,skill,body,read);
}
