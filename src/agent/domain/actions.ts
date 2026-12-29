const actions = ["serve","allow","open","spawn","list","graph","link","unlink","send","preview","result","cancel"];
/** Whether `ccc agent <word>` is meant for CCC. */
export const isAgentAction = (word: string | undefined) => word !== undefined && actions.includes(word);
