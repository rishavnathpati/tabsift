import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBatchUserContent,
  buildLinkClassificationInfo,
  extractBatchCategories
} from "../classification.js";

test("builds separate content signatures for different pages on one website", () => {
  const bike = buildLinkClassificationInfo({
    url: "https://reviews.example/cycling/best-bikes?private=secret#comments",
    title: "(12) Best Bikes | 2026 guide\n"
  });
  const laptop = buildLinkClassificationInfo({
    url: "https://reviews.example/computers/best-laptops?private=secret",
    title: "Best Laptops | tested"
  });

  assert.equal(bike.path, "/cycling/best-bikes");
  assert.notEqual(bike.cacheKey, laptop.cacheKey);
});

test("omits URL queries and fragments from the AI payload", () => {
  const info = buildLinkClassificationInfo({
    url: "https://reviews.example/cycling/bikes?private=secret#comments",
    title: "Trail bike guide"
  });
  const prompt = buildBatchUserContent([info], ["shopping", "other"]);

  assert.equal(prompt.includes("private"), false);
  assert.equal(prompt.includes("secret"), false);
  assert.equal(prompt.includes("comments"), false);
});

test("maps compact numeric AI responses back to content signatures", () => {
  const links = [
    buildLinkClassificationInfo({ url: "https://one.example/bikes", title: "Bike guide" }),
    buildLinkClassificationInfo({ url: "https://two.example/laptops", title: "Laptop guide" })
  ];
  const result = extractBatchCategories(
    '{"0":"shopping","1":"work","0oops":"other"}',
    links,
    ["shopping", "work", "other"]
  );

  assert.equal(result.get(links[0].cacheKey), "shopping");
  assert.equal(result.get(links[1].cacheKey), "work");
  assert.equal(result.size, 2);
});

test("rejects non-http links", () => {
  assert.equal(buildLinkClassificationInfo({ url: "chrome://extensions" }), null);
});
