import assert from "node:assert/strict";
import test from "node:test";
import { fitFontSize, textWidthEm } from "./brand-template-metrics";
import {
  BUSINESS_CARD,
  buildTemplate,
  ENVELOPE,
  envelopeAddress,
  layoutContactLines,
  LETTERHEAD,
  NAME_TAG,
  pickPages,
  placeLogo,
  printedWebsite,
  safeSrc,
  signaturePlainText,
  templateDocument,
  type TemplateInput,
} from "./brand-template-html";
import { EMPTY_PERSON } from "./brand-template-rules";

const ART = {
  tagline: "/brand/templates/keep-good-going.svg",
  taglineVertical: "/brand/templates/keep-good-going-vertical.svg",
  taglineEmail: "https://assets.autumnlakemarketing.com/brand/templates/keep-good-going-email.png",
  awards: "https://assets.autumnlakemarketing.com/brand/templates/signature-awards.png",
  taglineSand: "/brand/templates/keep-good-going-sand.svg",
  alhHorizontal: "/brand/templates/alh-horizontal.svg",
  leaves: "/brand/templates/card-leaves.svg",
  envelopeTree: "/brand/templates/envelope-tree.svg",
};

const FACILITY = {
  displayName: "Arlington West",
  street: "3939 Penhurst Avenue",
  city: "Baltimore",
  state: "MD",
  zip: "21215",
  website: "www.autumnlakearlingtonwest.com",
  mainPhone: null,
  fax: null,
};

const LOGO = {
  src: "data:image/png;base64,iVBORw0KGgo=",
  width: 1000,
  height: 400,
  crop: { x: 50, y: 40, width: 900, height: 300 },
  alt: "Autumn Lake Healthcare Arlington West",
  email: { src: "https://res.cloudinary.com/demo/image/upload/s--abc--/e_trim/logo.png", width: 128, height: 98 },
};

function input(patch: Partial<TemplateInput>): TemplateInput {
  return { item: "letterhead", facility: FACILITY, logo: LOGO, person: EMPTY_PERSON, photo: null, art: ART, ...patch };
}

test("letterhead prints the address, website, and logo where the PDFs do", () => {
  const built = buildTemplate(input({}));
  assert.equal(built.kind, "print");
  if (built.kind !== "print") return;
  assert.equal(built.widthPt, 612);
  assert.equal(built.heightPt, 792);
  assert.match(built.svg, />3939 PENHURST AVENUE</);
  assert.match(built.svg, />BALTIMORE, MD 21215</);
  assert.match(built.svg, /<text transform="translate\(574\.6161 702\.9483\) rotate\(-90\)"[^>]*>WWW\.AUTUMNLAKEARLINGTONWEST\.COM</);
  assert.match(built.svg, /letter-spacing:1\.2px/);
  // The inked part of the logo (3:1) is 213.8 pt wide at (36.7, 37.4).
  assert.match(built.svg, /<svg x="36\.7" y="37\.4" width="213\.8" height="71\.267" viewBox="50 40 900 300"/);
  assert.ok(!/PHONE|FAX/i.test(built.svg));
});

test("letterhead without an address or logo still draws, with a placeholder", () => {
  const built = buildTemplate(input({ facility: { ...FACILITY, street: null, city: null, state: null, zip: null, website: null }, logo: null }));
  assert.equal(built.kind, "print");
  if (built.kind !== "print") return;
  assert.match(built.svg, /Logo not found in Branding/);
  assert.ok(!built.svg.includes("PENHURST"));
});

test("user text is escaped everywhere", () => {
  const person = { ...EMPTY_PERSON, name: `<script>alert("x")</script>`, title: "R&D <b>" };
  const tag = buildTemplate(input({ item: "name-tag", person }));
  assert.ok(tag.kind === "print" && !tag.svg.includes("<script>") && tag.svg.includes("&lt;SCRIPT&gt;") === false);
  assert.ok(tag.kind === "print" && tag.svg.includes("&lt;script&gt;"));
  const sig = buildTemplate(input({ item: "email-signature", person: { ...person, email: `a"b@x.com` } }));
  assert.ok(sig.kind === "email" && !sig.html.includes("<script>") && sig.html.includes("R&amp;D &lt;B&gt;"));
  assert.ok(sig.kind === "email" && sig.html.includes("mailto:a&quot;b@x.com"));
});

test("only data:, https:, and same-site sources reach the markup", () => {
  assert.equal(safeSrc("javascript:alert(1)"), "");
  assert.equal(safeSrc("http://example.com/x.png"), "");
  assert.equal(safeSrc("//evil.example/x.png"), "");
  assert.equal(safeSrc("data:text/html;base64,PGI+"), "");
  assert.equal(safeSrc("/brand/templates/keep-good-going.svg"), "/brand/templates/keep-good-going.svg");
  const built = buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: "Jane" }, photo: "javascript:alert(1)" }));
  assert.ok(built.kind === "print" && !built.svg.includes("javascript:"));
});

test("name tag shrinks a long name to fit before the tagline", () => {
  const short = buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: "Marta Sampson", title: "Chief Operating Officer" } }));
  assert.ok(short.kind === "print" && short.svg.includes(`font-size="26.09" font-weight="600"`));
  assert.ok(short.kind === "print" && !short.svg.includes("textLength"));
  const long = "Bartholomew Fitzgerald";
  const size = fitFontSize(long, { weight: 600, max: NAME_TAG.name.size, min: NAME_TAG.name.min, maxWidth: NAME_TAG.textRight - NAME_TAG.name.x });
  assert.ok(size < 26.09 && size > NAME_TAG.name.min);
  assert.ok(textWidthEm(long, 600) * size <= NAME_TAG.textRight - NAME_TAG.name.x);
  const built = buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: long } }));
  assert.ok(built.kind === "print" && built.svg.includes(`font-size="${size}"`) && !built.svg.includes("textLength"));
  // Too long even at the smallest size: squeezed to the line instead of running into the tagline.
  const huge = buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: "Bartholomew Montgomery-Fitzgerald Jr." } }));
  assert.ok(huge.kind === "print" && huge.svg.includes(`textLength="200.66" lengthAdjust="spacingAndGlyphs"`));
});

test("name tag photo is clipped into its frame and narrows the logo box", () => {
  const photo = "data:image/jpeg;base64,/9j/4AAQ";
  const built = buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: "Jane" }, photo }));
  assert.ok(built.kind === "print" && built.svg.includes('clip-path="url(#nt-photo)"'));
  assert.ok(built.kind === "print" && built.svg.includes(photo));
});

test("email signature is a table with inline styles and hosted images only", () => {
  const built = buildTemplate(input({ item: "email-signature", person: { ...EMPTY_PERSON, name: "Marta Sampson", title: "Chief Operating Officer", phone: "609-555-0143", email: "msampleton@example.com" } }));
  assert.equal(built.kind, "email");
  if (built.kind !== "email") return;
  assert.ok(built.html.startsWith("<table"));
  assert.ok(!built.html.includes("<style"));
  assert.ok(!built.html.includes("class="));
  assert.match(built.html, /CHIEF OPERATING OFFICER/);
  assert.match(built.html, /P: 609-555-0143/);
  assert.match(built.html, /href="mailto:msampleton@example\.com"/);
  assert.match(built.html, /src="https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/s--abc--\/e_trim\/logo\.png" width="128" height="98"/);
  assert.match(built.html, /signature-awards\.png/);
  const plain = buildTemplate(input({ item: "email-signature", person: { ...EMPTY_PERSON, name: "Jane" }, options: { awards: false } }));
  assert.ok(plain.kind === "email" && !plain.html.includes("signature-awards") && !plain.html.includes("P: "));
});

test("documents carry the page size for Chromium", () => {
  const letter = templateDocument(buildTemplate(input({})), "");
  assert.match(letter, /@page\{size:612pt 792pt;margin:0\}/);
  const tag = templateDocument(buildTemplate(input({ item: "name-tag", person: { ...EMPTY_PERSON, name: "Jane" } })), "");
  assert.match(tag, /@page\{size:270pt 162pt;margin:0\}/);
});

test("helpers", () => {
  assert.equal(printedWebsite("https://autumnlakeunion.com/"), "AUTUMNLAKEUNION.COM");
  const placed = placeLogo({ width: 100, height: 100, crop: null }, { maxWidth: LETTERHEAD.logo.maxWidth, maxHeight: LETTERHEAD.logo.maxHeight });
  assert.equal(placed.height, 78);
  assert.equal(placed.width, 78);
  assert.equal(signaturePlainText({ ...EMPTY_PERSON, name: "Jane Doe", email: "jdoe@autumnhc.net" }, "Autumn Lake Healthcare"), "Jane Doe\nAutumn Lake Healthcare\nE: jdoe@autumnhc.net\nKeep good going.");
});

// ---- Business card and envelope ----------------------------------------------------------------

const CARD_PERSON = {
  ...EMPTY_PERSON,
  name: "Marta Sampson",
  title: "Chief Operating Officer",
  phone: "732-555-5555",
  office: "732-555-0144",
  fax: "732-555-5555",
  email: "msampleton@example.com",
  website: "www.autumnlakehealthcare.com",
};

test("business card front follows Corporate_BC_Example: two columns of P. O. / F. E., website, tagline", () => {
  const built = buildTemplate(input({ item: "business-card", person: CARD_PERSON }));
  assert.equal(built.kind, "print");
  if (built.kind !== "print") return;
  assert.equal(built.widthPt, 252);
  assert.equal(built.heightPt, 144);
  assert.deepEqual(built.pages.map((p) => p.id), ["front", "back"]);
  const front = built.pages[0].svg;
  assert.match(front, /<text x="40\.461" y="63\.093"[^>]*font-size="15" font-weight="600" fill="#7a1520"[^>]*>Marta Sampson</);
  assert.match(front, /font-size="6" font-weight="500"[^>]*letter-spacing:0\.99px[^>]*>CHIEF OPERATING OFFICER</);
  assert.match(front, /<text x="40\.461" y="94\.217"[^>]*>P\. 732-555-5555</);
  assert.match(front, /<text x="40\.461" y="103\.217"[^>]*>O\. 732-555-0144</);
  assert.match(front, /<text x="101\.106" y="94\.217"[^>]*>F\. 732-555-5555</);
  assert.match(front, /<text x="101\.106" y="103\.217"[^>]*>E\. msampleton@example\.com</);
  assert.match(front, /fill="#f36329"[^>]*letter-spacing:0\.7px[^>]*>WWW\.AUTUMNLAKEHEALTHCARE\.COM</);
  assert.match(front, /translate\(217\.57 133\.68\) rotate\(-90\)/);
  assert.match(front, /alh-horizontal\.svg/);
  // White front, bleed included, as on the designer PDFs.
  assert.match(front, /<rect x="-9" y="-9" width="270" height="162" fill="#ffffff"\/>/);
  assert.doesNotMatch(front, /#f2f2e5/);
  const back = built.pages[1].svg;
  assert.match(back, /fill="#7a1520"/);
  assert.match(back, /card-leaves\.svg/);
  assert.match(back, /viewBox="50 40 900 300"/);
});

test("business card hides blank lines and closes the columns up", () => {
  const onlyCellAndEmail = layoutContactLines({ phone: "732-555-5555", office: "", fax: "", email: "jdoe@autumnhc.net" });
  assert.deepEqual(
    onlyCellAndEmail.lines.map((l) => [l.key, l.x, l.baseline]),
    [
      ["phone", 40.4612, 94.217],
      ["email", 101.1057, 94.217],
    ],
  );
  // No P. or O.: the right column moves left.
  const emailOnly = layoutContactLines({ phone: "", office: "", fax: "", email: "jdoe@autumnhc.net" });
  assert.deepEqual(emailOnly.lines.map((l) => [l.key, l.x]), [["email", 40.4612]]);
  const built = buildTemplate(input({ item: "business-card", person: { ...EMPTY_PERSON, name: "Jane", title: "RN", email: "j@autumnhc.net" } }));
  assert.ok(built.kind === "print" && !/>[POF]\. /.test(built.pages[0].svg));
  assert.ok(built.kind === "print" && !built.pages[0].svg.includes("WWW."));
});

test("a long email stacks the lines in one column instead of running into the tagline", () => {
  const layout = layoutContactLines({ phone: "609-555-0142", office: "609-555-0100", fax: "", email: "bartholomew.fitzgerald-hayes@example.com" });
  assert.deepEqual(layout.lines.map((l) => l.key), ["phone", "office", "email"]);
  assert.ok(layout.lines.every((l) => l.x === 40.4612));
  assert.deepEqual(layout.lines.map((l) => l.baseline), [94.217, 103.217, 112.217]);
  // Four lines start higher so the last clears the website.
  const four = layoutContactLines({ phone: "1", office: "2", fax: "3", email: "bartholomew.fitzgerald-hayes@example.com" });
  assert.equal(four.lines[0].baseline, 87.467);
  assert.ok(four.lines[3].baseline < BUSINESS_CARD.website.baseline - 8);
  for (const line of four.lines) {
    assert.ok(textWidthEm(line.text, 400, four.tracking / four.size) * four.size <= BUSINESS_CARD.textRight - line.x + 0.5);
  }
});

test("placeholders show only in the preview, never in the download", () => {
  const person = { ...EMPTY_PERSON, name: "Jane", title: "RN", phone: "732-555-0100", email: "j@autumnhc.net" };
  const preview = buildTemplate(input({ item: "business-card", person, options: { placeholders: true } }));
  assert.ok(preview.kind === "print" && preview.pages[0].svg.includes(">O. placeholder<") && preview.pages[0].svg.includes(">F. placeholder<"));
  const download = buildTemplate(input({ item: "business-card", person }));
  assert.ok(download.kind === "print" && !download.pages[0].svg.includes("placeholder"));
});

test("print PDF adds 0.125 in bleed and crop marks on a 21 pt margin", () => {
  const built = buildTemplate(input({ item: "business-card", person: CARD_PERSON, options: { marks: true } }));
  assert.ok(built.kind === "print");
  if (built.kind !== "print") return;
  assert.equal(built.widthPt, 294);
  assert.equal(built.heightPt, 186);
  assert.deepEqual(built.boxes, { trimInset: 21, bleedInset: 12 });
  for (const p of built.pages) {
    assert.match(p.svg, /viewBox="-21 -21 294 186"/);
    assert.match(p.svg, new RegExp(`<clipPath id="bc-${p.id}-bleed"><rect x="-9" y="-9" width="270" height="162"/>`));
    assert.match(p.svg, /M -21 0 H -6 M 258 0 H 273 M -21 144 H -6 M 258 144 H 273 M 0 -21 V -6 M 252 -21 V -6 M 0 150 V 165 M 252 150 V 165/);
    assert.match(p.svg, /stroke="#000000" stroke-width="0\.25"/);
  }
  const doc = templateDocument(built, "");
  assert.match(doc, /@page\{size:294pt 186pt;margin:0\}/);
  assert.equal((doc.match(/class="sheet"/g) ?? []).length, 2);
  const front = pickPages(built, ["back"]);
  assert.ok(front.kind === "print" && front.pages.length === 1 && front.pages[0].id === "back" && front.svg === front.pages[0].svg);
});

test("envelope: return address under the logo, sand with the tree or orange with the tagline", () => {
  const sand = buildTemplate(input({ item: "envelope" }));
  assert.ok(sand.kind === "print");
  if (sand.kind !== "print") return;
  assert.equal(sand.widthPt, 684);
  assert.equal(sand.heightPt, 297);
  assert.match(sand.svg, /fill="#f0efe5"/);
  // Logo 3:1 at 156 × 52 (height-limited), address 19 pt below it.
  assert.match(sand.svg, /<svg x="36\.4" y="36" width="156" height="52"/);
  assert.match(sand.svg, /<text x="36\.03" y="107"[^>]*font-size="7" font-weight="400" fill="#f47734"[^>]*letter-spacing:1\.015px[^>]*>3939 PENHURST AVENUE, BALTIMORE, MD 21215</);
  assert.match(sand.svg, /envelope-tree\.svg/);
  assert.ok(!sand.svg.includes("keep-good-going-sand"));
  const orange = buildTemplate(input({ item: "envelope", options: { envelopeStyle: "orange" } }));
  assert.ok(orange.kind === "print" && orange.svg.includes(`fill="${ENVELOPE.orange}"`) && orange.svg.includes("keep-good-going-sand.svg"));
  assert.ok(orange.kind === "print" && !orange.svg.includes("envelope-tree"));
  // Corporate keeps the address on the designer's envelope.
  const corporate = buildTemplate(input({ item: "envelope", facility: null }));
  assert.ok(corporate.kind === "print" && corporate.svg.includes(">4201 ROUTE 9, HOWELL, NJ 07731<"));
  assert.equal(envelopeAddress({ street: null, city: "Linwood", state: "NJ", zip: "08221" }), "LINWOOD, NJ 08221");
});
