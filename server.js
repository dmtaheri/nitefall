const express = require('express');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = 3000;

const registerMatchmaking = require('./matchmaking');

// Serve frontend
app.use(express.static(path.join(__dirname, 'public')));

// Backend health check
app.get('/api/health', (req, res) => {
    res.json({
        service: 'Nitefall',
        status: 'online',
        connectedClients: io.of('/').sockets.size,
        timestamp: new Date().toISOString()
    });
});

// Handle real-time connections
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);

    registerMatchmaking(io, socket);

    socket.on('disconnect', () => {
        console.log('Client disconnected:', socket.id);
    });
});

// Start server
server.listen(PORT, '127.0.0.1', () => {
    console.log(`Nitefall running at http://localhost:${PORT}`);
});