import assert from "node:assert/strict";
import test from "node:test";
import { isGalleryShareAssetEligible, shareDownloadActions } from "./share-gallery";

test("share cards keep one download and list the rest as options", () => {
  const downloads = [
    { name: "Web large", href: "/a?preset=web-large" },
    { name: "Social square", href: "/a?preset=social-square" },
    { name: "Email / small", href: "/a?preset=email-small" },
  ];
  const split = shareDownloadActions(downloads);
  assert.equal(split.primary?.name, "Web large");
  assert.deepEqual(
    split.extras.map((item) => item.name),
    ["Social square", "Email / small"],
  );
  assert.equal(shareDownloadActions([downloads[0]]).extras.length, 0);
  assert.equal(shareDownloadActions([]).primary, null);
});

test("gallery links carry approved, unexpired files only", () => {
  const cases: { status: string; expired_at?: string | null; ok: boolean }[] = [
    { status: "approved", ok: true },
    { status: "approved", expired_at: null, ok: true },
    { status: "approved", expired_at: "2026-10-01T00:00:00Z", ok: false },
    { status: "pending", ok: false },
    { status: "rejected", ok: false },
    { status: "restricted", ok: false },
    { status: "archived", ok: false },
    { status: "", ok: false },
  ];
  for (const c of cases) {
    assert.equal(isGalleryShareAssetEligible(c), c.ok, `${c.status} ${c.expired_at ?? ""}`);
  }
});
