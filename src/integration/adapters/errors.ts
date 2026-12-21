import { ServerError } from "../../server/adapters/errors.js";
import { IntegrationError } from "../domain/index.js";

/** The reason in the user's words, for the page as well as for other features. */
export async function translated<T>(work: () => Promise<T> | T): Promise<T> {
    try { return await work(); }
    catch (error) {
        if (error instanceof IntegrationError) throw new ServerError(error.code,error.message,error.retryAt === undefined ? undefined : {retryAt:error.retryAt});
        throw error;
    }
}
