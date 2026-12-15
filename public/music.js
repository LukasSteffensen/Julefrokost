// Music on the shared screen. Each screen of the game has a mood (moodFor),
// and each mood is one looping track (music/tracks.json). Changing mood fades
// the old track out while the new one fades in.
//
// Browsers don't play sound until someone has clicked on the page. Until then a
// button asks for that click; after it, the music just follows the game.
// The game master turns it on/off and sets the volume from /admin. This screen
// also has its own mute button (bottom left), remembered on this screen.

const music = (() => {
  const FADE_MS = 1500;
  const $ = (id) => document.getElementById(id);

  // Which mood each phase gets. null = quiet, e.g. while answers are revealed.
  function moodFor(state) {
    const p = state.phase;
    if (p === 'lobby') return 'lobby';
    if (p === 'scoreboard' || p === 'showcase' || p.endsWith('-intro') || p === 'toplist-teams') return 'intro';
    if (p === 'question' || p === 'quote' || p === 'guess' || p === 'challenge-write') return 'think';
    if (p === 'challenge-vote') return 'vote';
    if (p === 'toplist-speed' || p === 'friends-play') return 'frenzy';
    if (p === 'toplist-turn') return 'tension';
    if (p === 'finale') return state.finale?.done ? 'winner' : 'finale';
    return null; // reveal, quote-reveal, guess-reveal, challenge-result, toplist-result, toplist-reveal, friends-result
  }

  let config = null; // music/tracks.json
  const players = new Map(); // mood -> { audio, gain, target }
  let mood = null;
  let inLobby = false; // the credit for the music is shown in the lobby
  let enabled = true; // from the game master
  let volume = 0.6; // from the game master, 0-1
  let blocked = false; // the browser wants a click first
  let mutedHere = false;
  try { mutedHere = localStorage.getItem('julefrokost.musicMuted') === '1'; } catch {}

  fetch('/music/tracks.json', { cache: 'no-store' })
    .then((r) => r.json())
    .then((c) => {
      config = c;
      $('music-credit').textContent = c.credit || '';
      apply();
    })
    .catch(() => console.warn('Ingen musik: public/music/tracks.json mangler'));

  function playerFor(name) {
    if (players.has(name)) return players.get(name);
    const track = config?.moods?.[name];
    if (!track) return null;
    const audio = new Audio(`/music/${encodeURIComponent(track.file)}?v=${track.v || ''}`);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0;
    audio.addEventListener('error', () => {
      console.warn(`Musik mangler: public/music/${track.file} (kør hent-musik.cmd)`);
    });
    const pl = { audio, gain: 0, target: 0, level: track.volume ?? 1, missing: false };
    players.set(name, pl);
    return pl;
  }

  function start(pl) {
    const p = pl.audio.play();
    if (!p) return;
    p.then(() => setBlocked(false)).catch((err) => {
      if (err.name === 'NotAllowedError') setBlocked(true);
    });
  }

  function setBlocked(b) {
    blocked = b;
    render();
  }

  // Fades every track towards its target. A timer, not animation frames, so the
  // fades still finish if this tab is in the background.
  let last = 0;
  let timer = 0;
  function tick() {
    const now = performance.now();
    const step = (now - last) / FADE_MS;
    last = now;
    let busy = false;
    const master = enabled && !mutedHere ? volume : 0;
    for (const pl of players.values()) {
      if (pl.gain < pl.target) pl.gain = Math.min(pl.target, pl.gain + step);
      else if (pl.gain > pl.target) pl.gain = Math.max(pl.target, pl.gain - step);
      // Squared, so the fade sounds even to the ear.
      pl.audio.volume = Math.min(1, pl.gain * pl.gain * pl.level * master);
      if (pl.gain !== pl.target) busy = true;
      else if (pl.gain === 0 && !pl.audio.paused) pl.audio.pause();
    }
    if (!busy) { clearInterval(timer); timer = 0; }
  }
  function kick() {
    if (timer) return;
    last = performance.now();
    timer = setInterval(tick, 40);
    tick();
  }

  function apply() {
    if (!config) return;
    const pl = mood && enabled && !mutedHere ? playerFor(mood) : null;
    for (const other of players.values()) if (other !== pl) other.target = 0;
    if (pl) {
      if (pl.audio.paused) {
        if (pl.gain === 0) pl.audio.currentTime = 0; // a new mood starts from the top
        start(pl);
      }
      pl.target = 1;
    }
    kick();
    render();
  }

  function render() {
    const on = enabled && Boolean(config);
    $('music-box').hidden = !on;
    $('music-credit').hidden = !(on && inLobby && config.credit);
    $('music-start').hidden = !(blocked && !mutedHere && mood);
    $('music-mute').textContent = mutedHere ? '🔇' : '🔊';
    $('music-mute').title = mutedHere ? 'Tænd musikken på denne skærm' : 'Sluk musikken på denne skærm';
  }

  // Any click, tap or key on the page is enough for the browser to allow sound.
  // Retried whenever the track that should play is paused, not only after a
  // refused play(), e.g. when the browser never answered the first play().
  function retry() {
    const pl = mood && players.get(mood);
    if (pl && enabled && !mutedHere && pl.target > 0 && pl.audio.paused) start(pl);
  }
  for (const ev of ['pointerdown', 'touchstart', 'keydown']) document.addEventListener(ev, retry, true);

  $('music-start').addEventListener('click', retry);
  $('music-mute').addEventListener('click', () => {
    // While the browser blocks sound, the speaker button starts the music (the
    // click itself did that, above) instead of muting it.
    if (blocked && !mutedHere) return;
    mutedHere = !mutedHere;
    try { localStorage.setItem('julefrokost.musicMuted', mutedHere ? '1' : '0'); } catch {}
    apply();
  });

  return {
    update(state) {
      const s = state.settings || {};
      enabled = s.music !== false;
      volume = Math.max(0, Math.min(100, s.musicVolume ?? 60)) / 100;
      mood = moodFor(state);
      inLobby = state.phase === 'lobby';
      apply();
    },
  };
})();
