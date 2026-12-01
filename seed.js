// seed.js - fills MongoDB Atlas with the starting data.
// Run with:  npm run seed
// It RESETS the "lesson" and "teacher" collections every time it runs.
// Orders are KEPT unless you ask for them to be wiped:
//   npm run seed -- --reset-orders

const { MongoClient } = require("mongodb");
const lessons = require("./data/lessons.json");
const teachers = require("./data/teachers.json");

const resetOrders = process.argv.includes("--reset-orders");
const uri = process.env.MONGODB_URI;
const dbName = process.env.DB_NAME || "afterschool";

if (!uri) {
  console.error("MONGODB_URI is not set. Create a .env file (see .env.example).");
  process.exit(1);
}

const client = new MongoClient(uri);

async function seed() {
  try {
    await client.connect();
    const db = client.db(dbName);
    const lessonCol = db.collection("lesson");
    const orderCol = db.collection("order");
    const teacherCol = db.collection("teacher");

    // 1. Clear old data so the seed can be re-run safely
    await lessonCol.deleteMany({});
    if (resetOrders) {
      const del = await orderCol.deleteMany({});
      console.log(`${del.deletedCount} orders deleted (--reset-orders)`);
    }
    await teacherCol.deleteMany({});

    // 2. Insert the lessons; MongoDB gives each one a new _id
    const lessonResult = await lessonCol.insertMany(lessons);
    console.log(`${lessonResult.insertedCount} lessons inserted`);

    // 3. Build a lookup of topic -> _id (insertedIds is keyed by array index)
    const idByTopic = {};
    lessons.forEach((lesson, index) => {
      idByTopic[lesson.topic] = lessonResult.insertedIds[index];
    });

    // 4. Swap each teacher's list of topic names for real lesson _ids
    const teacherDocs = teachers.map((t) => ({
      firstName: t.firstName,
      lastName: t.lastName,
      lessonIds: t.lessons.map((topic) => {
        if (!idByTopic[topic]) throw new Error(`Unknown lesson topic: ${topic}`);
        return idByTopic[topic];
      }),
    }));
    const teacherResult = await teacherCol.insertMany(teacherDocs);
    console.log(`${teacherResult.insertedCount} teachers inserted`);

    console.log(`Done. Database "${dbName}" is ready.`);
    if (!resetOrders) {
      console.log("Existing orders were kept. Note: they refer to the OLD lesson _ids,");
      console.log("so run with --reset-orders if you want a completely clean start.");
    }
  } catch (err) {
    console.error("Seeding failed:", err.message);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

seed();
