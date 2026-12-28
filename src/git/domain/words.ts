import type { OperationKind } from "./model.js";

/** What the user calls an unfinished operation. */
export const operations: Record<OperationKind,string> = {merge:"병합",rebase:"Rebase","cherry-pick":"Cherry-pick",revert:"Revert",am:"패치 적용"};
