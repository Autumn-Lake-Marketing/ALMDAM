import { corsPreflight, withCors } from "@/lib/ai-http";
import { authorizationServerMetadata, originFromHeaders } from "@/lib/ai-oauth-rules";

export const dynamic = "force-dynamic";

/**
 * RFC 8414 authorization-server metadata: where AI apps register, send people to approve
 * (/connect), and swap codes for tokens. Also answers the path-suffixed form some apps ask for.
 * Public in proxy.ts. Static facts only; no secrets.
 */
export function GET(request: Request) {
  return withCors(
    Response.json(authorizationServerMetadata(originFromHeaders(request.headers)), {
      headers: { "Cache-Control": "public, max-age=300" },
    }),
  );
}

export function OPTIONS() {
  return corsPreflight();
}
