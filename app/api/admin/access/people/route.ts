import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { listPeopleAccessPage } from "@/lib/access-grants";
import { peopleWithCreatorMatches } from "@/lib/display-names";
import { screenWindowFrom } from "@/lib/screen-batches-rules";

export const runtime = "nodejs";

/**
 * The next screen of Admin → Access (`q`, `show=changed`, `offset`, `limit`): the same people and
 * columns the page draws. Admins only.
 */
export async function GET(request: Request) {
  const user = await requireRole("admin");
  if (user instanceof NextResponse) return user;
  const url = new URL(request.url);
  const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
  const [page, matches] = await Promise.all([
    listPeopleAccessPage({
      q: (url.searchParams.get("q") ?? "").slice(0, 200),
      changedOnly: url.searchParams.get("show") === "changed",
      ...window,
    }),
    peopleWithCreatorMatches(),
  ]);
  return NextResponse.json(
    { people: page.people.map((person) => peopleRow(person, matches)), hasMore: page.hasMore },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

function peopleRow(person: Awaited<ReturnType<typeof listPeopleAccessPage>>["people"][number], matches: Set<string>) {
  return {
    id: person.id,
    email: person.email,
    display_name: person.display_name ?? null,
    role: person.role,
    active: person.active,
    changes: person.changes,
    creatorMatch: matches.has(person.id),
  };
}
