import type { Kind } from "../ports/index.js";
import { complete, siteOf } from "../domain/index.js";

export const browserKind: Kind = {
    name:"browser",exact:address => new URL(complete(address)).href,placeOf:address => siteOf(complete(address)),addressOf:site => site + "/",
    wrongAddress:"Only addresses of web pages, with http or https and without a user name.",
    missing:"Tell the user: in the settings of CCC, under 빌려줄 기기, they add one and sign in once.",
    inUse:"The user has its sign-in window open. Ask them to close it.",
};
