const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Serve static files from the public directory
app.use(express.static(path.join(__dirname, 'public')));

// Store active stations
// Key: Socket ID of broadcaster, Value: { name: Station Name, listeners: [Socket IDs] }
const stations = new Map();

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Send the current list of stations to the newly connected user
  socket.emit('stations-list', Array.from(stations.entries()).map(([id, data]) => ({ id, name: data.name })));

  // === Broadcaster Events ===
  socket.on('create-station', (stationName) => {
    stations.set(socket.id, { name: stationName, listeners: [] });
    console.log(`Station created by ${socket.id}: ${stationName}`);
    // Broadcast the updated list to everyone
    io.emit('stations-list', Array.from(stations.entries()).map(([id, data]) => ({ id, name: data.name })));
  });

  socket.on('stop-station', () => {
    stations.delete(socket.id);
    console.log(`Station stopped by ${socket.id}`);
    io.emit('stations-list', Array.from(stations.entries()).map(([id, data]) => ({ id, name: data.name })));
  });

  // === Listener Events ===
  socket.on('join-station', (broadcasterId) => {
    const station = stations.get(broadcasterId);
    if (station) {
      // Notify the broadcaster that someone wants to listen
      io.to(broadcasterId).emit('listener-joining', { listenerId: socket.id });
      console.log(`Listener ${socket.id} joining station ${broadcasterId}`);
    } else {
      socket.emit('error', 'Station not found');
    }
  });

  // === WebRTC Signaling (Offers, Answers, ICE Candidates) ===
  // Relays signal payload from sender to receiver
  socket.on('signal', ({ to, signal }) => {
    io.to(to).emit('signal', { from: socket.id, signal });
  });

  // Handle disconnections
  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    
    // If it was a broadcaster, remove their station
    if (stations.has(socket.id)) {
      stations.delete(socket.id);
      io.emit('stations-list', Array.from(stations.entries()).map(([id, data]) => ({ id, name: data.name })));
    }
    
    // Notify others that this peer disconnected (so they can clean up their peer connections)
    socket.broadcast.emit('peer-disconnected', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
// Note: Local network testing means this server binds to all interfaces (0.0.0.0 is implicit)
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server is running on http://0.0.0.0:${PORT}`);
});
