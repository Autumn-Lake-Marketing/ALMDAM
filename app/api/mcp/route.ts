import { after } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateAiToken } from "@/lib/ai-access";
import { corsPreflight, withCors } from "@/lib/ai-http";
import { originFromHeaders, wwwAuthenticate } from "@/lib/ai-oauth-rules";
import { aiFailureHeaders } from "@/lib/ai-pause-rules";
import { scopeString } from "@/lib/ai-levels";
import { parseBearer } from "@/lib/ai-tokens";
import { getFeatureFlags } from "@/lib/feature-flags";
import { getToolSwitches } from "@/lib/ai-tool-switches";
import { allToolSpecs } from "@/lib/mcp-catalog";
import { buildMcpServer } from "@/lib/mcp-server";
import { attachToolGate, type ToolContext } from "@/lib/mcp-tools";
import { mediaDelivery } from "@/lib/media-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// finish_upload streams originals up to 512 MB back from storage to check them, like POST /api/upload.
export const maxDuration = 300;

/**
 * ALMDAM's MCP endpoint (Streamable HTTP, stateless, JSON responses).
 *
 * Public in proxy.ts because AI apps send `Authorization: Bearer <token>`, not the staff cookie.
 * Every request authenticates again (`authenticateAiToken`): the AI connector switch must be on,
 * the connection live, the person active and not a guest, and the levels are cut to their role
 * and the admin limits right now. Only a dead connection (missing, unknown, revoked, or expired
 * token, or a deactivated account) gets 401 with `WWW-Authenticate` pointing at
 * /.well-known/oauth-protected-resource, which is how AI apps start the OAuth flow again. While AI
 * apps are off the answer is 503 with Retry-After and no `WWW-Authenticate` (paused: apps keep their
 * sign-in), and a person whose role has no AI level right now gets 403 with no `WWW-Authenticate`
 * (lib/ai-pause-rules.ts).
 *
 * Each POST gets a fresh server holding only the tools this person may use right now (level,
 * role, feature switches, and the per-tool switches for their role and this connection, all read
 * again here); a call to any other tool gets a plain reason. There are no
 * sessions and no server-sent stream, so GET and DELETE answer 405 after the token check.
 */
async function handle(request: Request): Promise<Response> {
  const startedAt = Date.now();
  const origin = originFromHeaders(request.headers);
  const auth = await authenticateAiToken(parseBearer(request.headers.get("authorization")));
  if (!auth.ok) {
    const headers = aiFailureHeaders(auth, () => wwwAuthenticate(origin, { code: "invalid_token", description: auth.message }));
    return withCors(
      Response.json({ jsonrpc: "2.0", error: { code: -32001, message: auth.message }, id: null }, { status: auth.status, headers }),
    );
  }

  if (request.method !== "POST") {
    return withCors(
      Response.json(
        { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. ALMDAM's MCP endpoint is stateless: send POST." }, id: null },
        { status: 405, headers: { Allow: "POST, OPTIONS", "Cache-Control": "no-store" } },
      ),
    );
  }

  const principal = auth.principal;
  const [flags, switches] = await Promise.all([getFeatureFlags(), getToolSwitches(principal.role, principal.connectionId)]);
  const media = (await mediaDelivery()).withOrigin(origin);
  const ctx: ToolContext = { principal, origin, flags, switches, media, startedAt };
  const server = buildMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  attachToolGate(transport, ctx, allToolSpecs());
  const response = await transport.handleRequest(request, {
    authInfo: {
      token: "",
      clientId: principal.clientId ?? principal.connectionId,
      scopes: scopeString(principal.levels).split(" "),
      extra: { connectionId: principal.connectionId },
    },
  });
  after(async () => {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  });
  response.headers.set("Cache-Control", "no-store");
  return withCors(response);
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;

export function OPTIONS() {
  return corsPreflight();
}
