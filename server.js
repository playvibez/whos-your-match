const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

// Serve only the three frontend files from the repository root.
// Avoid exposing server.js or package.json as static files.
app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/style.css", (_req, res) => res.sendFile(path.join(__dirname, "style.css")));
app.get("/app.js", (_req, res) => res.sendFile(path.join(__dirname, "app.js")));
app.get("/health", (_req, res) => res.status(200).send("MatchRoom is running"));

const rooms = new Map();
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const makeCode = () => Array.from({length: 6}, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
const cleanName = value => String(value || "").trim().replace(/\s+/g, " ").slice(0, 18);
const getRoom = socket => {
  const code = socket.data.roomCode;
  return code ? rooms.get(code) : undefined;
};
const playersForClient = room => room.players.map(p => ({
  id: p.id, name: p.name, isHost: p.id === room.hostId, connected: p.connected
}));
function sendRoomUpdate(room) {
  io.to(room.code).emit("room:update", {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    players: playersForClient(room),
    currentIndex: room.currentIndex,
    currentPlayer: room.status === "playing" ? room.players[room.currentIndex]?.name : null
  });
}
function sendCommentHistory(socket, room) {
  socket.emit("comments:history", room.comments);
}
function beginRound(room) {
  const target = room.players[room.currentIndex];
  if (!target) return;
  room.status = "playing";
  room.votes[target.id] = {};
  const voters = room.players.filter(p => p.id !== target.id && p.connected);
  io.to(room.code).emit("round:started", {
    player: target.name,
    roundNumber: room.currentIndex + 1,
    totalRounds: room.players.length
  });
  io.to(target.id).emit("round:observer", { player: target.name });
  voters.forEach(p => io.to(p.id).emit("round:can-vote", { player: target.name }));
  sendRoomUpdate(room);
}
function showResults(room) {
  const target = room.players[room.currentIndex];
  if (!target) return;
  const counts = {like: 0, yes: 0, interested: 0, reject: 0};
  for (const vote of Object.values(room.votes[target.id] || {})) {
    if (Object.hasOwn(counts, vote)) counts[vote]++;
  }
  room.status = "results";
  io.to(room.code).emit("round:results", {
    player: target.name,
    counts,
    roundNumber: room.currentIndex + 1,
    totalRounds: room.players.length,
    isLast: room.currentIndex === room.players.length - 1
  });
  sendRoomUpdate(room);
}

io.on("connection", socket => {
  socket.on("room:create", (payload = {}, callback = () => {}) => {
    const name = cleanName(payload.name);
    if (!name) return callback({error: "Enter your name first."});
    let code;
    do { code = makeCode(); } while (rooms.has(code));
    const room = {
      code,
      hostId: socket.id,
      players: [{id: socket.id, name, connected: true}],
      status: "waiting",
      currentIndex: -1,
      votes: {},
      comments: [],
      commentTimes: {}
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    sendCommentHistory(socket, room);
    sendRoomUpdate(room);
    callback({ok: true, code});
  });

  socket.on("room:join", (payload = {}, callback = () => {}) => {
    const code = String(payload.code || "").trim().toUpperCase();
    const name = cleanName(payload.name);
    if (!name) return callback({error: "Enter your name first."});
    const room = rooms.get(code);
    if (!room) return callback({error: "Room not found. Check the code and make sure the host's room is still active."});
    if (room.status !== "waiting") return callback({error: "This game has already started."});
    if (room.players.length >= 30) return callback({error: "This room is full (30 players maximum)."});
    if (room.players.some(p => p.name.toLowerCase() === name.toLowerCase())) {
      return callback({error: "That name is already being used in this room."});
    }
    room.players.push({id: socket.id, name, connected: true});
    socket.data.roomCode = code;
    socket.join(code);
    sendCommentHistory(socket, room);
    sendRoomUpdate(room);
    callback({ok: true, code});
  });

  socket.on("game:start", callback => {
    const room = getRoom(socket);
    if (!room) return callback?.({error: "Room not found. Please create a new room."});
    if (socket.id !== room.hostId) return callback?.({error: "Only the host can start the game."});
    if (room.status !== "waiting") return callback?.({error: "The game has already started."});
    if (room.players.length < 3) return callback?.({error: "At least 3 players are required."});
    room.currentIndex = 0;
    room.votes = {};
    beginRound(room);
    callback?.({ok: true});
  });

  socket.on("vote:submit", (payload = {}, callback = () => {}) => {
    const room = getRoom(socket);
    if (!room || room.status !== "playing") return callback({error: "There is no active voting round."});
    const choice = payload.choice;
    if (!["like", "yes", "interested", "reject"].includes(choice)) return callback({error: "Invalid vote."});
    const target = room.players[room.currentIndex];
    if (!target || target.id === socket.id) return callback({error: "You cannot vote on yourself."});
    const voter = room.players.find(p => p.id === socket.id && p.connected);
    if (!voter) return callback({error: "You are not an active player in this room."});
    room.votes[target.id] ||= {};
    if (room.votes[target.id][socket.id]) return callback({error: "You have already voted this round."});
    room.votes[target.id][socket.id] = choice;
    callback({ok: true});
    const eligible = room.players.filter(p => p.id !== target.id && p.connected);
    const submitted = Object.keys(room.votes[target.id]).length;
    io.to(room.code).emit("round:progress", {submitted, total: eligible.length});
    if (submitted >= eligible.length) showResults(room);
  });

  socket.on("game:next", callback => {
    const room = getRoom(socket);
    if (!room) return callback?.({error: "Room not found. Please create a new room."});
    if (socket.id !== room.hostId) return callback?.({error: "Only the host can continue."});
    if (room.status !== "results") return callback?.({error: "Wait until the results are ready."});
    if (room.currentIndex + 1 >= room.players.length) {
      room.status = "finished";
      io.to(room.code).emit("game:finished", {});
      sendRoomUpdate(room);
      return callback?.({ok: true});
    }
    room.currentIndex++;
    beginRound(room);
    callback?.({ok: true});
  });

  socket.on("comments:post", (payload = {}, callback = () => {}) => {
    const room = getRoom(socket);
    if (!room) return callback({error: "Room not found. Rejoin the room to comment."});
    const message = String(payload.text || "").trim().replace(/\s+/g, " ").slice(0, 160);
    if (!message) return callback({error: "Write a message first."});
    const now = Date.now();
    if (now - (room.commentTimes[socket.id] || 0) < 2500) return callback({error: "Please wait before sending another comment."});
    room.commentTimes[socket.id] = now;
    const comment = {id: crypto.randomUUID(), text: message, author: "Anonymous", at: now};
    room.comments.push(comment);
    if (room.comments.length > 100) room.comments.shift();
    io.to(room.code).emit("comments:new", comment);
    callback({ok: true});
  });

  socket.on("disconnect", () => {
    const room = getRoom(socket);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    player.connected = false;
    if (room.status === "waiting") {
      room.players = room.players.filter(p => p.id !== socket.id);
      if (room.hostId === socket.id) room.hostId = room.players[0]?.id || null;
      if (room.players.length === 0) rooms.delete(room.code);
      else sendRoomUpdate(room);
    } else {
      sendRoomUpdate(room);
      // Keep in-progress game order stable; a disconnected voter is not counted as eligible.
      const target = room.players[room.currentIndex];
      if (room.status === "playing" && target) {
        const eligible = room.players.filter(p => p.id !== target.id && p.connected);
        const submitted = Object.keys(room.votes[target.id] || {}).length;
        if (submitted >= eligible.length) showResults(room);
      }
    }
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`MatchRoom listening on ${PORT}`));
