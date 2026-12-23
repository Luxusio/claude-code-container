import { parse } from "yaml";

/** A small text of an author. An alias could make it huge, so there are none. Throws if it cannot be read. */
export const readYaml = (text: string): unknown => parse(text,{maxAliasCount:0,logLevel:"error"});
