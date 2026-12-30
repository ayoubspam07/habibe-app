import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { MongoClient, ObjectId } from 'mongodb';

const { MONGODB_URI, MONGODB_DB = 'job_tracker', PORT = 3001 } = process.env;

if (!MONGODB_URI) {
  console.error('Missing MONGODB_URI. Set it in your .env file.');
  process.exit(1);
}

const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];

const client = new MongoClient(MONGODB_URI);
let applications;
let coverLetters;
let cvSettings;

function sanitizeTitle(value) {
  let title = String(value ?? '').trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  const brokenLinkStart = title.indexOf('](');
  const brokenLinkEnd = title.lastIndexOf(')');
  if (brokenLinkStart > 0 && brokenLinkEnd > brokenLinkStart) {
    title = `${title.slice(0, brokenLinkStart)} ${title.slice(brokenLinkEnd + 1)}`;
  }
  return title.replace(/\s+/g, ' ').trim();
}

async function connect() {
  await client.connect();
  const db = client.db(MONGODB_DB);
  applications = db.collection('applications');
  coverLetters = db.collection('cover_letters');
  cvSettings = db.collection('cv_settings');
  console.log(`Connected to MongoDB (db: ${MONGODB_DB})`);
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

function serialize(doc) {
  return { ...doc, title: sanitizeTitle(doc.title), id: doc._id.toString(), _id: undefined };
}

function toStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v ?? '').trim()).filter(Boolean);
}

function sanitize(body = {}) {
  const status = STATUSES.includes(body.status) ? body.status : 'Saved';
  let matchScore = null;
  if (body.matchScore !== null && body.matchScore !== undefined && body.matchScore !== '') {
    const n = Number(body.matchScore);
    if (Number.isFinite(n)) matchScore = Math.max(0, Math.min(100, Math.round(n)));
  }
  return {
    title: sanitizeTitle(body.title),
    company: String(body.company ?? '').trim(),
    url: String(body.url ?? '').trim(),
    appliedAt: String(body.appliedAt ?? '').trim(),
    applicationEmail: String(body.applicationEmail ?? '').trim(),
    location: String(body.location ?? '').trim(),
    contractType: String(body.contractType ?? '').trim(),
    summary: String(body.summary ?? ''),
    missions: toStringArray(body.missions),
    requirements: toStringArray(body.requirements),
    jobDescription: String(body.jobDescription ?? ''),
    missingProfile: String(body.missingProfile ?? ''),
    qualified: body.qualified === true,
    matchScore,
    assessment: String(body.assessment ?? ''),
    coverLetter: String(body.coverLetter ?? body.cover_letter ?? ''),
    resumeJson: String(body.resumeJson ?? ''),
    status,
  };
}

// List all applications (newest first).
app.get('/api/applications', async (_req, res) => {
  try {
    const docs = await applications.find().sort({ createdAt: -1 }).toArray();
    res.json(docs.map(serialize));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new application.
app.post('/api/applications', async (req, res) => {
  try {
    const data = sanitize(req.body);
    if (!data.title || !data.company) {
      return res.status(400).json({ error: 'Title and company are required.' });
    }
    const now = new Date();
    const result = await applications.insertOne({
      ...data,
      appliedAt: data.appliedAt || now.toISOString().slice(0, 10),
      createdAt: now,
      updatedAt: now,
    });
    const doc = await applications.findOne({ _id: result.insertedId });
    res.status(201).json(serialize(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update an application (e.g. change status).
app.patch('/api/applications/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid id.' });
    }
    const data = sanitize(req.body);
    const _id = new ObjectId(req.params.id);
    await applications.updateOne({ _id }, { $set: { ...data, updatedAt: new Date() } });
    const doc = await applications.findOne({ _id });
    if (!doc) return res.status(404).json({ error: 'Not found.' });
    res.json(serialize(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete an application.
app.delete('/api/applications/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid id.' });
    }
    await applications.deleteOne({ _id: new ObjectId(req.params.id) });
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const LETTER_PARAGRAPH_COUNT = 5;

function sanitizeLetter(body = {}) {
  const paragraphs = Array.isArray(body.body)
    ? body.body.map((v) => String(v ?? '').trim())
    : [];
  return {
    company: String(body.company ?? '').trim(),
    jobTitle: String(body.jobTitle ?? '').trim(),
    location: String(body.location ?? '').trim(),
    url: String(body.url ?? '').trim(),
    subject: String(body.subject ?? '').trim(),
    salutation: String(body.salutation ?? '').trim(),
    body: paragraphs,
    signoff: String(body.signoff ?? '').trim(),
    signature: String(body.signature ?? '').trim(),
    locale: body.locale === 'en' ? 'en' : 'fr',
  };
}

function isValidLetter(data) {
  return (
    data.company &&
    data.body.length === LETTER_PARAGRAPH_COUNT &&
    data.body.every(Boolean)
  );
}

function serializeLetter(doc) {
  return { ...doc, id: doc._id.toString(), _id: undefined };
}

// List all saved cover letters (newest first).
app.get('/api/cover-letters', async (_req, res) => {
  try {
    const docs = await coverLetters.find().sort({ createdAt: -1 }).toArray();
    res.json(docs.map(serializeLetter));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a cover letter.
app.post('/api/cover-letters', async (req, res) => {
  try {
    const data = sanitizeLetter(req.body);
    if (!isValidLetter(data)) {
      return res.status(400).json({ error: 'Company and five body paragraphs are required.' });
    }
    const now = new Date();
    const result = await coverLetters.insertOne({ ...data, createdAt: now, updatedAt: now });
    const doc = await coverLetters.findOne({ _id: result.insertedId });
    res.status(201).json(serializeLetter(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update a cover letter.
app.patch('/api/cover-letters/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid id.' });
    }
    const data = sanitizeLetter(req.body);
    if (!isValidLetter(data)) {
      return res.status(400).json({ error: 'Company and five body paragraphs are required.' });
    }
    const _id = new ObjectId(req.params.id);
    await coverLetters.updateOne({ _id }, { $set: { ...data, updatedAt: new Date() } });
    const doc = await coverLetters.findOne({ _id });
    if (!doc) return res.status(404).json({ error: 'Not found.' });
    res.json(serializeLetter(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a cover letter.
app.delete('/api/cover-letters/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid id.' });
    }
    await coverLetters.deleteOne({ _id: new ObjectId(req.params.id) });
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get saved CV customization for a given key (e.g. "cv-fr").
app.get('/api/cv-settings/:key', async (req, res) => {
  try {
    const doc = await cvSettings.findOne({ key: String(req.params.key) });
    if (!doc) return res.status(404).json({ error: 'Not found.' });
    res.json({ settings: doc.settings ?? null, overrides: doc.overrides ?? null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Save (upsert) CV customization for a given key.
app.put('/api/cv-settings/:key', async (req, res) => {
  try {
    const key = String(req.params.key);
    const settings = req.body?.settings ?? null;
    const overrides = req.body?.overrides ?? null;
    await cvSettings.updateOne(
      { key },
      { $set: { key, settings, overrides, updatedAt: new Date() } },
      { upsert: true },
    );
    res.json({ settings, overrides });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

connect()
  .then(() => {
    app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  });
