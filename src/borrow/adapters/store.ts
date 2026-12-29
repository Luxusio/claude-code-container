import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Browser, Note, Phone } from "../domain/index.js";

const agreed = z.array(z.object({project:z.string(),address:z.string()}));
export const browserStore = () => jsonStore<Browser[]>({file:"borrow/browsers.json",version:1,initial:() => [],
    schema:z.array(z.object({id:z.string(),name:z.string(),address:z.string(),at:z.number(),agreed}))});
export const phoneStore = () => jsonStore<Phone[]>({file:"borrow/phones.json",version:1,initial:() => [],
    schema:z.array(z.object({id:z.string(),name:z.string(),serial:z.string(),at:z.number(),agreed,own:z.array(z.object({app:z.string(),first:z.string()}))}))});
export const noteStore = () => jsonStore<Note[]>({file:"borrow/notes.json",version:1,initial:() => [],
    schema:z.array(z.object({session:z.string(),project:z.string(),browser:z.string()}))});
