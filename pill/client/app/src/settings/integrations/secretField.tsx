// The sealed field, for Settings → Integrations' sign-in sheet (INTEGRATIONS_UNIFIED_SPEC 6.3, 6.5): the kit's own
// part (Secret ask Track 5, #14869), as every sheet of the area imports it. Its styles are the kit's (design/secret.css);
// the sheet is a panel (`.u-on-panel`), so the field takes the panel's step and shows on it.

export { SealedSecretField, SECRET_TOO_BIG, MAX_SECRET_BYTES, cleanSecretValue, countSecret, tooBigLine } from "../../kit";
export type { SealedSecretFieldHandle, SealedSecretFieldProps } from "../../kit";
