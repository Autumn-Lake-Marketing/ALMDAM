import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { getCoreKit } from "@/lib/core-kits";
import { coreBrandHref } from "@/lib/core-layout";

/** Older links open the brand page, with that kit's layout selected for Corporate. */
export default async function CoreKitDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("viewer");
  if (user instanceof Response) return null;
  const { id } = await params;
  const sp = await searchParams;
  const kit = await getCoreKit(id);
  if (!kit) notFound();
  const from = typeof sp.from === "string" ? sp.from : null;
  redirect(coreBrandHref(kit, { from }));
}
