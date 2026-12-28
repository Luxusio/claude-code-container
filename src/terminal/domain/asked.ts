/** In the environment of a `ccc` that ends by itself when it is asked to: `ending` as a message of the process that started it.
 *  Windows has no signals for that, and to end `ccc` with everything it started would take the guardian that releases its
 *  container, and the clipboard server that other sessions use. */
export const askedVariable = "CCC_ENDS_WHEN_ASKED";
export const ending = "end";
