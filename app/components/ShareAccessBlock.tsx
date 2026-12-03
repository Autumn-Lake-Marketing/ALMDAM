import { signOut } from "@/app/login/actions";
import { LinkAccessGate } from "@/app/components/LinkAccessGate";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import { SHARE_FORBIDDEN_MESSAGE, SHARE_UNAVAILABLE_MESSAGE } from "@/lib/share-access-rules";

export function ShareAccessBlock({
  decision,
  token,
  endpoint,
  title,
}: {
  decision: "unavailable" | "need_password" | "forbidden_user";
  token: string;
  endpoint: string;
  title: string;
}) {
  if (decision === "unavailable") {
    return <PublicMessage>{SHARE_UNAVAILABLE_MESSAGE}</PublicMessage>;
  }
  if (decision === "need_password") {
    return (
      <PublicShell width="max-w-lg">
        <div className="space-y-6">
          <h1 className="page-title">{title}</h1>
          <LinkAccessGate token={token} mode="password" endpoint={endpoint} />
        </div>
      </PublicShell>
    );
  }
  return (
    <PublicShell width="max-w-lg">
      <div className="card space-y-4 px-6 py-12 text-center">
        <p className="text-base font-medium text-ink">{SHARE_FORBIDDEN_MESSAGE}</p>
        <form action={signOut} data-leave-guard>
          <button type="submit" className="btn btn-secondary">
            Sign out
          </button>
        </form>
      </div>
    </PublicShell>
  );
}
