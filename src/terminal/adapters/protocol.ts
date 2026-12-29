import { z } from "zod";
import { origins } from "../domain/origin.js";

const text = z.string().min(1).max(4096);
export const size = {cols:z.int().min(2).max(500),rows:z.int().min(2).max(250)};
/** A directory itself, and the path it had. */
export const knownFolder = z.object({path:text,identity:z.object({device:text,inode:text,born:text})});
const lease = z.int().positive().optional();
const target = {project:text,id:z.uuid()};
const holder = {...target,client:z.uuid()};

/** Requests a web server may send to the terminal owner. */
export const requests = {
    hello:z.strictObject({}),
    /** Ends an owner that holds no running session, so that another version can take over. */
    retire:z.strictObject({}),
    list:z.strictObject({project:text}),
    start:z.strictObject({
        project:text, client:z.uuid(), size:z.strictObject(size), label:z.string().regex(/^[^\u0000-\u001f\u007f]{1,120}$/),
        id:z.uuid().optional(), requestId:z.uuid().optional(),
        refs:z.strictObject({checkouts:z.array(text).max(64), cwdRef:text, folder:text.optional(), environment:text, profile:text, runtime:text, parent:z.uuid().optional(),
            origin:z.enum(origins).optional(), forkOf:z.uuid().optional(), startFolder:knownFolder.optional(),
            otherFolders:z.array(knownFolder).max(64).optional()}),
        command:z.strictObject({file:text, args:z.array(z.string()).max(4096), cwd:text, env:z.record(z.string(),z.string()), mode:z.enum(["pty","pipe"]),
            cleanup:z.strictObject({file:text,args:z.array(z.string()).max(64),remains:z.array(z.string()).max(64).optional()}).optional()}),
    }),
    /** What became of a start. If this owner opened nothing under the ID, it refuses the ID from then on, so its answer stays true. */
    opened:z.strictObject(target),
    read:z.strictObject({...holder,after:z.int().nonnegative(),wait:z.int().min(0).max(20000).optional()}),
    settled:z.strictObject({...target,wait:z.int().min(0).max(20000)}),
    /** An owner of an earlier version refuses `open`, so nothing is taken from anyone there. */
    claim:z.strictObject({...holder,open:z.array(z.uuid()).max(1000).optional()}),
    /** Owners of earlier versions do not know it. */
    fence:z.strictObject({...holder,lease:z.int().positive(),sequence:z.int().positive()}),
    /** `bytes`: every character of `data` stands for one byte. Owners of earlier versions refuse it. */
    input:z.strictObject({...holder,data:z.string().min(1).max(16384),lease,sequence:z.int().positive().optional(),bytes:z.literal(true).optional()}),
    /** Owners of earlier versions do not know it. No control characters but new lines, so that it can only be a text. */
    say:z.strictObject({...target,text:z.string().min(1).max(100_000).regex(/^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f]*$/).optional(),since:z.number()}),
    interrupt:z.strictObject(target),
    resize:z.strictObject({...holder,...size,lease}),
    stop:z.strictObject({...holder,lease}),
    forget:z.strictObject(target),
    /** Owners of earlier versions do not know it. They report no program either. */
    seen:z.strictObject(target),
    /** Listens on a port of this computer for the CCC server, and leads it to the private socket at `path`. Owners of earlier versions do not know it. */
    hold:z.strictObject({path:text,port:z.int().min(1).max(65535).optional()}),
    complete:z.strictObject({...target,completed:z.boolean()}),
};
export type OwnerRequests = { [K in keyof typeof requests]: z.input<typeof requests[K]> };
