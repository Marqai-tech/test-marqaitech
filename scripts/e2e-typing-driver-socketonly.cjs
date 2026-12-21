/**
 * Socket-ONLY typing driver — no REST dependency (works even when the Next
 * dev server is down; the Caddy gateway forwards XTransformPort=3003
 * straight to the realtime service).
 * Usage: node scripts/e2e-typing-driver-socketonly.cjs <tb_token> <roomId> <employeeId> [userName] [mode]
 *   mode = typing (default) | stop | sendmessage(unused here)
 */
const { io } = require('/home/z/my-project/node_modules/socket.io-client');

const [, , token, roomId, employeeId, userNameArg, modeArg] = process.argv;
if (!token || !roomId || !employeeId) {
  console.error('usage: node e2e-typing-driver-socketonly.cjs <token> <roomId> <employeeId> [userName] [typing|stop]');
  process.exit(1);
}
const userName = userNameArg || 'ZqaCaller One';
const mode = modeArg || 'typing';
const holdMs = Number(process.argv[7] || 4500);

const socket = io('http://localhost:81/?XTransformPort=3003', {
  auth: { token, employeeId },
  transports: ['websocket', 'polling'],
  reconnection: false,
});

socket.on('connect', () => {
  console.log('[driver] connected', socket.id);
  socket.emit('room:join', roomId);
  setTimeout(() => {
    socket.emit('chat:typing', { conversationId: roomId, userName, isTyping: mode === 'typing' });
    console.log('[driver] chat:typing emitted', mode, 'for', roomId);
  }, 500);
  setTimeout(() => {
    socket.disconnect();
    console.log('[driver] done');
    process.exit(0);
  }, 500 + holdMs);
});

socket.on('connect_error', (e) => { console.error('[driver] connect_error:', e.message); process.exit(1); });
setTimeout(() => { console.error('[driver] timeout'); process.exit(1); }, 20000);
