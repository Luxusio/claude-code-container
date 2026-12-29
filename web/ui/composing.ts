/** Whether this key belongs to the input method, for example the Enter that ends a Korean syllable. Safari ends the composition before it tells of that key,
 *  so there `isComposing` is false already and only the old key code says it. */
export const isComposed = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229;
