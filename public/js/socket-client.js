const socket = io({ autoConnect: false });

function initializeNitefall() {
    attachLiveMatchmaking(socket);

    console.log('Matchmaking initialized');

    socket.connect();
}

socket.on('connect', () => {
    console.log('Connected to Nitefall:', socket.id);
});

socket.on('disconnect', (reason) => {
    console.log('Disconnected:', reason);
});

socket.on('connect_error', (error) => {
    console.error('Connection failed:', error.message);
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeNitefall, {
        once: true
    });
} else {
    initializeNitefall();
}