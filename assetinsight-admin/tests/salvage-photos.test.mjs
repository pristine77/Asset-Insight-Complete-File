import assert from "node:assert/strict";
import test from "node:test";
import { salvagePhotos, salvagePhotoPage } from "../lib/salvagePhotos.ts";

const meta = [{ label: "Report Type", value: "Salvage" }];
const original = n => `https://photos.example.test/upload/${n}.jpg?sig=signed%2F${n}`;

test("only the Salvage report type or saved enrichment enables the dedicated gallery", () => {
  const data = { image_urls: [original(1)] };
  assert.equal(salvagePhotos(data, meta, false).length, 1);
  assert.equal(salvagePhotos(data, [], true).length, 1);
  for (const field of [{ label: "Title", value: "Salvage" }, { label: "Report Type", value: "Asset" },
    { label: "Report Type", value: "Lot Listing" }, { label: "Report Type", value: "Real Estate" }]) {
    assert.deepEqual(salvagePhotos(data, [field], false), []);
  }
  assert.deepEqual(salvagePhotos({}, meta, false), []);
  assert.deepEqual(salvagePhotos({ image_urls: null, additional_unit_photos: [null, true, {}] }, meta, true), []);
});

test("all 500 positions span primary and additional units in saved order without mutating the raw preview", () => {
  const urls = Array.from({ length: 500 }, (_, i) => original(i + 1));
  const data = { image_urls: urls.slice(0, 241), additional_unit_photos: [
    { unit: 2, image_urls: urls.slice(241, 498) },
    { unit: 4, image_urls: urls.slice(498) },
  ] };
  const saved = structuredClone(data);
  const photos = salvagePhotos(data, meta, false);
  const first = salvagePhotoPage(photos, 1);
  assert.equal(first.pages, 42);
  assert.equal(first.items.length, 12);
  const pages = Array.from({ length: first.pages }, (_, i) => salvagePhotoPage(photos, i + 1));
  assert.ok(pages.every(page => page.items.length <= 12));
  assert.deepEqual(pages.flatMap(page => page.items.map(photo => photo.url)), urls);
  assert.deepEqual(photos[241], { url: original(242), unit: 2, number: 242 });
  assert.deepEqual(pages.at(-1).items.at(-1), { url: original(500), unit: 4, number: 500 });
  assert.equal(salvagePhotoPage(photos, 50).current, 42);
  assert.equal(salvagePhotoPage(photos, 0).current, 1);
  assert.deepEqual(data, saved);
});

test("duplicate images and unsupported originals preserve numbering without creating unsafe links", () => {
  const data = { image_urls: [original(1), { url: original(1) }, null, "javascript:alert(1)", "https://", "data:text/html,x", "https://user:pass@host.invalid/"],
    additional_unit_photos: [{ unit: 5, image_urls: [original(8)] }] };
  const photos = salvagePhotos(data, meta, true);
  assert.deepEqual(photos.map(p => p.url), [original(1), original(1), null, null, null, null, null, original(8)]);
  assert.deepEqual(photos.at(-1), { unit: 5, number: 8, url: original(8) });
  assert.equal(salvagePhotoPage(photos, 1).pages, 1);
});

test("additional units alone start at global position one and keep their assigned unit", () => {
  const data = { additional_unit_photos: [{ unit: 3, image_urls: [original(1)] }] };
  assert.deepEqual(salvagePhotos(data, meta, false), [{ unit: 3, number: 1, url: original(1) }]);
});
