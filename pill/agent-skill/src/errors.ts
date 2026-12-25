/** The hub was reached and said no. */
export class Refused extends Error {}

/** The command line was not understood. */
export class Usage extends Error {}

/** No hub is paired here, or the one that was let this agent go. */
export class NotPaired extends Error {}

/** The hub was not reached, or the line to it broke. `again`: dialling again may work. */
export class Unreached extends Error {
  constructor(
    message: string,
    readonly again = true,
  ) {
    super(message);
  }
}

export const wordsOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
