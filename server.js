
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/style.css", (req, res) => {
  res.sendFile(path.join(__dirname, "style.css"));
});

app.get("/app.js", (req, res) => {
  res.sendFile(path.join(__dirname, "app.js"));
});

app.get("/health", (req, res) => {
  res.status(200).send("MatchRoom is running");
});

const rooms = new Map();
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeCode() {
  return Array.from(
    { length: 6 },
    () => alphabet[crypto.randomInt(alphabet.length)]
  ).join("");
}

function cleanName(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 18);
}

function getRoom(socket) {
  return rooms.get(socket.data.roomCode);
}

function playersForClient(room) {
  return room.players.map(player => ({
    id: player.id,
    name: player.name,
    isHost: player.id === room.hostId,
    connected: player.connected
  }));
}

function sendRoomUpdate(room) {
  io.to(room.code).emit("room:update", {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    players: playersForClient(room),
    currentIndex: room.currentIndex,
    currentPlayer:
      room.status === "playing" || room.status === "results"
        ? room.players[room.currentIndex]?.name
        : null
  });
}

function beginRound(room) {
  const target = room.players[room.currentIndex];

  if (!target) return;

  room.status = "playing";
  room.votes[target.id] = {};

  const roundData = {
    player: target.name,
    roundNumber: room.currentIndex + 1,
    totalRounds: room.players.length
  };

  // Notify everyone that a new round has started.
  io.to(room.code).emit("round:started", roundData);

  // Send individual voting permissions.
  room.players.forEach(player => {
    if (!player.connected) return;

    const playerSocket = io.sockets.sockets.get(player.id);

    if (!playerSocket) return;

    if (player.id === target.id) {
      playerSocket.emit("round:observer", {
        player: target.name
      });
    } else {
      playerSocket.emit("round:can-vote", {
        player: target.name
      });
    }
  });

  sendRoomUpdate(room);
}

function showResults(room) {
  const target = room.players[room.currentIndex];

  if (!target) return;

  const counts = {
    like: 0,
    yes: 0,
    interested: 0,
    reject: 0
  };

  const votes = room.votes[target.id] || {};

  Object.values(votes).forEach(choice => {
    if (Object.prototype.hasOwnProperty.call(counts, choice)) {
      counts[choice]++;
    }
  });

  room.status = "results";

  // Share totals only, never individual voter identities.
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

  // CREATE ROOM
  socket.on("room:create", (payload = {}, callback = () => {}) => {
    const name = cleanName(payload.name);

    if (!name) {
      return callback({ error: "Enter your name first." });
    }

    let code;

    do {
      code = makeCode();
    } while (rooms.has(code));

    const room = {
      code,
      hostId: socket.id,
      players: [{
        id: socket.id,
        name,
        connected: true
      }],
      status: "waiting",
      currentIndex: -1,
      votes: {}
    };

    rooms.set(code, room);

    socket.data.roomCode = code;
    socket.join(code);

    callback({ ok: true, code });

    sendRoomUpdate(room);
  });

  // JOIN ROOM
  socket.on("room:join", (payload = {}, callback = () => {}) => {
    const code = String(payload.code || "")
      .trim()
      .toUpperCase();

    const name = cleanName(payload.name);

    if (!name) {
      return callback({ error: "Enter your name first." });
    }

    const room = rooms.get(code);

    if (!room) {
      return callback({
        error: "Room not found. Check the room code."
      });
    }

    if (room.status !== "waiting") {
      return callback({
        error: "This game has already started."
      });
    }

    if (room.players.length >= 30) {
      return callback({
        error: "Room is full. Maximum 30 players."
      });
    }

    if (room.players.some(
      player => player.name.toLowerCase() === name.toLowerCase()
    )) {
      return callback({
        error: "That name is already being used."
      });
    }

    room.players.push({
      id: socket.id,
      name,
      connected: true
    });

    socket.data.roomCode = code;
    socket.join(code);

    callback({ ok: true, code });

    sendRoomUpdate(room);
  });

  // START GAME
  socket.on("game:start", (payload = {}, callback = () => {}) => {

    // Support both callback argument styles.
    if (typeof payload === "function") {
      callback = payload;
    }

    const room = getRoom(socket);

    if (!room) {
      return callback({ error: "Room not found." });
    }

    if (socket.id !== room.hostId) {
      return callback({
        error: "Only the host can start the game."
      });
    }

    if (room.status !== "waiting") {
      return callback({
        error: "The game has already started."
      });
    }

    const activePlayers = room.players.filter(
      player => player.connected
    );

    if (activePlayers.length < 3) {
      return callback({
        error: "At least 3 players are required."
      });
    }

    room.currentIndex = 0;
    room.votes = {};

    beginRound(room);

    callback({ ok: true });
  });

  // SUBMIT VOTE
  socket.on("vote:submit", (payload = {}, callback = () => {}) => {
    const room = getRoom(socket);

    if (!room || room.status !== "playing") {
      return callback({
        error: "There is no active voting round."
      });
    }

    const choice = payload.choice;

    const validChoices = [
      "like",
      "yes",
      "interested",
      "reject"
    ];

    if (!validChoices.includes(choice)) {
      return callback({
        error: "Invalid vote."
      });
    }

    const target = room.players[room.currentIndex];

    if (!target || target.id === socket.id) {
      return callback({
        error: "You cannot vote on yourself."
      });
    }

    const voter = room.players.find(
      player =>
        player.id === socket.id &&
        player.connected
    );

    if (!voter) {
      return callback({
        error: "You are not an active player."
      });
    }

    room.votes[target.id] ||= {};

    if (room.votes[target.id][socket.id]) {
      return callback({
        error: "You have already voted."
      });
    }

    // Save the vote privately on the server.
    room.votes[target.id][socket.id] = choice;

    callback({ ok: true });

    const eligiblePlayers = room.players.filter(
      player =>
        player.id !== target.id &&
        player.connected
    );

    const submitted = Object.keys(
      room.votes[target.id]
    ).length;

    io.to(room.code).emit("round:progress", {
      submitted,
      total: eligiblePlayers.length
    });

    // Automatically show results when all eligible players vote.
    if (submitted >= eligiblePlayers.length) {
      showResults(room);
    }
  });

  // NEXT PLAYER
  socket.on("game:next", (payload = {}, callback = () => {}) => {

    // Support both callback argument styles.
    if (typeof payload === "function") {
      callback = payload;
    }

    const room = getRoom(socket);

    if (!room) {
      return callback({ error: "Room not found." });
    }

    if (socket.id !== room.hostId) {
      return callback({
        error: "Only the host can continue."
      });
    }

    if (room.status !== "results") {
      return callback({
        error: "Wait until results are ready."
      });
    }

    // Finish after the last player.
    if (room.currentIndex + 1 >= room.players.length) {
      room.status = "finished";

      io.to(room.code).emit("game:finished", {});

      sendRoomUpdate(room);

      return callback({ ok: true });
    }

    // Move to the next player.
    room.currentIndex++;

    beginRound(room);

    callback({ ok: true });
  });

  // PLAYER DISCONNECT
  socket.on("disconnect", () => {
    const room = getRoom(socket);

    if (!room) return;

    const player = room.players.find(
      item => item.id === socket.id
    );

    if (!player) return;

    player.connected = false;

    if (room.status === "waiting") {
      room.players = room.players.filter(
        item => item.id !== socket.id
      );

      if (room.hostId === socket.id) {
        room.hostId = room.players[0]?.id || null;
      }

      if (room.players.length === 0) {
        rooms.delete(room.code);
      } else {
        sendRoomUpdate(room);
      }

      return;
    }

    sendRoomUpdate(room);

    // Disconnected voters are excluded from the required count.
    const target = room.players[room.currentIndex];

    if (room.status === "playing" && target) {
      const eligiblePlayers = room.players.filter(
        item =>
          item.id !== target.id &&
          item.connected
      );

      const submitted = Object.keys(
        room.votes[target.id] || {}
      ).length;

      if (submitted >= eligiblePlayers.length) {
        showResults(room);
      }
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`MatchRoom listening on port ${PORT}`);
});
