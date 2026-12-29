/** In the environment of a `ccc` that ends by itself when it is asked to: `ending` as a message of the process that started it.
 *  Windows has no signals for that, and to end `ccc` with everything it started would take the guardian that releases its
 *  container, and the clipboard server that other sessions use. */
export const askedVariable = "CCC_ENDS_WHEN_ASKED";
export const ending = "end";
/** In the environment of a program without a terminal whose errors belong to its output as long as it has written nothing else.
 *  Antigravity can name its sign-in only there. An owner of an earlier version does not know this and shows no errors. */
export const errorsVariable = "CCC_SHOWS_FIRST_ERRORS";
