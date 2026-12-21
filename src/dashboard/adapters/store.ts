import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { emptyCollection, type Collection } from "../application/index.js";

const saved = z.object({id:z.string(),revision:z.int().positive(),at:z.number(),doc:z.unknown()});
/** Documents are stored exactly as they were written. */
export const documentStore = () => jsonStore<Collection>({file:"dashboard/documents.json",version:1,initial:emptyCollection,
    schema:z.object({next:z.int().positive(),dashboard:z.array(saved),layout:z.array(saved),selected:z.object({dashboard:z.string().optional(),layout:z.string().optional()})}) as z.ZodType<Collection>});
