// server.js - CST3144 After-School Lessons REST API (M00949455)
// Express.js server on Node.js, using the native MongoDB driver (no Mongoose).
//
// Start locally:  npm run dev     (reads settings from .env)
// On Render:      npm start       (settings come from Render's environment variables)

const fs = require("fs");
const path = require("path");
const express = require("express");
const { MongoClient } = require("mongodb");

// ---------------------------------------------------------------------------
// 1. Configuration (from environment variables)
// ---------------------------------------------------------------------------
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || "afterschool";
const PORT = process.env.PORT || 3000;

if (!MONGODB_URI) {
  console.error("MONGODB_URI is not set. Locally: create .env (see .env.example). On Render: add it under Environment.");
  process.exit(1);
}

// Country dialling codes and phone number rules (see scripts/build-countries.js).
// Loaded once at start-up; if the file is missing or broken I stop here with a
// clear message instead of failing later in the middle of an order.
let countryData;
try {
  countryData = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "countries.json"), "utf8"));
} catch (err) {
  console.error("Could not load data/countries.json (run: npm run build:countries):", err.message);
  process.exit(1);
}
// Quick lookup by region code, e.g. countriesByRegion.GB -> { dialCode: "44", ... }
const countriesByRegion = Object.fromEntries(countryData.countries.map((c) => [c.region, c]));

// ---------------------------------------------------------------------------
// 2. App and database client
// ---------------------------------------------------------------------------
const app = express();
const client = new MongoClient(MONGODB_URI);

// Filled in once the database connection succeeds (see start() below).
// Routes use these, e.g. collections.lesson.find()
const collections = {};

// Render runs the app behind a proxy, so the visitor's IP arrives in the
// X-Forwarded-For header. "trust proxy" tells Express to read req.ip from it.
// NOTE: this header can be faked by the client, so the IP is logged for
// information only and is never used for any security decision.
app.set("trust proxy", true);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Send a JSON error AND remember the reason so the logger can print it.
function sendError(res, status, message) {
  res.locals.errorMessage = message;
  return res.status(status).json({ error: message });
}

// Hide all but the last 4 digits of a phone number before it goes in the log.
function maskPhone(value) {
  const text = String(value);
  if (text.length <= 4) return "*".repeat(text.length);
  return "*".repeat(text.length - 4) + text.slice(-4);
}

// ---------------------------------------------------------------------------
// Middleware (runs for every request, in this order)
// ---------------------------------------------------------------------------

// LOGGER: prints one line per request once the response has been sent:
//   <time received>  <client IP>  <METHOD> <URL> → <status> (<duration>) [reason]
// For POST/PUT it prints a second line with the request body (phone masked).
app.use((req, res, next) => {
  const receivedAt = new Date();
  const start = process.hrtime.bigint(); // high-resolution timer

  // "finish" fires after the response has been handed to the network
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const reason = res.locals.errorMessage ? `  ${res.locals.errorMessage}` : "";
    console.log(
      `${receivedAt.toISOString()}  ${req.ip}  ${req.method} ${req.originalUrl} → ${res.statusCode} (${ms.toFixed(1)} ms)${reason}`
    );

    if ((req.method === "POST" || req.method === "PUT") && req.body !== undefined) {
      let body = req.body;
      if (body && typeof body === "object" && !Array.isArray(body) && "phone" in body) {
        body = { ...body, phone: maskPhone(body.phone) }; // copy, so the real data is untouched
      }
      console.log(`   body: ${JSON.stringify(body)}`);
    }
  });

  next();
});

// CORS: the front-end (GitHub Pages) and this API (Render) are different
// origins, so the browser only lets fetch() read my responses if I say so.
// TODO: once the front-end is live, replace "*" with the GitHub Pages origin,
//       e.g. "https://nuckypuck.github.io", to allow only my own site.
app.use((req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.set("Access-Control-Max-Age", "600"); // browser may reuse the preflight answer for 10 min

  // Preflight: before a PUT, or a POST with a JSON body, the browser first sends
  // an OPTIONS request asking "may I?". The headers above are the answer.
  if (req.method === "OPTIONS") return res.sendStatus(204); // 204 = No Content
  next();
});

// Parse JSON request bodies into req.body (needed by POST and PUT routes).
app.use(express.json());

// STATIC FILES: lesson images, e.g. GET /images/maths.svg
// If the file exists it is sent (browsers may cache it for 1 day).
// If not, express.static calls next() and the handler below replies with an error.
const IMAGES_DIR = path.join(__dirname, "public", "images");
app.use("/images", express.static(IMAGES_DIR, { maxAge: "1d" }));

// Image-not-found handler (only reached when express.static found no file).
// Limited to GET/HEAD so other methods (e.g. POST /images/x) get the normal 404.
app.use("/images", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const file = req.path.replace(/^\//, ""); // "/nothere.svg" -> "nothere.svg"
  if (!file) return sendError(res, 404, "No image file specified, e.g. /images/maths.svg");
  sendError(res, 404, `Image not found: ${file}`);
});

// Browser tab icon (browsers request /favicon.ico automatically).
app.get("/favicon.ico", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "favicon.ico"), { maxAge: "1d" });
});

// ---------------------------------------------------------------------------
// 3. Routes
// ---------------------------------------------------------------------------

// Health check: a quick way to confirm the server is up (handy on Render).
app.get("/", (req, res) => {
  res.json({ service: "after-school API", status: "ok" });
});

// GET /lessons - returns every lesson as a JSON array (in the order stored).
// e.g. [{ "_id": "...", "topic": "Maths", "location": "Hendon", "price": 100, "space": 5, "image": "maths.svg" }, ...]
// If the database call fails, Express 5 passes the error to the error handler (500).
app.get("/lessons", async (req, res) => {
  const lessons = await collections.lesson.find({}).toArray();
  res.json(lessons);
});

// GET /countries - dialling codes and phone rules for the checkout's country box.
// Includes the source and licence so the attribution travels with the data.
// Browsers may cache it for 1 day because it rarely changes.
app.get("/countries", (req, res) => {
  res.set("Cache-Control", "public, max-age=86400");
  res.json({
    source: countryData.source,
    licence: countryData.licence,
    count: countryData.count,
    countries: countryData.countries,
  });
});

// ---------------------------------------------------------------------------
// 4. Fallback handlers (must come AFTER all routes)
// ---------------------------------------------------------------------------

// Any request that didn't match a route above ends up here.
app.use((req, res) => {
  sendError(res, 404, `Route not found: ${req.method} ${req.originalUrl}`);
});

// Error handler: Express recognises it by its FOUR parameters.
// In Express 5, errors thrown inside async route handlers are sent here automatically.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  // Body that isn't valid JSON (raised by express.json()): the client's mistake.
  if (err.type === "entity.parse.failed") {
    return sendError(res, 400, "Request body is not valid JSON");
  }
  // Other client-side errors from the body parser (e.g. body too large).
  if (err.status >= 400 && err.status < 500 && err.expose) {
    return sendError(res, err.status, err.message);
  }

  // Anything else is a bug or an outage on my side.
  console.error("Unhandled error:", err);
  sendError(res, 500, "Internal server error");
});

// ---------------------------------------------------------------------------
// 5. Start-up: connect to MongoDB first, then accept requests
// ---------------------------------------------------------------------------
let server;

async function start() {
  try {
    await client.connect();
    const db = client.db(DB_NAME);
    await db.command({ ping: 1 }); // fails fast if Atlas is unreachable

    collections.lesson = db.collection("lesson");
    collections.order = db.collection("order");
    collections.teacher = db.collection("teacher");
    console.log(`Connected to MongoDB Atlas (database: ${DB_NAME})`);

    server = app.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
    });
    server.on("error", (err) => {
      console.error("Server failed to start:", err.message);
      process.exit(1);
    });
  } catch (err) {
    console.error("Could not connect to MongoDB:", err.message);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// 6. Clean shutdown (Ctrl+C locally, or when Render stops/redeploys the app)
// ---------------------------------------------------------------------------
async function shutdown(signal) {
  console.log(`${signal} received - shutting down`);
  if (server) server.close();
  await client.close();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();
