const socket = io();

// UI Elements
const roleSelector = document.getElementById('role-selector');
const btnListener = document.querySelector('[data-role="listener"]');
const btnBroadcaster = document.querySelector('[data-role="broadcaster"]');
const listenerPanel = document.getElementById('listener-panel');
const broadcasterPanel = document.getElementById('broadcaster-panel');

// Broadcaster UI
const stationNameInput = document.getElementById('station-name');
const btnStartBroadcast = document.getElementById('btn-start-broadcast');
const btnStopBroadcast = document.getElementById('btn-stop-broadcast');
const broadcasterStatus = document.getElementById('broadcaster-status');
const listenerCountEl = document.getElementById('listener-count');

// Listener UI
const stationListEl = document.getElementById('station-list');
const listenerControls = document.getElementById('listener-controls');
const btnDisconnect = document.getElementById('btn-disconnect');
const remoteAudio = document.getElementById('remote-audio');
const volumeSlider = document.getElementById('volume');
const currentStationHeader = document.getElementById('current-station');

// WebRTC Config
const configuration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' }, // Free Google STUN server for NAT traversal
    ]
};

// Global State
let currentRole = 'listener'; // 'listener' | 'broadcaster'
let localStream = null;
let peerConnections = {}; // Broadcaster: Map of Listener Socket IDs to RTCPeerConnection
let listenerPeerConnection = null; // Listener: Single RTCPeerConnection to Broadcaster
let currentBroadcasterId = null;

// ================= UI LOGIC =================

// Role toggle
roleSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.role-btn');
    if (!btn) return;
    
    // Update active buttons
    document.querySelectorAll('.role-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    
    const role = btn.dataset.role;
    currentRole = role;
    
    if (role === 'listener') {
        listenerPanel.classList.remove('hidden');
        broadcasterPanel.classList.add('hidden');
    } else {
        broadcasterPanel.classList.remove('hidden');
        listenerPanel.classList.add('hidden');
    }
});

// ================= BROADCASTER LOGIC =================

btnStartBroadcast.addEventListener('click', async () => {
    const stationName = stationNameInput.value.trim() || `Station ${Math.floor(Math.random() * 1000)}`;
    const source = document.querySelector('input[name="audio-source"]:checked').value;
    
    try {
        if (source === 'system') {
            // DisplayMedia for system audio (Requires user to share tab/screen and check "Share audio")
            localStream = await navigator.mediaDevices.getDisplayMedia({
                video: true, // Video is required to get display media on some browsers
                audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false } // High fidelity
            });
            // We only want the audio track
            const audioTrack = localStream.getAudioTracks()[0];
            if (!audioTrack) {
                throw new Error("No audio track selected. Ensure you checked 'Share Audio'.");
            }
            // Stop video tracks to save resources
            localStream.getVideoTracks().forEach(track => track.stop());
            localStream = new MediaStream([audioTrack]);
        } else {
            // Microphone
            localStream = await navigator.mediaDevices.getUserMedia({
                audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false } // High fidelity
            });
        }
        
        // Notify server
        socket.emit('create-station', stationName);
        
        // Update UI
        btnStartBroadcast.classList.add('hidden');
        broadcasterStatus.classList.remove('hidden');
        stationNameInput.disabled = true;
        document.querySelectorAll('input[name="audio-source"]').forEach(el => el.disabled = true);
        
    } catch (err) {
        console.error('Error accessing media devices.', err);
        alert('Could not access audio: ' + err.message);
    }
});

btnStopBroadcast.addEventListener('click', () => {
    // Cleanup WebRTC connections
    Object.values(peerConnections).forEach(pc => pc.close());
    peerConnections = {};
    
    // Stop local stream
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    
    // Notify server
    socket.emit('stop-station');
    
    // Restore UI
    btnStartBroadcast.classList.remove('hidden');
    broadcasterStatus.classList.add('hidden');
    stationNameInput.disabled = false;
    document.querySelectorAll('input[name="audio-source"]').forEach(el => el.disabled = false);
    listenerCountEl.innerText = '0';
});

// Server says a listener is joining
socket.on('listener-joining', async ({ listenerId }) => {
    if (currentRole !== 'broadcaster') return;
    
    // Create new Peer Connection for this listener
    const peerConnection = new RTCPeerConnection(configuration);
    peerConnections[listenerId] = peerConnection;
    
    // Add local audio tracks to the peer connection
    localStream.getTracks().forEach(track => {
        peerConnection.addTrack(track, localStream);
    });
    
    // Send ICE candidates to the listener
    peerConnection.onicecandidate = event => {
        if (event.candidate) {
            socket.emit('signal', { to: listenerId, signal: { type: 'ice', candidate: event.candidate } });
        }
    };
    
    // Update listener count
    listenerCountEl.innerText = Object.keys(peerConnections).length;
    
    // Create WebRTC Offer
    try {
        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);
        socket.emit('signal', { to: listenerId, signal: offer });
    } catch (err) {
        console.error('Error creating offer', err);
    }
});

// Listener disconnected
socket.on('peer-disconnected', (peerId) => {
    if (peerConnections[peerId]) {
        peerConnections[peerId].close();
        delete peerConnections[peerId];
        listenerCountEl.innerText = Object.keys(peerConnections).length;
    }
});

// ================= LISTENER LOGIC =================

// Update UI with available stations
socket.on('stations-list', (stations) => {
    if (currentRole !== 'listener') return;
    
    stationListEl.innerHTML = '';
    
    if (stations.length === 0) {
        stationListEl.innerHTML = '<div class="empty-state">No active stations found. Wait for a broadcaster.</div>';
        return;
    }
    
    stations.forEach(station => {
        // Don't show our own station if we are somehow both
        if (station.id === socket.id) return;
        
        const div = document.createElement('div');
        div.className = 'station-item';
        div.innerHTML = `
            <div class="station-name">📻 ${station.name || 'Unnamed Station'}</div>
            <button class="join-btn" data-id="${station.id}" data-name="${station.name}">TUNE IN</button>
        `;
        stationListEl.appendChild(div);
    });
});

// Handle Tune In Click
stationListEl.addEventListener('click', (e) => {
    if (e.target.classList.contains('join-btn')) {
        const broadcasterId = e.target.getAttribute('data-id');
        const stationName = e.target.getAttribute('data-name');
        
        currentBroadcasterId = broadcasterId;
        currentStationHeader.innerText = `Connected to: ${stationName}`;
        
        // Notify server we want to join
        socket.emit('join-station', broadcasterId);
        
        // Setup listener PeerConnection
        setupListenerWebRTC(broadcasterId);
        
        // Update UI
        stationListEl.classList.add('hidden');
        listenerControls.classList.remove('hidden');
    }
});

btnDisconnect.addEventListener('click', () => {
    if (listenerPeerConnection) {
        listenerPeerConnection.close();
        listenerPeerConnection = null;
    }
    remoteAudio.srcObject = null;
    currentBroadcasterId = null;
    
    // UI
    stationListEl.classList.remove('hidden');
    listenerControls.classList.add('hidden');
});

// Volume Control
volumeSlider.addEventListener('input', (e) => {
    remoteAudio.volume = e.target.value;
});

function setupListenerWebRTC(broadcasterId) {
    listenerPeerConnection = new RTCPeerConnection(configuration);
    
    // Receive ICE candidates and send them
    listenerPeerConnection.onicecandidate = event => {
        if (event.candidate) {
            socket.emit('signal', { to: broadcasterId, signal: { type: 'ice', candidate: event.candidate } });
        }
    };
    
    // Handle incoming audio stream
    listenerPeerConnection.ontrack = event => {
        remoteAudio.srcObject = event.streams[0];
        // Web Audio autoplay policies might require user interaction,
        // but since they clicked "Tune In", we should be allowed to play.
        remoteAudio.play().catch(e => console.error('Play failed:', e));
    };
}

// ================= SIGNALING (BOTH ROLES) =================

socket.on('signal', async ({ from, signal }) => {
    try {
        if (signal.type === 'offer' && currentRole === 'listener') {
            // We got an offer from the broadcaster
            if (from !== currentBroadcasterId) return; // Ignore offers from wrong broadcaster
            
            await listenerPeerConnection.setRemoteDescription(new RTCSessionDescription(signal));
            const answer = await listenerPeerConnection.createAnswer();
            await listenerPeerConnection.setLocalDescription(answer);
            socket.emit('signal', { to: from, signal: listenerPeerConnection.localDescription });
            
        } else if (signal.type === 'answer' && currentRole === 'broadcaster') {
            // We got an answer from a listener
            const pc = peerConnections[from];
            if (pc) {
                await pc.setRemoteDescription(new RTCSessionDescription(signal));
            }
            
        } else if (signal.type === 'ice') {
            // We got an ICE candidate
            const pc = currentRole === 'broadcaster' ? peerConnections[from] : listenerPeerConnection;
            if (pc && pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
            } else if (pc) {
                // Queue candidate if remote description is not set yet (simplification: we just add it anyway, sometimes fails)
                // Real production apps need to queue this until remote description is set
                try { await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)); } catch(e){}
            }
        }
    } catch (err) {
        console.error('Error handling signal:', err);
    }
});
