'use strict';

const express      = require('express');
const http         = require('http');
const { Server }   = require('socket.io');
const helmet       = require('helmet');
const cors         = require('cors');
const rateLimit    = require('express-rate-limit');
const bcrypt       = require('bcryptjs');
const jwt          = require('jsonwebtoken');
const { v4: uuid } = require('uuid');
const crypto       = require('crypto');
const path         = require('path');
const fs           = require('fs');
const low          = require('lowdb');
const FileSync     = require('lowdb/adapters/FileSync');

// ── CONFIG ────────────────────────────────────────────────────────────────────
const PORT       = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || ('vc-' + crypto.randomBytes(32).toString('hex'));
const DB_PATH    = process.env.DB_PATH || path.join(__dirname, 'db.json');

// ── DATABASE (lowdb - pure JS, no native modules) ─────────────────────────────
const adapter = new FileSync(DB_PATH);
const db      = low(adapter);

db.defaults({
  users:    [],   // { id, name, password, contacts:[], createdAt }
  messages: [],   // { id, senderId, receiverId, ciphertext, type, mimeType, sentAt, expiresAt, deleted }
  rooms:    []    // { code, hostName, createdAt, expiresAt, active }
}).write();

// Helpers
const Users    = () => db.get('users');
const Messages = () => db.get('messages');
const Rooms    = () => db.get('rooms');

function getUser(id) { return Users().find({ id }).value(); }
function saveUser(user) {
  const existing = Users().find({ id: user.id }).value();
  if (existing) Users().find({ id: user.id }).assign(user).write();
  else Users().push(user).write();
}

// ── PURGE ─────────────────────────────────────────────────────────────────────
function purge() {
  const now = Math.floor(Date.now() / 1000);
  // Expire messages
  Messages().filter(m => m.expiresAt && m.expiresAt <= now && !m.deleted)
    .each(m => { m.deleted = 1; m.ciphertext = '[deleted]'; }).write();
  // Expire rooms
  Rooms().filter(r => r.expiresAt <= now || !r.active).remove().write();
}
purge(); setInterval(purge, 30_000);

// ── APP ───────────────────────────────────────────────────────────────────────
const app = express();
const srv = http.createServer(app);
app.set('trust proxy', 1);

app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'"], mediaSrc: ["'self'", "blob:"],
  imgSrc: ["'self'", "blob:", "data:"], connectSrc: ["'self'", "ws:", "wss:"]
}}}));
app.use(cors()); app.use(express.json({ limit: '25mb' }));

const limAuth = rateLimit({ windowMs: 15*60*1000, max: 20, message: { error: 'Too many attempts' } });
const limApi  = rateLimit({ windowMs: 60*1000, max: 400 });

function signToken(uid) { return jwt.sign({ sub: uid }, JWT_SECRET, { expiresIn: '7d' }); }
function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'Unauthorized' });
  try { req.userId = jwt.verify(t, JWT_SECRET).sub; next(); }
  catch { res.status(401).json({ error: 'Token expired' }); }
}

// ── AUTH ──────────────────────────────────────────────────────────────────────
app.post('/api/register', limAuth, async (req, res) => {
  const { name, password } = req.body;
  if (!name?.trim() || !password) return res.status(400).json({ error: 'Name and password required' });
  if (name.trim().length > 32)    return res.status(400).json({ error: 'Name too long' });
  if (password.length < 6)        return res.status(400).json({ error: 'Password min 6 chars' });

  let uid, n = 0;
  do { uid = String(Math.floor(10000 + Math.random() * 90000)); }
  while (getUser(uid) && ++n < 200);

  const hash = await bcrypt.hash(password, 12);
  saveUser({ id: uid, name: name.trim(), password: hash, contacts: [], createdAt: Date.now() });
  res.json({ userId: uid, name: name.trim(), token: signToken(uid) });
});

app.post('/api/login', limAuth, async (req, res) => {
  const { userId, password } = req.body;
  const u = getUser(userId);
  if (!u || !await bcrypt.compare(password, u.password))
    return res.status(401).json({ error: 'Invalid ID or password' });
  res.json({ userId: u.id, name: u.name, token: signToken(u.id) });
});

// ── ROOM API (public — no auth needed) ───────────────────────────────────────
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function genCode() {
  return Array.from(crypto.randomBytes(8)).map(b => CHARS[b % CHARS.length]).join('');
}

app.post('/api/room/create', rateLimit({ windowMs: 60*1000, max: 10 }), (req, res) => {
  const { hostName } = req.body;
  if (!hostName?.trim()) return res.status(400).json({ error: 'hostName required' });
  let code, n = 0;
  do { code = genCode(); } while (Rooms().find({ code, active: true }).value() && ++n < 50);
  const now = Math.floor(Date.now() / 1000);
  Rooms().push({ code, hostName: hostName.trim(), createdAt: now, expiresAt: now + 86400, active: true }).write();
  res.json({ code, expiresIn: 86400 });
});

app.get('/api/room/:code', (req, res) => {
  const r = Rooms().find({ code: req.params.code.toUpperCase(), active: true }).value();
  if (!r) return res.status(404).json({ error: 'Room not found or expired' });
  res.json({ code: r.code, hostName: r.hostName });
});

// ── PROTECTED ─────────────────────────────────────────────────────────────────
app.use('/api', limApi, auth);

app.get('/api/me', (req, res) => {
  const u = getUser(req.userId);
  if (!u) return res.status(404).json({ error: 'Not found' });
  res.json({ id: u.id, name: u.name, createdAt: u.createdAt });
});

app.get('/api/user/:id', (req, res) => {
  const u = getUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  res.json({ id: u.id, name: u.name });
});

app.get('/api/contacts', (req, res) => {
  const u = getUser(req.userId);
  const contacts = (u.contacts || []).map(c => {
    const cu = getUser(c.contactId);
    return cu ? { id: cu.id, name: cu.name, nickname: c.nickname, addedAt: c.addedAt } : null;
  }).filter(Boolean);
  res.json(contacts);
});

app.post('/api/contacts', (req, res) => {
  const { contactId, nickname } = req.body;
  if (!contactId) return res.status(400).json({ error: 'contactId required' });
  if (contactId === req.userId) return res.status(400).json({ error: 'Cannot add yourself' });
  const them = getUser(contactId);
  if (!them) return res.status(404).json({ error: 'User not found' });
  const me = getUser(req.userId);
  if (me.contacts?.find(c => c.contactId === contactId)) return res.status(409).json({ error: 'Already added' });
  me.contacts = me.contacts || [];
  me.contacts.push({ contactId, nickname: nickname || null, addedAt: Date.now() });
  saveUser(me);
  res.json({ id: them.id, name: them.name, nickname: nickname || null });
});

app.delete('/api/contacts/:id', (req, res) => {
  const me = getUser(req.userId);
  me.contacts = (me.contacts || []).filter(c => c.contactId !== req.params.id);
  saveUser(me);
  res.json({ ok: true });
});

app.get('/api/messages/:cid', (req, res) => {
  purge();
  const me = req.userId, them = req.params.cid;
  const msgs = Messages().filter(m =>
    !m.deleted && ((m.senderId === me && m.receiverId === them) || (m.senderId === them && m.receiverId === me))
  ).sortBy('sentAt').takeRight(100).value();
  // Map to snake_case for frontend compatibility
  res.json(msgs.map(m => ({
    id: m.id, sender_id: m.senderId, receiver_id: m.receiverId,
    ciphertext: m.ciphertext, type: m.type, mime_type: m.mimeType,
    sent_at: m.sentAt, expires_at: m.expiresAt, deleted: m.deleted
  })));
});

app.post('/api/messages', (req, res) => {
  const { receiverId, ciphertext, type, mimeType, expiresIn } = req.body;
  if (!receiverId || !ciphertext) return res.status(400).json({ error: 'Required fields missing' });
  const now = Math.floor(Date.now() / 1000);
  const id  = uuid();
  const msg = {
    id, senderId: req.userId, receiverId, ciphertext,
    type: type || 'text', mimeType: mimeType || null,
    sentAt: now, expiresAt: expiresIn ? now + Number(expiresIn) : null, deleted: 0
  };
  Messages().push(msg).write();
  res.json({ id, sent_at: now, expires_at: msg.expiresAt });
});

app.delete('/api/messages/:id', (req, res) => {
  const m = Messages().find({ id: req.params.id }).value();
  if (!m) return res.status(404).json({ error: 'Not found' });
  if (m.senderId !== req.userId) return res.status(403).json({ error: 'Forbidden' });
  Messages().find({ id: req.params.id }).assign({ deleted: 1, ciphertext: '[deleted]' }).write();
  res.json({ ok: true });
});



// ── STATIC ────────────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, '../client/public')));
app.get('*', (_, res) => res.sendFile(path.join(__dirname, '../client/public/index.html')));

// ── SOCKET.IO ─────────────────────────────────────────────────────────────────
const io = new Server(srv, { cors: { origin: '*' }, maxHttpBufferSize: 25e6 });
const onlineUsers = new Map();
const rooms       = new Map(); // code -> { host, joiner }

io.use((socket, next) => {
  const { token, mode, roomCode, myName } = socket.handshake.auth;
  if (mode === 'host' || mode === 'guest') {
    if (!roomCode || !myName?.trim()) return next(new Error('roomCode and myName required'));
    socket.mode = mode; socket.roomCode = roomCode.toUpperCase(); socket.myName = myName.trim();
    return next();
  }
  if (!token) return next(new Error('No token'));
  try { socket.userId = jwt.verify(token, JWT_SECRET).sub; socket.mode = 'registered'; next(); }
  catch { next(new Error('Token invalid')); }
});

io.on('connection', socket => {

  // REGISTERED MODE
  if (socket.mode === 'registered') {
    const uid = socket.userId;
    onlineUsers.set(uid, socket.id);
    socket.join('u:' + uid);
    broadcastPresence(uid, true);

    socket.on('disconnect', () => { onlineUsers.delete(uid); broadcastPresence(uid, false); });
    socket.on('msg:send',    p => io.to('u:' + p.to).emit('msg:new', { ...p, from: uid }));
    socket.on('msg:del',     p => io.to('u:' + p.to).emit('msg:del', { id: p.id }));
    socket.on('msg:exp',     p => io.to('u:' + p.to).emit('msg:exp', { id: p.id }));
    socket.on('typing:on',   p => io.to('u:' + p.to).emit('typing:on',  { from: uid }));
    socket.on('typing:off',  p => io.to('u:' + p.to).emit('typing:off', { from: uid }));
    socket.on('presence:req', ({ ids }) => {
      const s = {}; ids.forEach(id => s[id] = onlineUsers.has(id));
      socket.emit('presence:res', s);
    });
    return;
  }

  // ROOM MODE
  const { mode, roomCode: code, myName } = socket;
  if (!rooms.has(code)) rooms.set(code, { host: null, joiner: null });
  const room = rooms.get(code);

  if (mode === 'host') {
    if (room.host) { socket.emit('room:err', 'Host already in room'); socket.disconnect(); return; }
    room.host = socket;
    socket.join('r:' + code);
    socket.emit('room:waiting', { code });
  } else {
    const rExists = Rooms().find({ code, active: true }).value();
    if (!rExists) { socket.emit('room:err', 'Room not found or expired'); socket.disconnect(); return; }
    if (!room.host) { socket.emit('room:err', 'Host not connected yet — try again'); socket.disconnect(); return; }
    if (room.joiner) { socket.emit('room:err', 'Room is full (2/2)'); socket.disconnect(); return; }
    room.joiner = socket;
    socket.join('r:' + code);
    room.host.emit('room:joined', { joinerName: myName });
    socket.emit('room:ready', { hostName: room.host.myName });
  }

  // ECDH key exchange relay — server only relays blobs, never sees shared secret
  socket.on('room:pubkey', ({ pubKey }) => {
    const peer = mode === 'host' ? room.joiner : room.host;
    peer?.emit('room:pubkey', { pubKey, from: myName });
  });

  // Relay encrypted messages — server sees only AES-GCM ciphertext
  socket.on('room:msg', payload => {
    const peer = mode === 'host' ? room.joiner : room.host;
    peer?.emit('room:msg', { ...payload, senderName: myName });
  });

  socket.on('room:typing:on',  () => (mode==='host'?room.joiner:room.host)?.emit('room:typing:on',  { from: myName }));
  socket.on('room:typing:off', () => (mode==='host'?room.joiner:room.host)?.emit('room:typing:off', { from: myName }));

  socket.on('disconnect', () => {
    const peer = mode === 'host' ? room.joiner : room.host;
    peer?.emit('room:ended', { by: myName });
    // Destroy room immediately — both sides disconnected
    if (room.host && room.host !== socket) room.host.disconnect(true);
    if (room.joiner && room.joiner !== socket) room.joiner.disconnect(true);
    rooms.delete(code);
    Rooms().find({ code }).assign({ active: false }).write();
    console.log(`[room] ${myName} left → room ${code} destroyed`);
  });
});

function broadcastPresence(uid, online) {
  const u = getUser(uid);
  (u?.contacts || []).forEach(c => io.to('u:' + c.contactId).emit('presence:upd', { uid, online }));
}

srv.listen(PORT, () => console.log(`\n🔒 VaultChat v2 → http://localhost:${PORT}\n`));
