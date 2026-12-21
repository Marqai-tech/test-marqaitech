/**
 * Socket-only LISTENER (callee) — prints call:incoming events to prove the
 * Add Teammates dispatcher + in-app ring reach the invitee.
 * Usage: node scripts/e2e-callee-listener.cjs <callee_token> <holdMs>
 */
const { io } = require('/home/z/my-project/node_modules/socket.io-client');
const [, , token, holdMsArg] = process.argv;
const holdMs = Number(holdMsArg || 20000);

const socket = io('http://localhost:81/?XTransformPort=3003', {
  auth: { token, employeeId: 'emp-zqa-1797853085740-zqacallee' },
  transports: ['websocket', 'polling'],
  reconnection: false,
});

socket.on('connect', () => {
  console.log('[listener] connected as callee', socket.id);
});
socket.on('call:incoming', (data) => {
  console.log('[listener] CALL:INCOMING received →', JSON.stringify({
    callId: data.callId, callerName: data.callerName, callType: data.callType,
    roomName: data.roomName || null, provider: data.provider || null, hasJoinUrl: false,
  }));
});
socket.on('disconnect', () => console.log('[listener] disconnected'));
setTimeout(() => { socket.disconnect(); process.exit(0); }, holdMs);
setTimeout(() => { console.error('[listener] connect timeout'); process.exit(1); }, 20000);
