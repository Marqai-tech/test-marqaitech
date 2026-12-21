/**
 * E2E typing-indicator driver — acts as ZqaCaller One.
 * 1. Logs in via the API, fetches the direct room id.
 * 2. Connects socket.io through the Caddy gateway (port 81 / XTransformPort).
 * 3. Joins the room, emits chat:typing true for 4s.
 * 4. (argv[2] === 'send') sends a real message instead — the server must
 *    broadcast typing:false automatically on the message:new path.
 */
const { io } = require('/home/z/my-project/node_modules/socket.io-client');

const BASE = 'http://localhost:3000';
const SOCKET_BASE = 'http://localhost:81';
const EMAIL = 'zqa.caller.1797853085740@marqaitech.com';
const PASSWORD = 'Zqa#Ring2025';

async function main() {
  const mode = process.argv[2] || 'typing';
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const login = await loginRes.json();
  if (!login.token) throw new Error('Login failed: ' + JSON.stringify(login).slice(0, 200));
  console.log('[driver] logged in, token ok');

  const roomsRes = await fetch(`${BASE}/api/collaboration/chat/rooms`, {
    headers: { Authorization: `Bearer ${login.token}` },
  });
  const roomsData = await roomsRes.json();
  const room = (roomsData.rooms || []).find(r => r.members?.some(m => `${m.employee?.firstName || ''}`.includes('ZqaCallee')));
  if (!room) throw new Error('Room not found — rooms: ' + roomsData.rooms?.length);
  console.log('[driver] room id:', room.id);

  // employeeId for the caller (socket handshake)
  const meRes = await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${login.token}` } });
  const me = await meRes.json();
  const employeeId = me?.employee?.id;
  console.log('[driver] caller employeeId:', employeeId);

  const socket = io(`${SOCKET_BASE}/?XTransformPort=3003`, {
    auth: { token: login.token, employeeId },
    transports: ['websocket', 'polling'],
    reconnection: false,
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('socket connect timeout')), 15000);
    socket.on('connect', () => { clearTimeout(t); resolve(); });
    socket.on('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
  console.log('[driver] socket connected:', socket.id);

  socket.emit('room:join', room.id);
  await new Promise(r => setTimeout(r, 400));

  if (mode === 'send') {
    const res = await fetch(`${BASE}/api/collaboration/chat/rooms/${room.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` },
      body: JSON.stringify({ body: 'Hello from the E2E driver — typing indicator must clear now.' }),
    });
    console.log('[driver] message send status:', res.status);
  } else {
    socket.emit('chat:typing', { conversationId: room.id, userName: 'ZqaCaller One', isTyping: true });
    console.log('[driver] chat:typing TRUE emitted — watch the callee browser');
  }

  // Keep the socket alive so the typing state persists server-side.
  await new Promise(r => setTimeout(r, mode === 'send' ? 1500 : 4000));
  socket.disconnect();
  console.log('[driver] done');
  process.exit(0);
}

main().catch(e => { console.error('[driver] FAIL:', e.message); process.exit(1); });
