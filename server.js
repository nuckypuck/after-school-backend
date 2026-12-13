// server.js - CST3144 After-School Lessons REST API (M00949455)
// Express.js server on Node.js, using the native MongoDB driver (no Mongoose).
//
// Start locally:  npm run dev     (reads settings from .env)
// On Render:      npm start       (settings come from Render's environment variables)

const fs = require("fs");
const path = require("path");
const express = require("express");
const { MongoClient, ObjectId } = require("mongodb");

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

// [AI-GENERATED] Country dialling code and phone check code are written by an LLM.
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
// [AI-GENERATED] end of country data loading.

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
// Order validation helpers (used by POST /orders)
// Each returns { value } when the input is fine, or { error } with a message
// telling the user exactly what to fix. Nothing is changed silently except
// trimming/collapsing spaces in the name, and the cleaned name is sent back.
// ---------------------------------------------------------------------------

// [AI-GENERATED] Country dialling code and phone check code are written by an LLM.
// Country names for messages, e.g. "GB" -> "United Kingdom" (built into Node).
const regionNames = new Intl.DisplayNames(["en-GB"], { type: "region" });
function countryLabel(country) {
  let name = country.region;
  try { name = regionNames.of(country.region) || name; } catch { /* keep the code */ }
  return `${name} (+${country.dialCode})`;
}
// [AI-GENERATED] end of country names.

// Name rule: first + last name (middle names allowed), letters A-Z only,
// each word starts with a capital, max 50 characters.
const NAME_PATTERN = /^[A-Z][a-zA-Z]*( [A-Z][a-zA-Z]*)+$/;

function validateName(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return { error: "Name is required" };
  const name = raw.trim().replace(/\s+/g, " "); // remove outer spaces, collapse inner runs
  if (name.length > 50) return { error: "Name is too long (max 50 characters)" };
  if (/[^A-Za-z ]/.test(name)) return { error: "Name can only contain letters A-Z and spaces" };
  if (name.split(" ").length < 2) return { error: "Please enter your first and last name" };
  if (!NAME_PATTERN.test(name)) return { error: "Each name must start with a capital letter" };
  return { value: name };
}

// [AI-GENERATED] Country dialling code and phone check code are written by an LLM.
// Compiled phone patterns, created the first time each country is used.
const phonePatternCache = new Map();
function phonePatternFor(country) {
  if (!phonePatternCache.has(country.region)) {
    phonePatternCache.set(country.region, new RegExp(`^(?:${country.pattern})$`));
  }
  return phonePatternCache.get(country.region);
}

// Phone rule: digits only; drop the national prefix (e.g. the UK's leading 0)
// when the rest is a valid number; must match that country's pattern.
function validatePhone(regionRaw, phoneRaw) {
  if (typeof regionRaw !== "string" || !countriesByRegion[regionRaw]) {
    return { error: `Unknown phone country: ${regionRaw}. Use a region code such as "GB"` };
  }
  const country = countriesByRegion[regionRaw];
  if (typeof phoneRaw !== "string" || phoneRaw === "") {
    return { error: "Phone is required (send it as text, e.g. \"07123456789\", so a leading 0 is kept)" };
  }
  if (!/^\d+$/.test(phoneRaw)) return { error: "Phone can only contain digits 0-9" };

  const pattern = phonePatternFor(country);
  let national = phoneRaw;
  const prefix = country.nationalPrefix;
  if (prefix && national.startsWith(prefix) && pattern.test(national.slice(prefix.length))) {
    national = national.slice(prefix.length); // e.g. 07123456789 -> 7123456789
  }
  if (!pattern.test(national)) {
    return { error: `Phone number is not valid for ${countryLabel(country)}` };
  }
  return { value: { phone: national, phoneCountryCode: country.dialCode, phoneRegion: country.region } };
}
// [AI-GENERATED] end of phone check.

// Items rule: a non-empty list of { lessonId, spaces }, each lesson only once.
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return { error: "Items must be a non-empty list of { lessonId, spaces }" };
  }
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: "Each item must be an object { lessonId, spaces }" };
    }
    const extra = Object.keys(item).filter((k) => k !== "lessonId" && k !== "spaces");
    if (extra.length) return { error: `Unknown item field(s): ${extra.join(", ")}. Allowed: lessonId, spaces` };
    if (typeof item.lessonId !== "string" || !OBJECT_ID_PATTERN.test(item.lessonId)) {
      return { error: `Invalid lesson id: ${item.lessonId}` };
    }
    if (!Number.isInteger(item.spaces) || item.spaces < 1) {
      return { error: `Spaces must be a whole number of 1 or more (lesson ${item.lessonId})` };
    }
    const key = item.lessonId.toLowerCase();
    if (seen.has(key)) return { error: `Lesson listed twice in the order: ${item.lessonId}` };
    seen.add(key);
  }
  return { value: items };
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
// origins, so the browser only lets fetch() read the responses if the API
// says that origin is allowed. Only these sites are allowed:
const ALLOWED_ORIGINS = [
  "https://nuckypuck.github.io", // the live front-end on GitHub Pages
  "http://127.0.0.1:5500",       // the front-end opened locally with Live Server
  "http://localhost:5500",
];
// Any other site gets no Access-Control-Allow-Origin header, so its browser
// blocks the response. (Postman and other non-browser tools aren't affected.)
app.use((req, res, next) => {
  const origin = req.get("Origin");
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
  }
  res.vary("Origin"); // the answer depends on the Origin, so caches must not mix them up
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

// GET /search?q=<text> - [Challenge] searches every lesson field at once.
// e.g. /search?q=a finds lessons with "a" in topic or location (any case),
//      /search?q=1 finds prices or spaces containing "1" (100, 110, 120 ...).
// The search runs in the database: one $expr with $or over four $regexMatch
// checks. Numbers are turned into text with $toString so they can be matched.
const SEARCH_MAX_LENGTH = 50;

// Put a backslash before every character that has a special meaning in a
// regular expression, so the user's text is matched literally (e.g. "C++").
function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

app.get("/search", async (req, res) => {
  const raw = req.query.q === undefined ? "" : req.query.q;
  if (typeof raw !== "string") return sendError(res, 400, "Send one search text, e.g. /search?q=maths");
  const text = raw.trim();
  if (text.length > SEARCH_MAX_LENGTH) {
    return sendError(res, 400, `Search text is too long (max ${SEARCH_MAX_LENGTH} characters)`);
  }

  res.set("Cache-Control", "no-store"); // results include live space counts, so never cache them

  // Empty search = every lesson (same as GET /lessons)
  if (text === "") return res.json(await collections.lesson.find({}).toArray());

  const pattern = escapeRegex(text);
  const matches = (input) => ({ $regexMatch: { input, regex: pattern, options: "i" } }); // "i" = ignore case
  const query = {
    $expr: {
      $or: [
        matches("$topic"),
        matches("$location"),
        matches({ $toString: "$price" }),
        matches({ $toString: "$space" }),
      ],
    },
  };
  const lessons = await collections.lesson.find(query).toArray();
  res.json(lessons);
});

// GET /teachers - [Challenge] every teacher, sorted by last name then first name.
// Used to fill the front-end's teacher dropdown.
app.get("/teachers", async (req, res) => {
  const teachers = await collections.teacher.find({}).sort({ lastName: 1, firstName: 1 }).toArray();
  res.json(teachers);
});

// GET /teachers/:id/lessons - [Challenge] one teacher and all the lessons they teach.
// Each teacher stores the _ids of their lessons (lessonIds), so I find the teacher
// first, then fetch every lesson whose _id is in that list ($in).
app.get("/teachers/:id/lessons", async (req, res) => {
  const id = req.params.id;
  if (!OBJECT_ID_PATTERN.test(id)) return sendError(res, 400, `Invalid teacher id: ${id}`);

  const teacher = await collections.teacher.findOne({ _id: new ObjectId(id) });
  if (!teacher) return sendError(res, 404, `Teacher not found: ${id}`);

  const lessonIds = Array.isArray(teacher.lessonIds) ? teacher.lessonIds : [];
  const found = await collections.lesson.find({ _id: { $in: lessonIds } }).toArray();

  // $in doesn't promise any order, so put the lessons back in the teacher's own order.
  const byId = new Map(found.map((lesson) => [lesson._id.toString(), lesson]));
  const lessons = lessonIds.map((lessonId) => byId.get(lessonId.toString())).filter(Boolean);

  res.json({
    teacher: { _id: teacher._id, firstName: teacher.firstName, lastName: teacher.lastName },
    lessons,
  });
});

// GET /enrolment/:lessonid - [Challenge] how many spaces have been bought for a lesson.
// Each order stores items: [{ lessonId, spaces }], so I add up "spaces" from every
// item for this lesson across all orders, using an aggregation pipeline:
//   $match  - keep only orders that contain this lesson
//   $unwind - split each order into one document per item
//   $match  - keep only the items for this lesson (an order can hold several lessons)
//   $group  - add up their spaces into a single total
// Reply: { lessonId, topic, enrolled, available } where "available" is simply the
// lesson's current space value (it is not calculated from orders).
app.get("/enrolment/:lessonid", async (req, res) => {
  const id = req.params.lessonid;
  if (!OBJECT_ID_PATTERN.test(id)) return sendError(res, 400, `Invalid lesson id: ${id}`);

  const lessonId = new ObjectId(id);
  const lesson = await collections.lesson.findOne({ _id: lessonId });
  if (!lesson) return sendError(res, 404, `Lesson not found: ${id}`);

  const result = await collections.order.aggregate([
    { $match: { "items.lessonId": lessonId } },
    { $unwind: "$items" },
    { $match: { "items.lessonId": lessonId } },
    { $group: { _id: null, enrolled: { $sum: "$items.spaces" } } },
  ]).toArray();

  // No orders for this lesson -> the pipeline returns nothing, so the total is 0.
  const enrolled = result.length ? result[0].enrolled : 0;

  res.json({ lessonId, topic: lesson.topic, enrolled, available: lesson.space });
});

// POST /orders - saves a new order to the "order" collection.
// Body: { "name": "Samy Wanas", "phoneRegion": "GB", "phone": "07123456789",
//         "items": [ { "lessonId": "<24-hex id>", "spaces": 2 } ] }
// Steps: check the input -> check the lessons exist and have enough spaces -> save.
// Note: this does NOT reduce the lessons' spaces; the front-end does that next
// with PUT /lessons/:id, as the brief describes.
const ORDER_FIELDS = ["name", "phoneRegion", "phone", "items"];

app.post("/orders", async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return sendError(res, 400, "Request body must be a JSON object (Content-Type: application/json)");
  }
  const extra = Object.keys(body).filter((k) => !ORDER_FIELDS.includes(k));
  if (extra.length) {
    return sendError(res, 400, `Unknown field(s): ${extra.join(", ")}. Allowed: ${ORDER_FIELDS.join(", ")}`);
  }

  // 1. Check the input
  const name = validateName(body.name);
  if (name.error) return sendError(res, 400, name.error);
  const phone = validatePhone(body.phoneRegion, body.phone);
  if (phone.error) return sendError(res, 400, phone.error);
  const items = validateItems(body.items);
  if (items.error) return sendError(res, 400, items.error);

  // 2. Check every lesson exists and has enough spaces left
  const ids = items.value.map((item) => new ObjectId(item.lessonId));
  const lessons = await collections.lesson.find({ _id: { $in: ids } }).toArray();
  const lessonById = new Map(lessons.map((l) => [l._id.toString(), l]));

  for (const item of items.value) {
    const lesson = lessonById.get(item.lessonId.toLowerCase());
    if (!lesson) return sendError(res, 404, `Lesson not found: ${item.lessonId}`);
    if (lesson.space < item.spaces) {
      const left = lesson.space === 0 ? `${lesson.topic} is full` : `Only ${lesson.space} space(s) left in ${lesson.topic}`;
      return sendError(res, 409, `${left} (requested ${item.spaces})`);
    }
  }

  // 3. Build and save the order (totals worked out here, not trusted from the client)
  const order = {
    name: name.value,
    ...phone.value, // phone, phoneCountryCode, phoneRegion
    lessonIDs: ids,
    spaces: items.value.reduce((total, item) => total + item.spaces, 0),
    items: items.value.map((item) => ({ lessonId: new ObjectId(item.lessonId), spaces: item.spaces })),
    createdAt: new Date(),
  };
  const result = await collections.order.insertOne(order);

  res.status(201).json({ message: "Order submitted", orderId: result.insertedId, order: { _id: result.insertedId, ...order } });
});

// PUT /lessons/:id - updates any of a lesson's own fields to a new value.
// e.g. PUT /lessons/<id>  { "space": 3 }   or   { "price": 95.5, "location": "Edgware" }
// Only the fields sent are changed ($set). Anything that would cause a surprise
// (unknown field, wrong type, missing image file) is rejected with a message.
const LESSON_FIELDS = ["topic", "location", "price", "space", "image"];

function validateLessonUpdate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object (Content-Type: application/json)" };
  }
  const keys = Object.keys(body);
  if (keys.length === 0) return { error: `Nothing to update. Send one or more of: ${LESSON_FIELDS.join(", ")}` };
  if (keys.includes("_id")) return { error: "_id cannot be changed" };
  const unknown = keys.filter((k) => !LESSON_FIELDS.includes(k));
  if (unknown.length) return { error: `Unknown field(s): ${unknown.join(", ")}. Allowed: ${LESSON_FIELDS.join(", ")}` };

  const updates = {};
  for (const field of ["topic", "location"]) {
    if (field in body) {
      if (typeof body[field] !== "string") return { error: `${field} must be text` };
      const cleaned = body[field].trim().replace(/\s+/g, " "); // remove outer spaces, collapse inner runs
      if (cleaned === "") return { error: `${field} cannot be empty` };
      updates[field] = cleaned;
    }
  }
  if ("price" in body) {
    const price = body.price;
    const pence = Math.round(price * 100);
    if (typeof price !== "number" || !Number.isFinite(price) || price < 0 || Math.abs(price * 100 - pence) > 1e-9) {
      return { error: "price must be a number of 0 or more with at most 2 decimal places (pounds and pence)" };
    }
    updates.price = price;
  }
  if ("space" in body) {
    if (!Number.isInteger(body.space) || body.space < 0) {
      return { error: "space must be a whole number of 0 or more" };
    }
    updates.space = body.space;
  }
  if ("image" in body) {
    const image = body.image;
    // File name only (no folders), so it can't point outside the images folder.
    if (typeof image !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(image)) {
      return { error: "image must be a file name such as maths.svg" };
    }
    const file = path.join(IMAGES_DIR, image);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return { error: `Image file not found: ${image} (add it to public/images first)` };
    }
    updates.image = image;
  }
  return { value: updates };
}

app.put("/lessons/:id", async (req, res) => {
  const id = req.params.id;
  if (!OBJECT_ID_PATTERN.test(id)) return sendError(res, 400, `Invalid lesson id: ${id}`);

  const check = validateLessonUpdate(req.body);
  if (check.error) return sendError(res, 400, check.error);

  const lesson = await collections.lesson.findOneAndUpdate(
    { _id: new ObjectId(id) },
    { $set: check.value },
    { returnDocument: "after" } // give back the lesson as it is AFTER the update
  );
  if (!lesson) return sendError(res, 404, `Lesson not found: ${id}`);

  res.json({ message: "Lesson updated", lesson });
});

// [AI-GENERATED] Country dialling code and phone check code are written by an LLM.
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
// [AI-GENERATED] end of countries route.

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
