import { hostname } from "node:os";
import { z } from "zod";
import { usualPort } from "../domain/index.js";

const id = z.string().regex(/^[a-f0-9]{64}$/), port = z.int().min(1).max(65535), name = z.string().min(1).max(100);
const address = z.object({host:z.string().min(1).max(253),port});
/** `guests`: computers that may use this one. `hosts`: computers that this one uses. Both are known by their key. */
export const computers = z.object({
    name:name.optional(),on:z.boolean(),port,
    /** Whether this computer stays awake while another one uses it. */
    awake:z.boolean(),
    guests:z.array(z.object({id,name,since:z.number(),seen:z.number().optional()})).max(100),
    /** `machine`: the name in its network. `page` and `views`: the ports here at which its page is open, which stay the same, because a browser keeps drafts by them. */
    hosts:z.array(z.object({id,name,machine:z.string().max(253).optional(),address,page:port.optional(),views:port.optional(),since:z.number(),seen:z.number().optional(),
        /** What it had last, so that this can be seen while it is away. */
        projects:z.array(z.object({id:z.string(),name:z.string()})).optional()})).max(100),
});
export type Computers = z.infer<typeof computers>;
export type SavedHost = Computers["hosts"][number];
export type SavedGuest = Computers["guests"][number];
export const noComputers = (): Computers => ({on:false,awake:true,port:usualPort,guests:[],hosts:[]});

const keys = z.object({key:z.string().max(1000),certificate:z.string().max(4000)});
/** `own`: by which others know this computer when they connect to it. `at`: with which this one shows itself to each of `hosts`, by their ID. Each connection
 *  has its own, so that connecting a computer again after it was removed gives nothing to a copy of the earlier key. */
export const ownKey = z.object({own:keys.optional(),at:z.record(id,keys).default({}),
    /** Given up here while the other computer may not know it yet. It hears of it with the very key that it should forget. */
    leaving:z.array(keys.extend({host:id,machine:z.string().optional(),address,since:z.number()})).max(100).default([])});
export type SavedLeaving = z.infer<typeof ownKey>["leaving"][number];

/** As the system knows this computer. macOS adds the name of the local network. */
export const machineName = () => hostname().slice(0,253) || "computer";
export const usualName = () => machineName().replace(/\.(local|lan|home|localdomain)$/i,"").slice(0,100);
