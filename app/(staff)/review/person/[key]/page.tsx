import { connection } from "next/server";
import { ReviewGroupPage } from "../../ReviewGroupPage";

export const metadata = { title: "Review" };

export default async function ReviewPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [{ key }, sp] = await Promise.all([params, searchParams]);
  return <ReviewGroupPage mode="person" rawKey={key} sourceParam={sp.source} />;
}
