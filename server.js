// ══════════════════════════════════════════════════════════════
//  BWCS — Badshah Wazir Chor Sipahi  |  Real-time Server
//  Node.js + Socket.io + Express  |  Vercel-ready
// ══════════════════════════════════════════════════════════════
const express   = require('express');
const http      = require('http');
const { Server }= require('socket.io');
const path      = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: { origin: '*', methods: ['GET','POST'] },
  transports: ['websocket','polling'],
});

const PORT = process.env.PORT || 3000;

// ── Static files ─────────────────────────────────────────────
app.use(express.static(path.join(__dirname,'public')));
app.get('/',       (_,res) => res.sendFile(path.join(__dirname,'public','player.html')));
app.get('/admin',  (_,res) => res.sendFile(path.join(__dirname,'public','admin.html')));
app.get('/player', (_,res) => res.sendFile(path.join(__dirname,'public','player.html')));
app.get('/health', (_,res) => res.json({ ok:true, rooms:Object.keys(ROOMS).length, players:Object.keys(PLAYERS).length }));

// ── In-Memory State ───────────────────────────────────────────
const PLAYERS = {};
const ADMINS  = {};
const ROOMS   = {};
let   TOTAL_GAMES = 0;

function makeRoom(hostId, hostName, hostAvatar, maxPlayers, rounds, mode) {
  // Keep generating until unique
  let code;
  do { code = String(Math.floor(1000 + Math.random()*9000)); } while (ROOMS[code]);
  ROOMS[code] = {
    code, host:hostId, hostName,
    maxPlayers: maxPlayers||4, rounds: rounds||5, mode: mode||'classic',
    players: [{ id:hostId, name:hostName, avatar:hostAvatar, host:true }],
    status: 'waiting', createdAt: Date.now(),
  };
  return ROOMS[code];
}

function roomPublicData(r) {
  return { code:r.code, hostName:r.hostName, maxPlayers:r.maxPlayers,
           rounds:r.rounds, mode:r.mode, playerCount:r.players.length, status:r.status };
}

function allPublicRooms() {
  return Object.values(ROOMS).filter(r=>r.status==='waiting').map(roomPublicData);
}

function broadcastAdmins(event, data) {
  Object.keys(ADMINS).forEach(id => io.to(id).emit(event, data));
}

function dashStats() {
  return {
    players: Object.keys(PLAYERS).length,
    admins:  Object.keys(ADMINS).length,
    rooms:   Object.keys(ROOMS).length,
    totalGames: TOTAL_GAMES,
    playerList: Object.values(PLAYERS).map(p=>({ name:p.name, avatar:p.avatar, stats:p.stats, screen:p.screen, room:p.room||null })),
    roomList: allPublicRooms(),
  };
}

function ts() { return new Date().toTimeString().slice(0,8); }

function shuffle(arr) {
  for(let i=arr.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1));[arr[i],arr[j]]=[arr[j],arr[i]]; }
  return arr;
}

// ── Socket.io ─────────────────────────────────────────────────
io.on('connection', socket => {
  console.log(`[${ts()}] CONNECT  ${socket.id}`);

  // IDENTIFY
  socket.on('identify', ({ role, profile, stats }) => {
    if (role === 'admin') {
      ADMINS[socket.id] = true;
      console.log(`[${ts()}] ADMIN joined`);
      socket.emit('welcome', { role:'admin', stats:dashStats() });
    } else {
      PLAYERS[socket.id] = {
        id:socket.id, name:profile?.name||'Player',
        avatar:profile?.avatar||'🧔', stats:stats||{}, screen:'home', room:null,
      };
      console.log(`[${ts()}] PLAYER: ${PLAYERS[socket.id].name}`);
      socket.emit('welcome', { role:'player' });
      socket.emit('rooms_list', allPublicRooms());
      broadcastAdmins('player_online', { ts:ts(), player:PLAYERS[socket.id].name, detail:`XP:${stats?.xp||0}`, dashStats:dashStats() });
    }
  });

  // SCREEN CHANGE
  socket.on('screen_change', ({ screen }) => {
    if (PLAYERS[socket.id]) {
      PLAYERS[socket.id].screen = screen;
      broadcastAdmins('player_screen', { socketId:socket.id, name:PLAYERS[socket.id].name, screen, ts:ts() });
    }
  });

  // STATS UPDATE
  socket.on('stats_update', ({ stats, profile }) => {
    if (PLAYERS[socket.id]) {
      PLAYERS[socket.id].stats  = stats;
      PLAYERS[socket.id].name   = profile?.name   || PLAYERS[socket.id].name;
      PLAYERS[socket.id].avatar = profile?.avatar || PLAYERS[socket.id].avatar;
    }
    broadcastAdmins('stats_update', { dashStats:dashStats() });
  });

  // ── ROOMS ────────────────────────────────────────────────────

  socket.on('create_room', ({ maxPlayers, rounds, mode }) => {
    const p = PLAYERS[socket.id];
    if (!p) return socket.emit('error_msg','Pehle identify karo!');
    if (p.room && ROOMS[p.room]) leaveRoom(socket, p.room);

    const room = makeRoom(socket.id, p.name, p.avatar, maxPlayers, rounds, mode);
    p.room = room.code;
    socket.join(room.code);
    socket.emit('room_created', { room:roomPublicData(room), players:room.players });
    io.emit('rooms_list', allPublicRooms());
    broadcastAdmins('live_event', { ts:ts(), type:'room_created', player:p.name, detail:`Room ${room.code} · ${maxPlayers}p · ${rounds}r · ${mode}`, dashStats:dashStats() });
    console.log(`[${ts()}] ROOM ${room.code} created by ${p.name}`);
  });

  socket.on('join_room', ({ code }) => {
    const p = PLAYERS[socket.id];
    if (!p) return socket.emit('error_msg','Pehle identify karo!');
    const room = ROOMS[code];
    if (!room)                          return socket.emit('error_msg','Room nahi mila! Code dobara check karo.');
    if (room.status !== 'waiting')      return socket.emit('error_msg','Is room mein game shuru ho chuka hai!');
    if (room.players.length >= room.maxPlayers) return socket.emit('error_msg','Room bhara hua hai!');

    if (p.room && ROOMS[p.room]) leaveRoom(socket, p.room);
    room.players.push({ id:socket.id, name:p.name, avatar:p.avatar, host:false });
    p.room = code;
    socket.join(code);

    io.to(code).emit('room_update', { players:room.players, room:roomPublicData(room) });
    socket.emit('room_joined', { room:roomPublicData(room), players:room.players });
    io.emit('rooms_list', allPublicRooms());
    broadcastAdmins('live_event', { ts:ts(), type:'player_joined_room', player:p.name, detail:`Room ${code} (${room.players.length}/${room.maxPlayers})`, dashStats:dashStats() });
    console.log(`[${ts()}] ${p.name} joined room ${code}`);
  });

  socket.on('leave_room', () => {
    const p = PLAYERS[socket.id];
    if (p?.room) leaveRoom(socket, p.room);
  });

  function leaveRoom(socket, code) {
    const room = ROOMS[code];
    const p    = PLAYERS[socket.id];
    if (!room) return;
    room.players = room.players.filter(pl=>pl.id!==socket.id);
    if (p) p.room = null;
    socket.leave(code);
    if (room.players.length === 0) {
      delete ROOMS[code];
    } else if (room.host === socket.id) {
      room.host = room.players[0].id;
      room.hostName = room.players[0].name;
      room.players[0].host = true;
      io.to(room.host).emit('you_are_host', { code });
      io.to(code).emit('room_update', { players:room.players, room:roomPublicData(room) });
    } else {
      io.to(code).emit('room_update', { players:room.players, room:roomPublicData(room) });
    }
    io.emit('rooms_list', allPublicRooms());
  }

  socket.on('start_game', () => {
    const p    = PLAYERS[socket.id];
    const code = p?.room;
    const room = ROOMS[code];
    if (!room)                   return socket.emit('error_msg','Room nahi mili!');
    if (room.host !== socket.id) return socket.emit('error_msg','Sirf host start kar sakta hai!');
    if (room.players.length < 4) return socket.emit('error_msg','Kam az kam 4 players chahiye!');

    room.status = 'playing';
    TOTAL_GAMES++;

    const roles = shuffle(['BADSHAH','WAZIR','CHOR','SIPAHI',
      ...Array(Math.max(0, room.players.length-4)).fill('SIPAHI')]);
    room.players.forEach((pl,i) => { pl.role = roles[i]; });

    room.players.forEach(pl => {
      io.to(pl.id).emit('game_started', {
        myRole:  pl.role,
        players: room.players.map(p=>({ name:p.name, avatar:p.avatar, id:p.id, host:p.host })),
        rounds:  room.rounds, mode:room.mode, code,
      });
    });

    io.emit('rooms_list', allPublicRooms());
    broadcastAdmins('live_event', { ts:ts(), type:'game_start', player:p.name, detail:`Room ${code} · ${room.players.length}p · ${room.rounds}r`, dashStats:dashStats() });
    console.log(`[${ts()}] GAME started in room ${code}`);
  });

  socket.on('round_result', ({ round, scores, correct }) => {
    const p = PLAYERS[socket.id];
    if (!p?.room) return;
    io.to(p.room).emit('round_result', { round, scores, correct, from:p.name });
    broadcastAdmins('live_event', { ts:ts(), type:'round_result', player:p.name, detail:`Round ${round} · ${correct?'Sahi':'Galat'}`, dashStats:dashStats() });
  });

  socket.on('game_end', ({ winner, totalRounds, stats }) => {
    const p    = PLAYERS[socket.id];
    const room = ROOMS[p?.room];
    if (PLAYERS[socket.id]) PLAYERS[socket.id].stats = stats;
    if (room) {
      room.status = 'finished';
      setTimeout(()=>{ if(ROOMS[room.code]){ ROOMS[room.code].status='waiting'; io.to(room.code).emit('room_update',{players:ROOMS[room.code].players,room:roomPublicData(ROOMS[room.code])}); io.emit('rooms_list',allPublicRooms()); }}, 5000);
    }
    broadcastAdmins('live_event', { ts:ts(), type:'game_end', player:p?.name||'?', detail:`Winner: ${winner} · Rounds: ${totalRounds}`, dashStats:dashStats() });
  });

  // IN-ROOM CHAT
  socket.on('room_chat', ({ msg }) => {
    const p = PLAYERS[socket.id];
    if (!p?.room || !msg?.trim()) return;
    io.to(p.room).emit('room_chat', { from:p.name, avatar:p.avatar, msg:msg.trim(), ts:ts() });
  });

  // PROFILE CREATED
  socket.on('profile_created', ({ profile, stats }) => {
    if (PLAYERS[socket.id]) {
      PLAYERS[socket.id].name   = profile.name;
      PLAYERS[socket.id].avatar = profile.avatar;
      PLAYERS[socket.id].stats  = stats;
    }
    broadcastAdmins('live_event', { ts:ts(), type:'profile_created', player:profile.name, detail:`${profile.avatar} · ${profile.lang}`, dashStats:dashStats() });
  });

  // LOCAL GAME START (offline mode)
  socket.on('game_start_local', ({ players, rounds, mode, profile }) => {
    TOTAL_GAMES++;
    broadcastAdmins('live_event', { ts:ts(), type:'game_start', player:profile?.name||'?', detail:`${players.length}p · ${rounds}r · ${mode} (offline)`, dashStats:dashStats() });
  });

  // ── ADMIN COMMANDS ───────────────────────────────────────────

  socket.on('admin_announce', ({ msg, target }) => {
    if (!ADMINS[socket.id]) return;
    const dest = target && target !== 'all' ? io.to(target) : io;
    dest.emit('announcement', { msg, ts:ts() });
    broadcastAdmins('live_event', { ts:ts(), type:'admin_announce', player:'Admin', detail:`📢 ${msg}`, dashStats:dashStats() });
    console.log(`[${ts()}] ANNOUNCE: ${msg}`);
  });

  socket.on('admin_kick', ({ socketId }) => {
    if (!ADMINS[socket.id]) return;
    const p = PLAYERS[socketId];
    if (p?.room) leaveRoom({ id:socketId, leave:()=>{}, join:()=>{} }, p.room);
    io.to(socketId).emit('kicked', { msg:'Admin ne aapko remove kar diya.' });
  });

  socket.on('admin_ping', () => {
    if (!ADMINS[socket.id]) return;
    socket.emit('admin_pong', { dashStats:dashStats() });
  });

  // ── DISCONNECT ───────────────────────────────────────────────
  socket.on('disconnect', () => {
    const p = PLAYERS[socket.id];
    if (p) {
      if (p.room) leaveRoom(socket, p.room);
      delete PLAYERS[socket.id];
      broadcastAdmins('player_offline', { name:p.name, ts:ts(), dashStats:dashStats() });
      console.log(`[${ts()}] DISCONNECT: ${p.name}`);
    }
    if (ADMINS[socket.id]) delete ADMINS[socket.id];
  });
});

server.listen(PORT, () => {
  console.log(`\n👑 BWCS Server: http://localhost:${PORT}`);
  console.log(`   Player : http://localhost:${PORT}/player`);
  console.log(`   Admin  : http://localhost:${PORT}/admin\n`);
});

module.exports = app;
