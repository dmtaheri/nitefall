const socket = io({ autoConnect: false });
let sessionBootstrapPending = false;
let attemptedSessionRecovery = false;

async function connectWithSession() {
    if (sessionBootstrapPending || socket.connected) return;
    sessionBootstrapPending = true;
    try {
        const response = await fetch('/api/session', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store'
        });
        const result = await response.json();
        if (response.status === 403 && result.error === 'session-banned') {
            showLiveBan(result);
            return;
        }
        if (!response.ok) throw new Error('Session HTTP ' + response.status);
        if (result.status !== 'ready') throw new Error('Unexpected session response');
        socket.connect();
    } catch (error) {
        console.error('Nitefall session initialization failed:', error.message);
    } finally {
        sessionBootstrapPending = false;
    }
}

function initializeNitefall() {
    if (typeof localMatchMode !== 'undefined' && !localMatchMode) return;
    attachLiveMatchmaking(socket);
    console.log('Matchmaking initialized');
    connectWithSession();
}

socket.on('connect', () => {
    attemptedSessionRecovery = false;
    console.log('Connected to Nitefall:', socket.id);
});

socket.on('disconnect', reason => {
    console.log('Disconnected:', reason);
    if (reason === 'io server disconnect') {
        console.info('Your session may have ended. Refresh the page to start a new session.');
    }
});

socket.on('connect_error', error => {
    console.error('Connection failed:', error.message);
    if (error.message === 'SESSION_BANNED') {
        showLiveBan(error.data || {});
        return;
    }
    // Middleware may refuse an expired or missing cookie. Try bootstrap once.
    if (error.message === 'SESSION_REQUIRED' && !attemptedSessionRecovery) {
        attemptedSessionRecovery = true;
        connectWithSession();
    }
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeNitefall, { once: true });
} else {
    initializeNitefall();
}
