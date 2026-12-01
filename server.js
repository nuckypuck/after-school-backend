// server.js - CST3144 After-School Lessons REST API (M00949455)
// Express.js server on Node.js, using the native MongoDB driver (no Mongoose).
//
// Start locally:  npm run dev     (reads settings from .env)
// On Render:      npm start       (settings come from Render's environment variables)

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

// ---------------------------------------------------------------------------
// 2. App and database client
// ---------------------------------------------------------------------------
const app = express();
const client = new MongoClient(MONGODB_URI);

// Filled in once the database connection succeeds (see start() below).
// Routes use these, e.g. collections.lesson.find()
const collections = {};

// ---------------------------------------------------------------------------
// 3. Routes
// ---------------------------------------------------------------------------

// Health check: a quick way to confirm the server is up (handy on Render).
app.get("/", (req, res) => {
  res.json({ service: "after-school API", status: "ok" });
});

// ---------------------------------------------------------------------------
// 4. Fallback handlers (must come AFTER all routes)
// ---------------------------------------------------------------------------

// Any request that didn't match a route above ends up here.
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Error handler: Express recognises it by its FOUR parameters.
// In Express 5, errors thrown inside async route handlers are sent here automatically.
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "Internal server error" });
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
