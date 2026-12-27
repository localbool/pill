// The later screens' sheets (`design/late.ts`), for what draws one of them: the same promise until it fails.

let coming: Promise<unknown> | undefined;
export const lateSheets = (): Promise<unknown> => (coming ??= import("../design/late").catch((e: unknown) => ((coming = undefined), Promise.reject(e))));
