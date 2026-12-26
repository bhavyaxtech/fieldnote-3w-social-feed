import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { fileTypeFromBuffer } from 'file-type';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import multer from 'multer';

const { MONGODB_URI, JWT_SECRET } = process.env;
const port = Number(process.env.PORT ?? 4000);
const production = process.env.NODE_ENV === 'production';
const allowedOrigins = (process.env.CLIENT_ORIGINS ?? '').split(',').map(value => value.trim());
if (!MONGODB_URI || !JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32) {
  throw new Error('Set MONGODB_URI and a JWT_SECRET of at least 32 bytes.');
}

const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
await client.connect();
const db = client.db(process.env.MONGODB_DB ?? 'fieldnote');
const users = db.collection('users');
const posts = db.collection('posts');
await Promise.all([
  users.createIndex({ email: 1 }, { unique: true }),
  users.createIndex({ usernameKey: 1 }, { unique: true }),
  posts.createIndex({ createdAt: -1, _id: -1 }),
]);

const app = express();
if (production) app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)) }));
app.use(express.json({ limit: '16kb' }));

const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many attempts. Try again later.' } });
const writeLimit = rateLimit({ windowMs: 60_000, limit: 75, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many updates. Try again in a minute.' } });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 1, parts: 3, fieldSize: 4096 } });
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const issuer = 'fieldnote';
const pageSize = 12;
const maxComments = 500;

function session(user) {
  const token = jwt.sign({ username: user.username }, JWT_SECRET, {
    subject: user._id.toString(), issuer, algorithm: 'HS256', expiresIn: '8h',
  });
  return { token, user: { id: user._id.toString(), username: user.username } };
}

function authenticate(req, res, next) {
  try {
    const token = /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')?.[1];
    const value = jwt.verify(token, JWT_SECRET, { issuer, algorithms: ['HS256'] });
    req.user = { userId: value.sub, username: value.username };
  } catch {
    return res.status(401).json({ error: 'Please sign in to continue.' });
  }
  next();
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function postId(req, res, next) {
  if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ error: 'Post not found.' });
  req.postId = new ObjectId(req.params.id);
  next();
}

function present(post) {
  return {
    id: post._id.toString(), author: post.author.username, text: post.text,
    createdAt: post.createdAt, image: post.imageMime ? `/api/posts/${post._id}/image` : null,
    likes: post.likes.map(like => like.username), likeCount: post.likes.length,
    commentCount: post.commentCount ?? post.comments.length,
  };
}

app.get('/api/health', async (_req, res) => {
  try {
    await db.command({ ping: 1 });
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

app.post('/api/auth/signup', authLimit, async (req, res) => {
  const username = text(req.body?.username);
  const email = text(req.body?.email).toLowerCase();
  const password = req.body?.password;
  if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(username)) {
    return res.status(400).json({ error: 'Choose a username of 3–24 letters, numbers, dots, underscores or hyphens.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: 'Use a password of at least 8 characters and at most 72 bytes.' });
  }
  const user = { username, usernameKey: username.toLowerCase(), email, passwordHash: await bcrypt.hash(password, 12), createdAt: new Date() };
  try {
    const result = await users.insertOne(user);
    res.status(201).json(session({ ...user, _id: result.insertedId }));
  } catch (error) {
    if (error.code !== 11000) throw error;
    res.status(409).json({ error: 'That email or username is already registered.' });
  }
});

const dummyHash = await bcrypt.hash('unused-login-placeholder', 12);
app.post('/api/auth/login', authLimit, async (req, res) => {
  const email = text(req.body?.email).toLowerCase();
  const password = req.body?.password;
  if (!email || typeof password !== 'string' || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: 'Enter your email and password.' });
  }
  const user = await users.findOne({ email });
  const matches = await bcrypt.compare(password, user?.passwordHash ?? dummyHash);
  if (!user || !matches) return res.status(401).json({ error: 'Email or password is incorrect.' });
  res.json(session(user));
});

app.get('/api/posts', async (req, res) => {
  const cursor = req.query.cursor;
  let match = {};
  if (cursor !== undefined) {
    const parts = typeof cursor === 'string' ? cursor.split('_') : [];
    const [timestamp, id] = parts;
    const date = new Date(Number(timestamp));
    if (parts.length !== 2 || !/^\d+$/.test(timestamp) || !Number.isFinite(date.getTime()) || !id || !ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid feed cursor.' });
    }
    match = { $or: [{ createdAt: { $lt: date } }, { createdAt: date, _id: { $lt: new ObjectId(id) } }] };
  }
  // Keep image bytes and comment bodies out of feed responses.
  const page = await posts.aggregate([
    { $match: match }, { $sort: { createdAt: -1, _id: -1 } }, { $limit: pageSize + 1 },
    { $project: { author: 1, text: 1, createdAt: 1, imageMime: 1, likes: 1, commentCount: { $size: '$comments' } } },
  ]).toArray();
  const items = page.slice(0, pageSize);
  const last = items.at(-1);
  res.json({ posts: items.map(present), nextCursor: page.length > pageSize ? `${last.createdAt.getTime()}_${last._id}` : null });
});

app.post('/api/posts', authenticate, writeLimit, upload.single('image'), async (req, res) => {
  const body = text(req.body?.text);
  if (!body && !req.file) return res.status(400).json({ error: 'Add some text or attach an image.' });
  if (body.length > 500) return res.status(400).json({ error: 'Keep posts to 500 characters.' });
  const post = { author: req.user, text: body, likes: [], comments: [], createdAt: new Date() };
  if (req.file) {
    const format = await fileTypeFromBuffer(req.file.buffer).catch(() => undefined);
    if (!imageTypes.has(format?.mime)) return res.status(400).json({ error: 'Choose a JPEG, PNG, WebP or GIF image.' });
    post.image = req.file.buffer;
    post.imageMime = format.mime;
  }
  const result = await posts.insertOne(post);
  res.status(201).json(present({ ...post, _id: result.insertedId }));
});

app.get('/api/posts/:id/image', postId, async (req, res) => {
  const post = await posts.findOne({ _id: req.postId }, { projection: { image: 1, imageMime: 1 } });
  if (!post?.image) return res.status(404).json({ error: 'Image not found.' });
  res.set('Cache-Control', 'public, max-age=86400');
  res.type(post.imageMime).send(Buffer.from(post.image.value()));
});

app.put('/api/posts/:id/like', authenticate, writeLimit, postId, async (req, res) => {
  if (typeof req.body?.liked !== 'boolean') return res.status(400).json({ error: 'Send a valid like status.' });
  const update = req.body.liked ? { $addToSet: { likes: req.user } } : { $pull: { likes: { userId: req.user.userId } } };
  const post = await posts.findOneAndUpdate({ _id: req.postId }, update, { returnDocument: 'after', projection: { likes: 1 } });
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  res.json({ likes: post.likes.map(like => like.username), likeCount: post.likes.length });
});

app.get('/api/posts/:id/comments', postId, async (req, res) => {
  const post = await posts.findOne({ _id: req.postId }, { projection: { comments: 1 } });
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  res.json({ comments: post.comments });
});

app.post('/api/posts/:id/comments', authenticate, writeLimit, postId, async (req, res) => {
  const body = text(req.body?.text);
  if (!body || body.length > 280) return res.status(400).json({ error: 'Write a comment of 1–280 characters.' });
  const comment = { id: new ObjectId().toString(), username: req.user.username, text: body, createdAt: new Date() };
  const post = await posts.findOneAndUpdate(
    { _id: req.postId, [`comments.${maxComments - 1}`]: { $exists: false } },
    { $push: { comments: comment } },
    { returnDocument: 'after', projection: { comments: 1 } },
  );
  if (post) return res.status(201).json({ comment, commentCount: post.comments.length });
  if (await posts.findOne({ _id: req.postId }, { projection: { _id: 1 } })) {
    return res.status(409).json({ error: 'This post has reached its comment limit.' });
  }
  res.status(404).json({ error: 'Post not found.' });
});

app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }));
app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'Images must be 3 MB or smaller.' : 'Check the post text and attach only one image.' });
  }
  if (error.status === 400 || error.status === 413) return res.status(error.status).json({ error: 'Invalid or oversized request.' });
  console.error('Unhandled request error:', error.name, error.code ?? '');
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});

const server = app.listen(port, production ? '0.0.0.0' : '127.0.0.1', () => console.log(`Fieldnote API listening on ${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => client.close()));
}
