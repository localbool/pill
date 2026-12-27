/** One text of `public/licenses/` as the app lists it: its name there, and whether it is the SIL Open Font License (a font's). */
export interface LicenseFile {
  file: string;
  ofl: boolean;
}
export function licenseIndex(dir: string): LicenseFile[];
