/** The version in `package.json`, put in by `build.mjs`. */
declare const AGENT_VERSION: string;

declare module "*.md" {
  const text: string;
  export default text;
}
