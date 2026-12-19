import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../extension/", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

test("manifest 的品牌名和图标尺寸一致", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.match(manifest.name, /^拿客声译/);
  assert.equal(manifest.short_name, "拿客声译");
  for (const size of [16, 48, 128]) {
    const path = manifest.icons[size];
    assert.equal(manifest.action.default_icon[size], path);
    const png = read(path);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});

test("侧栏和欢迎页共享本地品牌资源", () => {
  const css = read("styles/brand.css").toString();
  assert.match(css, /knock-voice\.svg/);
  const svg = read("icons/knock-voice.svg").toString();
  assert.match(svg, /viewBox="0 0 128 128"/);
  assert.doesNotMatch(svg, /<image|href=/);
  for (const path of ["sidepanel/sidepanel.html", "welcome/welcome.html"]) {
    const html = read(path).toString();
    assert.match(html, /<title>拿客声译/);
    assert.match(html, /styles\/brand\.css/);
    assert.match(html, /class="brand-name">拿客声译/);
    assert.match(html, /class="brand-mark" aria-hidden="true"/);
  }
});
