import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function startServer(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kpicheck-test-"));
  const port = 31000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), KPICHECK_DATA_FILE: path.join(directory, "store.json") },
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(async () => {
    child.kill();
    await rm(directory, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await fetch(`${baseUrl}/api/session`);
      return { baseUrl, directory };
    } catch {
      await delay(50);
    }
  }
  throw new Error("KPIcheck server did not start");
}

async function request(baseUrl, route, { cookie, ...options } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...options.headers,
    },
  });
  const body = await response.json();
  return { response, body, cookie: response.headers.get("set-cookie")?.split(";")[0] || cookie };
}

const post = (body) => ({ method: "POST", body: JSON.stringify(body) });

test("staff results are private and target status respects the comparison rule", async (t) => {
  const { baseUrl, directory } = await startServer(t);
  const setup = await request(baseUrl, "/api/setup", post({ username: "admin", password: "admin-password-123" }));
  assert.equal(setup.response.status, 201);

  const kpi = await request(baseUrl, "/api/kpis", {
    ...post({ name: "Response time", target: 5, unit: "minutes", comparison: "lte" }),
    cookie: setup.cookie,
  });
  assert.equal(kpi.response.status, 201);
  const staff = await request(baseUrl, "/api/staff", {
    ...post({ username: "alex", password: "staff-password-123" }),
    cookie: setup.cookie,
  });
  assert.equal(staff.response.status, 201);

  const login = await request(baseUrl, "/api/login", post({ username: "alex", password: "staff-password-123" }));
  assert.equal(login.response.status, 200);
  const result = await request(baseUrl, "/api/submissions", {
    ...post({ kpiId: kpi.body.kpi.id, period: "2026-12", actual: 4 }),
    cookie: login.cookie,
  });
  assert.equal(result.response.status, 200);
  const secondKpi = await request(baseUrl, "/api/kpis", {
    ...post({ name: "Orders", target: 10, unit: "orders", comparison: "gte" }),
    cookie: setup.cookie,
  });
  await request(baseUrl, "/api/submissions", {
    ...post({ kpiId: secondKpi.body.kpi.id, period: "2026-12", actual: 10 }),
    cookie: login.cookie,
  });

  const ownDashboard = await request(baseUrl, "/api/dashboard?period=2026-12", { cookie: login.cookie });
  assert.equal(ownDashboard.body.records[0].results[0].hit, true);
  assert.equal(ownDashboard.body.records[0].results[0].actual, 4);
  assert.equal(ownDashboard.body.records[0].results[1].hit, true);
  await request(baseUrl, "/api/submissions", {
    ...post({ kpiId: kpi.body.kpi.id, period: "2026-12", actual: 6 }),
    cookie: login.cookie,
  });
  const updatedDashboard = await request(baseUrl, "/api/dashboard?period=2026-12", { cookie: login.cookie });
  assert.equal(updatedDashboard.body.records[0].results[0].hit, false);

  const adminDashboard = await request(baseUrl, "/api/dashboard?period=2026-12", { cookie: setup.cookie });
  assert.equal(adminDashboard.body.records[0].staff.username, "alex");
  const stored = JSON.parse(await readFile(path.join(directory, "store.json"), "utf8"));
  assert.ok(stored.users.every((user) => !("password" in user)));
  assert.ok(stored.users.every((user) => user.passwordHash && user.salt));
});

test("setup is one-time and staff cannot manage KPI targets", async (t) => {
  const { baseUrl } = await startServer(t);
  const setup = await request(baseUrl, "/api/setup", post({ username: "admin", password: "admin-password-123" }));
  const secondSetup = await request(baseUrl, "/api/setup", post({ username: "other", password: "other-password-123" }));
  assert.equal(secondSetup.response.status, 409);

  await request(baseUrl, "/api/staff", {
    ...post({ username: "sam", password: "staff-password-123" }),
    cookie: setup.cookie,
  });
  const login = await request(baseUrl, "/api/login", post({ username: "sam", password: "staff-password-123" }));
  const denied = await request(baseUrl, "/api/kpis", {
    ...post({ name: "Sales", target: 10, unit: "orders", comparison: "gte" }),
    cookie: login.cookie,
  });
  assert.equal(denied.response.status, 403);
});

test("initial setup is race-safe and sign-in attempts are rate limited", async (t) => {
  const { baseUrl } = await startServer(t);
  const attempts = await Promise.all([
    request(baseUrl, "/api/setup", post({ username: "admin1", password: "admin-password-123" })),
    request(baseUrl, "/api/setup", post({ username: "admin2", password: "admin-password-123" })),
  ]);
  assert.deepEqual(attempts.map(({ response }) => response.status).sort(), [201, 409]);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const invalid = await request(baseUrl, "/api/login", post({ username: "missing", password: "wrong" }));
    assert.equal(invalid.response.status, 401);
  }
  const limited = await request(baseUrl, "/api/login", post({ username: "missing", password: "wrong" }));
  assert.equal(limited.response.status, 429);
});
