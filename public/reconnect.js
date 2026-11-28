// Reconnects as soon as the device changes network (Wi-Fi <-> mobile data) or
// comes back from a locked screen, instead of waiting for the old, silently
// dead connection to time out. Used by the phone, the TV and the admin page.
//
// The server pings every 10 s (see pingInterval in server.js), so a connection
// that hasn't heard anything for longer than that is presumed dead.
const STALE_MS = 12_000;

function keepConnected(socket) {
  const statusEl = document.getElementById('status');
  let lastHeard = Date.now();
  const heard = () => { lastHeard = Date.now(); };
  socket.io.on('ping', heard);
  socket.on('connect', heard);
  socket.onAny(heard);

  // Retry quickly: guests are standing there waiting, not a server farm.
  socket.io.reconnectionDelay(500);
  socket.io.reconnectionDelayMax(2000);

  // Drop whatever connection there is and open a fresh one on the new network.
  // Network events often come in bursts, so at most once every 2 seconds.
  let lastForced = 0;
  function reconnectNow() {
    if (Date.now() - lastForced < 2000) return;
    lastForced = Date.now();
    socket.disconnect();
    socket.connect();
  }

  window.addEventListener('online', reconnectNow);
  window.addEventListener('offline', () => {
    if (statusEl) statusEl.textContent = 'Ingen internetforbindelse – venter…';
  });
  // Android Chrome tells us when the network type changes (Wi-Fi <-> mobile).
  navigator.connection?.addEventListener?.('change', reconnectNow);

  // Back to the browser after the screen was locked or another app was used:
  // the connection may have died meanwhile without anyone noticing.
  const checkStale = () => {
    if (!socket.connected || Date.now() - lastHeard > STALE_MS) reconnectNow();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkStale();
  });
  // Page restored from the browser's back/forward cache.
  window.addEventListener('pageshow', (e) => { if (e.persisted) reconnectNow(); });
}
