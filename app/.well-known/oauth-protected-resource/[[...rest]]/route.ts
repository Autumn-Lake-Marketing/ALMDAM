import { corsPreflight, withCors } from "@/lib/ai-http";
import { originFromHeaders, protectedResourceMetadata } from "@/lib/ai-oauth-rules";

export const dynamic = "force-dynamic";

/**
 * RFC 9728 metadata for ALMDAM's MCP endpoint. Served at /.well-known/oauth-protected-resource
 * and at the path-suffixed form (/.well-known/oauth-protected-resource/api/mcp) some AI apps ask for.
 * Public in proxy.ts. Static facts only; no secrets.
 */
export function GET(request: Request) {
  return withCors(
    Response.json(protectedResourceMetadata(originFromHeaders(request.headers)), {
      headers: { "Cache-Control": "public, max-age=300" },
    }),
  );
}

export function OPTIONS() {
  return corsPreflight();
}
