import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { createServer } from "vite";

test("direct recipe API signs both routes and never falls back to a browser session", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  t.after(() => vite.close());
  const { importRecipeAutomationCredential, submitDirectRecipeRun, getDirectRecipeRun } =
    await vite.ssrLoadModule("/src/directRecipeApi.ts");
  const { setSessionExpiresAt } = await vite.ssrLoadModule("/src/api.ts");
  setSessionExpiresAt("2000-01-01T00:00:00Z");

  const keyId = "poundcake-control-plane:recipe-automation-inventory";
  const secret = "test-signing-secret";
  const file = new File([JSON.stringify({ hmac_key_id: keyId, hmac_secret: secret })], "key.json");
  const credential = await importRecipeAutomationCredential(file);
  assert.equal(credential.key.extractable, false);
  await assert.rejects(importRecipeAutomationCredential(new File([secret], "invalid.json")), {
    message: "Choose a valid exported recipe automation credential.",
  });

  const path = "/api/v1/recipes/27/runs";
  const runPath = `${path}/41`;
  const inputs = '{"city":"Montréal","confirm":false,"revision":9007199254740993}';
  const key = "inventory-007";
  const receipt = { order_id: 41, recipe_id: 27, req_id: "req-41", status_url: runPath };
  const status = {
    ...receipt, state: "queued", submitted_at: "2026-12-18T00:00:00Z",
    updated_at: "2026-12-18T00:00:00Z", finished_at: null, error_code: null,
  };
  const calls = [];
  const nonces = new Set();
  let statusCode = 200;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const { credentials, redirect, cache, body, method, headers } = request;
    calls.push([method, url]);
    assert.equal(credentials, "omit");
    assert.equal(redirect, "error");
    assert.equal(cache, "no-store");
    assert.equal(headers.Cookie, undefined);
    assert.equal(headers["X-PoundCake-Internal-Key-ID"], keyId);
    const nonce = headers["X-PoundCake-Nonce"];
    assert.ok(nonce);
    assert.ok(!nonces.has(nonce));
    nonces.add(nonce);
    const digest = createHash("sha256").update(body ?? "").digest("hex");
    const fields = [headers["X-PoundCake-Timestamp"], method, url, digest, nonce];
    if (method === "POST") {
      assert.equal(url, path);
      assert.equal(body, `{"inputs":${inputs}}`);
      assert.equal(headers["Content-Type"], "application/json");
      assert.equal(headers["Idempotency-Key"], key);
      fields.push(`Idempotency-Key:${key}`);
    } else {
      assert.equal(url, runPath);
      assert.equal(body, undefined);
      assert.equal(headers["Idempotency-Key"], undefined);
    }
    const signature = createHmac("sha256", secret).update(fields.join("\n")).digest("hex");
    assert.equal(headers.Authorization, `HMAC ${keyId}:${signature}`);
    if (method === "POST") return Response.json(receipt, { status: 202 });
    if (statusCode !== 200) return Response.json({ detail: "Request denied" }, { status: statusCode });
    return Response.json(status);
  });

  await assert.rejects(submitDirectRecipeRun(credential, 27, "[]", key), /must be a JSON object/);
  await assert.rejects(submitDirectRecipeRun(credential, 27, inputs, "invalid\n"), /ASCII/);
  assert.deepEqual(await submitDirectRecipeRun(credential, 27, inputs, key), receipt);
  assert.deepEqual(await submitDirectRecipeRun(credential, 27, inputs, key), receipt);
  assert.deepEqual(await getDirectRecipeRun(credential, 27, 41), status);
  for (statusCode of [401, 403, 404]) {
    await assert.rejects(getDirectRecipeRun(credential, 27, 41), { message: "Request denied", status: statusCode });
  }
  assert.deepEqual(calls, [
    ["POST", path], ["POST", path], ["GET", runPath], ["GET", runPath], ["GET", runPath], ["GET", runPath],
  ]);
});
