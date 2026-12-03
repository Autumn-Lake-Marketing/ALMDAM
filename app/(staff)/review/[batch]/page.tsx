import { connection } from "next/server";
import { ReviewGroupPage } from "../ReviewGroupPage";

export const metadata = { title: "Review" };

export default async function ReviewBatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ batch: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [{ batch }, sp] = await Promise.all([params, searchParams]);
  return <ReviewGroupPage mode="upload" rawKey={batch} sourceParam={sp.source} />;
}
