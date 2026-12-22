/** Who asked for a session. The server says it from the way the request came in; nobody can state it in a request. */
export const origins = ["user","agent","automation"] as const;
export type Origin = typeof origins[number];
