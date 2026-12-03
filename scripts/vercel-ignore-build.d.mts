/** Types for scripts/vercel-ignore-build.mjs (plain Node, run by Vercel before npm install). */
export declare const SKIP: 0;
export declare const BUILD: 1;
export type BuildDecision = { code: 0 | 1; reason: string };
export declare function isDocsOnlyPath(path: string): boolean;
export declare function decideBuild(input: { env: Record<string, string | undefined>; files: string[] | null | undefined }): BuildDecision;
export declare function changedFiles(env: Record<string, string | undefined>, run?: (args: string[]) => string): string[] | null;
export declare function main(env?: Record<string, string | undefined>): 0 | 1;
