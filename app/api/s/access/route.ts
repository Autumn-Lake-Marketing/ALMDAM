import { postSharePassword } from "@/lib/share-access";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return postSharePassword(request, "library");
}
