// Whether a key pressed is the input method's own: picking a word of Chinese, Japanese or Korean, or an accent. Its Enter
// picks the word; it never sends, saves or chooses.
//
// `isComposing` alone is not enough. WebKit (Safari, the Mac, iPhone and iPad apps) ends the composition first and then
// sends the Enter that picked the word, with `isComposing` false and `keyCode` 229, the code of a key an input method
// took. Every handler that acts on a key typed in a field asks this before anything else.

export const isImeComposing = (e: { readonly isComposing?: boolean; readonly keyCode?: number }): boolean => !!e.isComposing || e.keyCode === 229;
