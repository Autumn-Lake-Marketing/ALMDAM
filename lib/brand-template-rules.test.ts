import assert from "node:assert/strict";
import test from "node:test";
import {
  CORPORATE_DETAILS,
  EMPTY_PERSON,
  facilityContactDefaults,
  fileSlug,
  parseCardSide,
  parseEnvelopeStyle,
  logoColor,
  logoNeedsTint,
  parsePersonFields,
  parsePhotoDataUrl,
  pickTemplateLogo,
  rankTemplateLogos,
  sniffPhotoType,
  templateFilename,
  templateItem,
  type LogoCandidate,
} from "./brand-template-rules";

function file(filename: string, label: string, layout: string | null = null, mime = ""): LogoCandidate {
  const ext = filename.slice(filename.lastIndexOf(".") + 1);
  const type = mime || (ext === "svg" ? "image/svg+xml" : ext === "png" ? "image/png" : ext === "pdf" ? "application/pdf" : "image/jpeg");
  return { id: filename, filename, mime_type: type, label, layout, kitName: "Facility · Arlington West" };
}

const KIT = [
  file("Al_ArlingtonWest_Stacked_TwoColor.png", "Stacked · Two Color", "Stacked"),
  file("Al_ArlingtonWest_Stacked_TwoColor.svg", "Stacked · Two Color", "Stacked"),
  file("Al_ArlingtonWest_Horizontal_TwoColor.svg", "Horizontal · Two Color", "Horizontal"),
  file("Al_ArlingtonWest_Horizontal_SingleColor.png", "Horizontal · Single Color", "Horizontal"),
  file("Al_ArlingtonWest_Horizontal_SingleColor.pdf", "Horizontal · Single Color", "Horizontal"),
  file("Al_ArlingtonWest_Horizontal_Light.svg", "Horizontal · Light", "Horizontal"),
  file("Al_ArlingtonWest_Horizontal_Black.svg", "Horizontal · Black", "Horizontal"),
  file("Al_ArlingtonWest_FacebookCover.png", "Digital · Facebook cover", "Digital"),
];

test("letterhead picks the one-colour horizontal lockup, and never PDFs, light art, or social images", () => {
  const item = templateItem("letterhead")!;
  const ranked = rankTemplateLogos(KIT, item.logo).map((c) => c.filename);
  assert.equal(ranked[0], "Al_ArlingtonWest_Horizontal_SingleColor.png");
  assert.ok(!ranked.some((name) => name.endsWith(".pdf")));
  assert.ok(!ranked.includes("Al_ArlingtonWest_Horizontal_Light.svg"));
  assert.ok(!ranked.includes("Al_ArlingtonWest_FacebookCover.png"));
});

test("SVG wins over PNG when both match equally", () => {
  const item = templateItem("email-signature")!;
  assert.equal(pickTemplateLogo(KIT, item.logo)?.filename, "Al_ArlingtonWest_Stacked_TwoColor.svg");
});

test("layout comes from the file name when the row has none", () => {
  const item = templateItem("name-tag")!;
  const picked = pickTemplateLogo(
    [file("AL_SecondaryStacked.svg", "multicolor"), file("AL_Horizontal.svg", "multicolor")],
    item.logo,
  );
  assert.equal(picked?.filename, "AL_Horizontal.svg");
});

test("one-colour items tint anything that is not already the orange lockup", () => {
  const letterhead = templateItem("letterhead")!.logo;
  const signature = templateItem("email-signature")!.logo;
  assert.equal(logoNeedsTint(file("x_SingleColor.svg", "Single Color"), letterhead), false);
  assert.equal(logoNeedsTint(file("x_Orange.svg", "orange"), letterhead), false);
  assert.equal(logoNeedsTint(file("x_TwoColor.svg", "Two Color"), letterhead), true);
  assert.equal(logoNeedsTint(file("x_TwoColor.svg", "Two Color"), signature), false);
  assert.equal(logoColor(file("x_Reverse.png", "white")), "light");
});

test("person fields: required name, trimmed values, phone and email checks", () => {
  const signature = templateItem("email-signature")!;
  assert.deepEqual(parsePersonFields(signature, { name: "", title: "" }), { ok: false, error: "Enter the name." });
  const ok = parsePersonFields(signature, { name: "  Marta   Sampson ", title: "COO", phone: "(609) 555 0143", email: "msampleton@example.com" });
  assert.deepEqual(ok, { ok: true, value: { ...EMPTY_PERSON, name: "Marta Sampson", title: "COO", phone: "609-555-0143", email: "msampleton@example.com" } });
  assert.equal(parsePersonFields(signature, { name: "A", email: "nope" }).ok, false);
  const letterhead = templateItem("letterhead")!;
  assert.deepEqual(parsePersonFields(letterhead, { name: "ignored" }), { ok: true, value: EMPTY_PERSON });
  const tag = templateItem("name-tag")!;
  assert.equal(parsePersonFields(tag, { name: "x".repeat(61) }).ok, false);
});

test("business card: facility office, fax, and website start from facility details and can be changed or cleared", () => {
  const card = templateItem("business-card")!;
  const defaults = { office: "410-555-0199", fax: "", website: "www.advancedrehabautumnlake.com" };
  const base = { name: "Jane Doe", title: "Administrator", email: "jdoe@autumnhc.net", phone: "732.555.0145" };
  const filled = parsePersonFields(card, base, defaults);
  assert.deepEqual(filled, {
    ok: true,
    value: { ...EMPTY_PERSON, ...base, phone: "732-555-0145", office: "410-555-0199", website: "www.advancedrehabautumnlake.com" },
  });
  // Sent blank: the person cleared it, so it stays off the card.
  const cleared = parsePersonFields(card, { ...base, office: "", website: "https://www.Example.com/" }, defaults);
  assert.ok(cleared.ok && cleared.value.office === "" && cleared.value.website === "www.example.com");
  assert.deepEqual(parsePersonFields(card, { ...base, fax: "fax me" }, defaults), { ok: false, error: "Enter the fax like 410-555-0100." });
  assert.deepEqual(parsePersonFields(card, { ...base, office: "nope" }, defaults), { ok: false, error: "Enter the office like 410-555-0100." });
  assert.equal(parsePersonFields(card, { ...base, website: "not a site" }, defaults).ok, false);
  // Name, title, and email are required on a card; cell, office, and fax are not.
  assert.deepEqual(parsePersonFields(card, { ...base, title: "" }, defaults), { ok: false, error: "Enter the title." });
  assert.deepEqual(parsePersonFields(card, { ...base, email: " " }, defaults), { ok: false, error: "Enter the email." });
  assert.ok(parsePersonFields(card, { ...base, phone: "" }, defaults).ok);
});

test("contact defaults, envelope styles, and card sides", () => {
  assert.deepEqual(facilityContactDefaults(null), { office: "", fax: "", website: CORPORATE_DETAILS.website });
  assert.deepEqual(
    facilityContactDefaults({ ...CORPORATE_DETAILS, displayName: "Oak Manor", mainPhone: "301-555-0100", fax: null, website: null }),
    { office: "301-555-0100", fax: "", website: "" },
  );
  assert.equal(parseEnvelopeStyle("orange"), "orange");
  assert.equal(parseEnvelopeStyle("purple"), "sand");
  assert.equal(parseCardSide("back"), "back");
  assert.equal(parseCardSide("inside"), null);
  const card = templateItem("business-card")!;
  assert.ok(card.corporate && card.printMarks && card.sides?.length === 2);
  assert.equal(templateItem("envelope")!.logo.corporateArt, "horizontal");
});

test("business card back prefers the one-colour horizontal lockup, and a PNG-only sub-brand still works", () => {
  const card = templateItem("business-card")!;
  assert.equal(pickTemplateLogo(KIT, card.logo)?.filename, "Al_ArlingtonWest_Horizontal_SingleColor.png");
  const subBrand = [file("KingDavid_Logo.png", "King David", null)];
  assert.equal(pickTemplateLogo(subBrand, card.logo)?.filename, "KingDavid_Logo.png");
  assert.equal(pickTemplateLogo(subBrand, templateItem("envelope")!.logo)?.filename, "KingDavid_Logo.png");
});

test("file names", () => {
  assert.equal(fileSlug("Nella's"), "nellas");
  assert.equal(templateFilename("letterhead", "Arlington West", { name: "" }, "pdf"), "arlington-west-letterhead.pdf");
  assert.equal(templateFilename("name-tag", "Corporate", { name: "José Núñez" }, "png"), "corporate-name-tag-jose-nunez.png");
  assert.equal(templateFilename("business-card", "Oak Manor", { name: "Jane Doe" }, "png", "back"), "oak-manor-business-card-jane-doe-back.png");
  assert.equal(templateFilename("business-card", "Oak Manor", { name: "Jane Doe" }, "pdf", "print"), "oak-manor-business-card-jane-doe-print.pdf");
  assert.equal(templateFilename("envelope", "Corporate", { name: "" }, "pdf", null), "corporate-envelope.pdf");
});

test("photos are checked by their bytes, not their label", () => {
  assert.equal(sniffPhotoType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffPhotoType(Uint8Array.from([0x3c, 0x73, 0x76, 0x67])), null);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]).toString("base64");
  assert.deepEqual(parsePhotoDataUrl(`data:image/png;base64,${jpeg}`), { ok: true, value: `data:image/jpeg;base64,${jpeg}` });
  const svg = Buffer.from("<svg onload=alert(1)>").toString("base64");
  assert.equal(parsePhotoDataUrl(`data:image/svg+xml;base64,${svg}`).ok, false);
  assert.deepEqual(parsePhotoDataUrl(null), { ok: true, value: null });
});
