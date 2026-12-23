import { createServer } from "node:http";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scrypt = promisify(scryptCallback);
const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const dataFile = process.env.KPICHECK_DATA_FILE || path.join(root, "data", "store.json");
const port = Number(process.env.PORT || 3000);
const sessions = new Map();
const sessionLifetime = 8 * 60 * 60 * 1000;
const allowedComparisons = new Set(["gte", "lte"]);
const loginFailures = new Map();
let setupInProgress = false;
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const emptyStore = () => ({ users: [], kpis: [], submissions: [] });

async function loadStore() {
  try {
    return JSON.parse(await readFile(dataFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return emptyStore();
    throw error;
  }
}

let store = await loadStore();
let writeQueue = Promise.resolve();

function saveStore() {
  writeQueue = writeQueue.then(async () => {
    await mkdir(path.dirname(dataFile), { recursive: true });
    const temporaryFile = `${dataFile}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporaryFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    await rename(temporaryFile, dataFile);
  });
  return writeQueue;
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) {
      const error = new Error("Request body is too large");
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    const error = new Error("Request body must be valid JSON");
    error.status = 400;
    throw error;
  }
}

function validString(value, maxLength = 100) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
}

function validPeriod(period) {
  return typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

function publicUser(user) {
  return { id: user.id, username: user.username, role: user.role };
}

function getSession(request) {
  const token = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("kpicheck_session="))
    ?.slice("kpicheck_session=".length);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + sessionLifetime;
  return session;
}

function requireUser(request, response, role) {
  const session = getSession(request);
  if (!session) {
    json(response, 401, { error: "Please sign in to continue." });
    return null;
  }
  if (role && session.role !== role) {
    json(response, 403, { error: "You do not have permission to do that." });
    return null;
  }
  return session;
}

async function passwordHash(password, salt = randomBytes(16).toString("hex")) {
  const key = await scrypt(password, salt, 64);
  return { salt, passwordHash: key.toString("hex") };
}

async function passwordMatches(password, user) {
  const key = await scrypt(password, user.salt, 64);
  const stored = Buffer.from(user.passwordHash, "hex");
  return stored.length === key.length && timingSafeEqual(stored, key);
}

function setSession(response, user, token) {
  sessions.set(token, {
    id: user.id,
    username: user.username,
    role: user.role,
    expiresAt: Date.now() + sessionLifetime,
  });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `kpicheck_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetime / 1000}${secure}`,
  );
}

function validKpiInput(input) {
  return validString(input.name, 80)
    && validString(input.unit, 30)
    && Number.isFinite(input.target)
    && allowedComparisons.has(input.comparison)
    && (input.description === undefined || typeof input.description === "string");
}

function compare(actual, target, comparison) {
  return comparison === "gte" ? actual >= target : actual <= target;
}

function recordsFor(period, staffId) {
  const kpis = store.kpis.filter((kpi) => kpi.active);
  const staff = staffId ? store.users.filter((user) => user.id === staffId) : store.users.filter((user) => user.role === "staff");
  return staff.map((user) => ({
    staff: publicUser(user),
    results: kpis.map((kpi) => {
      const submission = store.submissions.find(
        (item) => item.userId === user.id && item.kpiId === kpi.id && item.period === period,
      );
      return {
        kpi,
        actual: submission?.actual ?? null,
        hit: submission ? compare(submission.actual, kpi.target, kpi.comparison) : null,
      };
    }),
  }));
}

async function handleApi(request, response, url) {
  const { pathname } = url;
  if (request.method === "GET" && pathname === "/api/session") {
    const session = getSession(request);
    json(response, 200, { setupRequired: store.users.length === 0, user: session });
    return;
  }

  if (request.method === "POST" && pathname === "/api/setup") {
    if (store.users.length !== 0 || setupInProgress) {
      json(response, 409, { error: "Initial setup has already been completed." });
      return;
    }
    const input = await readJson(request);
    if (!validString(input.username, 40) || !validString(input.password, 200) || input.password.length < 12) {
      json(response, 400, { error: "Choose a username and an admin password of at least 12 characters." });
      return;
    }
    setupInProgress = true;
    try {
      const credentials = await passwordHash(input.password);
      const user = { id: randomBytes(12).toString("hex"), username: input.username.trim(), role: "admin", ...credentials };
      store.users.push(user);
      await saveStore();
      setSession(response, user, randomBytes(32).toString("hex"));
      json(response, 201, { user: publicUser(user) });
    } finally {
      setupInProgress = false;
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/login") {
    const input = await readJson(request);
    const ip = request.socket.remoteAddress || "unknown";
    const failures = loginFailures.get(ip);
    if (failures && failures.resetAt <= Date.now()) loginFailures.delete(ip);
    if ((loginFailures.get(ip)?.count || 0) >= 10) {
      json(response, 429, { error: "Too many sign-in attempts. Try again in 15 minutes." });
      return;
    }
    const user = store.users.find((item) => item.username.toLowerCase() === String(input.username || "").trim().toLowerCase());
    if (!user || !(await passwordMatches(String(input.password || ""), user))) {
      const current = loginFailures.get(ip);
      loginFailures.set(ip, { count: (current?.count || 0) + 1, resetAt: current?.resetAt || Date.now() + 15 * 60 * 1000 });
      json(response, 401, { error: "Username or password is incorrect." });
      return;
    }
    loginFailures.delete(ip);
    setSession(response, user, randomBytes(32).toString("hex"));
    json(response, 200, { user: publicUser(user) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/logout") {
    const session = getSession(request);
    if (session) {
      for (const [token, item] of sessions) if (item.id === session.id) sessions.delete(token);
    }
    response.setHeader("Set-Cookie", "kpicheck_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    json(response, 200, { ok: true });
    return;
  }

  const session = requireUser(request, response);
  if (!session) return;

  if (request.method === "GET" && pathname === "/api/dashboard") {
    const period = url.searchParams.get("period");
    if (!validPeriod(period)) {
      json(response, 400, { error: "Choose a valid reporting month." });
      return;
    }
    json(response, 200, {
      period,
      user: { id: session.id, username: session.username, role: session.role },
      kpis: store.kpis.filter((kpi) => kpi.active),
      records: session.role === "admin" ? recordsFor(period) : recordsFor(period, session.id),
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/submissions") {
    if (session.role !== "staff") {
      json(response, 403, { error: "Only staff can submit KPI results." });
      return;
    }
    const input = await readJson(request);
    const kpi = store.kpis.find((item) => item.id === input.kpiId && item.active);
    if (!kpi || !validPeriod(input.period) || !Number.isFinite(input.actual)) {
      json(response, 400, { error: "Enter a valid KPI result and reporting month." });
      return;
    }
    const existing = store.submissions.find(
      (item) => item.userId === session.id && item.kpiId === kpi.id && item.period === input.period,
    );
    if (existing) {
      existing.actual = input.actual;
      existing.updatedAt = new Date().toISOString();
    } else {
      store.submissions.push({
        id: randomBytes(12).toString("hex"),
        userId: session.id,
        kpiId: kpi.id,
        period: input.period,
        actual: input.actual,
        updatedAt: new Date().toISOString(),
      });
    }
    await saveStore();
    json(response, 200, { ok: true });
    return;
  }

  if (request.method === "POST" && pathname === "/api/kpis") {
    if (session.role !== "admin") {
      json(response, 403, { error: "Only admins can manage KPIs." });
      return;
    }
    const input = await readJson(request);
    if (!validKpiInput(input)) {
      json(response, 400, { error: "Add a KPI name, unit, numeric target, and comparison direction." });
      return;
    }
    const kpi = {
      id: randomBytes(12).toString("hex"),
      name: input.name.trim(),
      description: String(input.description || "").trim().slice(0, 240),
      unit: input.unit.trim(),
      target: input.target,
      comparison: input.comparison,
      active: true,
    };
    store.kpis.push(kpi);
    await saveStore();
    json(response, 201, { kpi });
    return;
  }

  const kpiMatch = pathname.match(/^\/api\/kpis\/([a-f0-9]+)$/);
  if (request.method === "PATCH" && kpiMatch) {
    if (session.role !== "admin") {
      json(response, 403, { error: "Only admins can manage KPIs." });
      return;
    }
    const kpi = store.kpis.find((item) => item.id === kpiMatch[1]);
    const input = await readJson(request);
    if (!kpi || !validKpiInput(input)) {
      json(response, 400, { error: "Update the KPI with valid name, unit, target, and comparison values." });
      return;
    }
    Object.assign(kpi, {
      name: input.name.trim(),
      description: String(input.description || "").trim().slice(0, 240),
      unit: input.unit.trim(),
      target: input.target,
      comparison: input.comparison,
    });
    await saveStore();
    json(response, 200, { kpi });
    return;
  }

  if (request.method === "POST" && pathname === "/api/staff") {
    if (session.role !== "admin") {
      json(response, 403, { error: "Only admins can add staff accounts." });
      return;
    }
    const input = await readJson(request);
    const username = String(input.username || "").trim();
    if (!validString(username, 40) || !validString(input.password, 200) || input.password.length < 12) {
      json(response, 400, { error: "Add a username and a password of at least 12 characters." });
      return;
    }
    if (store.users.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
      json(response, 409, { error: "That username is already in use." });
      return;
    }
    const credentials = await passwordHash(input.password);
    if (store.users.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
      json(response, 409, { error: "That username is already in use." });
      return;
    }
    const user = { id: randomBytes(12).toString("hex"), username, role: "staff", ...credentials };
    store.users.push(user);
    await saveStore();
    json(response, 201, { user: publicUser(user) });
    return;
  }

  json(response, 404, { error: "API route not found." });
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    try {
      await handleApi(request, response, url);
    } catch (error) {
      console.error("API request failed:", error);
      json(response, error.status || 500, { error: error.status ? error.message : "Something went wrong. Please try again." });
    }
    return;
  }

  const filename = url.pathname === "/" ? "index.html" : path.basename(url.pathname);
  const file = path.join(publicDir, filename);
  try {
    const content = await readFile(file);
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    console.error("Static file request failed:", error);
    response.writeHead(500);
    response.end("Unable to load the page");
  }
}

const server = createServer(handleRequest);
server.listen(port, () => console.log(`KPIcheck is running at http://localhost:${port}`));
