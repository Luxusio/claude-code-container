import { RequestError } from "../app/contract";

/** Reading changes nothing, so an answer that got lost means only that the server is away. Nobody has to find out whether something was done. */
export async function reading<T>(answer: Promise<T>): Promise<T> {
    try { return await answer; }
    catch (error) {
        const {code,action,about} = error as RequestError;
        throw code === "unconfirmed" ? new RequestError("offline","",undefined,{kind:"outside",action,about}) : error;
    }
}
