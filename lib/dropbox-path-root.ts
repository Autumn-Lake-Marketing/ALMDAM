/** `root_info` from Dropbox `users/get_current_account`. Ids only — no tokens. */

export type DropboxRootInfo = {
  root_namespace_id?: string | null;
  home_namespace_id?: string | null;
};

function namespaceId(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * `Dropbox-API-Path-Root` header value.
 * Team accounts (root namespace differs from the member home) get
 * `{".tag":"root","root":"<root_namespace_id>"}`.
 * Personal accounts, and responses with no usable `root_info`, return null
 * so the caller sends no header.
 */
export function buildPathRootHeader(rootInfo: DropboxRootInfo | null | undefined): string | null {
  const root = namespaceId(rootInfo?.root_namespace_id);
  const home = namespaceId(rootInfo?.home_namespace_id);
  if (!root || !home || root === home) return null;
  return JSON.stringify({ ".tag": "root", root });
}
