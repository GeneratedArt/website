import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { enqueuePreview } from "../workers/api/src/lib/preview.ts";

// Node 24. Load the actual queue handler with a local browser binding.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== "@cloudflare/puppeteer") return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript,export default {launch:b=>b.launch()}" };
  },
});
const { default: capture } = await import("../workers/capture/src/index.ts");
hooks.deregister();

const hash = "0x" + "ab".repeat(32);
const key = "previews/ink/" + hash + ".png";
const project = {
  id: "p", artist_id: "artist", status: "approved", github_repo: "example/ink",
  release_tag: "v1", bundle_cid: "bafyfixture123",
};
async function produce(row = project, user = "artist", role = "artist") {
  const jobs = [];
  let reads = 0;
  const result = await enqueuePreview({
    DB: { prepare(sql) {
      assert.match(sql, /artist_id.*bundle_cid\s+FROM projects WHERE slug = \?/);
      return { bind(slug) {
        assert.equal(slug, "ink");
        return { first() { reads++; return row; } };
      } };
    } },
    RENDER_QUEUE: { async send(job) { jobs.push(job); } },
  }, "ink", { token_hash: hash, cid: "untrustedCID", r2_key: "other.png" }, user, role);
  assert.equal(reads, 1);
  return { result, jobs };
}

for (const [reason, row, user, status] of [
  ["unknown slug", null, "artist", 404],
  ["another owner", project, "other", 403],
  ["archived", { ...project, status: "archived" }, "artist", 409],
  ["unapproved", { ...project, status: "review" }, "artist", 409],
  ["no CID", { ...project, bundle_cid: null }, "artist", 409],
  ["invalid CID", { ...project, bundle_cid: "bafyfixture123/other" }, "artist", 409],
  ["overlong CID", { ...project, bundle_cid: "x".repeat(121) }, "artist", 409],
]) {
  test("reject " + reason + " before enqueue", async () => {
    const { result, jobs } = await produce(row, user);
    assert.equal(result.status, status);
    assert.deepEqual(jobs, []);
  });
}
test("privileged roles use the same stored release", async () => {
  for (const role of ["curator", "steward"]) {
    const { jobs } = await produce({ ...project, status: "live" }, "staff", role);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].cid, project.bundle_cid);
  }
});

async function consume(body, mode) {
  const counts = { launch: 0, close: 0, shot: 0, ack: 0, retry: 0, db: 0 };
  const writes = [];
  const errors = [];
  let signal, expire, target;
  const self = { addEventListener(name, fn) { if (name === "message") signal = fn; } };
  const context = {
    self, requestAnimationFrame: fn => fn(),
    setTimeout(fn, ms) { assert.equal(ms, 25000); expire = fn; },
  };
  const page = {
    setViewport(v) { assert.equal(v.width, 2048); },
    evaluateOnNewDocument(fn) { runInNewContext("(" + fn + ")()", context); },
    goto(url, opts) {
      target = new URL(url);
      assert.equal(opts.timeout, 30000);
      if (mode === "network") throw new Error("private-browser-detail");
      if (mode === "empty") { expire(); return null; }
      if (mode !== "timeout") signal({
        source: mode === "frame" ? {} : self,
        data: { type: mode === "unrelated" ? "other" : "ga:preview" },
      });
      expire();
      return { ok: () => mode !== "http" };
    },
    evaluate(fn, arg) { return runInNewContext("(" + fn + ")(arg)", { ...context, arg }); },
    screenshot() { counts.shot++; return new Uint8Array([42]); },
  };
  const env = {
    BROWSER: { launch() {
      counts.launch++;
      return { newPage: () => page, close() { counts.close++; } };
    } },
    ASSETS: { put(...args) { writes.push(args); } },
    DB: { prepare() { counts.db++; return { bind: () => ({ run() {} }) }; } },
    RENDERER_BASE: "https://renderer.invalid/",
  };
  const original = console.error;
  try {
    console.error = (...args) => errors.push(args);
    await capture.queue({ messages: [{
      body, ack() { counts.ack++; }, retry() { counts.retry++; },
    }] }, env, {});
  } finally { console.error = original; }
  return { counts, writes, target, errors };
}

test("producer and consumer preserve the authorized release and exact token", async () => {
  const { result, jobs } = await produce();
  assert.deepEqual(result, { ok: true, projectId: "p", key });
  assert.equal(jobs.length, 1);
  const { counts, writes, target } = await consume(jobs[0], "ready");
  assert.deepEqual(counts, { launch: 1, close: 1, shot: 1, ack: 1, retry: 0, db: 0 });
  assert.equal(target.searchParams.get("cid"), "bafyfixture123");
  assert.equal(target.searchParams.get("hash"), hash);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], key);
  assert.equal(writes[0][2].customMetadata.cid, "bafyfixture123");
  assert.equal(writes[0][2].customMetadata.hash, hash);
});

for (const mode of ["timeout", "http", "network", "empty", "frame", "unrelated", "legacy"]) {
  test("no preview published on " + mode, async () => {
    const { jobs } = await produce();
    if (mode === "legacy") delete jobs[0].cid;
    const { counts, errors, writes } = await consume(jobs[0], mode);
    const launch = mode === "legacy" ? 0 : 1;
    assert.deepEqual(counts, { launch, close: launch, shot: 0, ack: 0, retry: 1, db: 0 });
    assert.deepEqual(writes, []);
    assert.doesNotMatch(JSON.stringify(errors), /requested_by|private-browser-detail|bafyfixture123/);
  });
}
test("mint storage and edition update still run", async () => {
  const { counts, writes } = await consume({
    type: "mint", contract: "0xABC", token_id: 7, cid: project.bundle_cid, hash,
  }, "ready");
  assert.equal(writes[0][0], "captures/0xabc/7.png");
  assert.equal(counts.db, 1);
  assert.equal(counts.ack, 1);
});
