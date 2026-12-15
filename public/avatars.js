// Player avatars: an icon and a colour each player picks when joining.
// Used by the server (to check a choice) and by every page (to draw them).
(function (root, factory) {
  const Avatars = factory();
  if (typeof module === 'object' && module.exports) module.exports = Avatars;
  else root.Avatars = Avatars;
})(typeof self !== 'undefined' ? self : this, () => {
  // Christmas first, then boats and the sea.
  const ICONS = [
    { id: 'santa', emoji: '🎅', label: 'Julemand' },
    { id: 'mrs-claus', emoji: '🤶', label: 'Julekone' },
    { id: 'elf', emoji: '🧝', label: 'Nisse' },
    { id: 'reindeer', emoji: '🦌', label: 'Rensdyr' },
    { id: 'snowman', emoji: '⛄', label: 'Snemand' },
    { id: 'tree', emoji: '🎄', label: 'Juletræ' },
    { id: 'gift', emoji: '🎁', label: 'Gave' },
    { id: 'bell', emoji: '🔔', label: 'Klokke' },
    { id: 'star', emoji: '⭐', label: 'Stjerne' },
    { id: 'cookie', emoji: '🍪', label: 'Småkage' },
    { id: 'sock', emoji: '🧦', label: 'Julesok' },
    { id: 'candle', emoji: '🕯️', label: 'Kalenderlys' },
    { id: 'snowflake', emoji: '❄️', label: 'Snefnug' },
    { id: 'candy', emoji: '🍬', label: 'Bolsje' },
    { id: 'sailboat', emoji: '⛵', label: 'Sejlbåd' },
    { id: 'speedboat', emoji: '🚤', label: 'Speedbåd' },
    { id: 'ship', emoji: '🚢', label: 'Skib' },
    { id: 'anchor', emoji: '⚓', label: 'Anker' },
    { id: 'lifebuoy', emoji: '🛟', label: 'Redningskrans' },
    { id: 'compass', emoji: '🧭', label: 'Kompas' },
    { id: 'wave', emoji: '🌊', label: 'Bølge' },
    { id: 'crab', emoji: '🦀', label: 'Krabbe' },
    { id: 'fish', emoji: '🐟', label: 'Fisk' },
    { id: 'octopus', emoji: '🐙', label: 'Blæksprutte' },
    { id: 'seal', emoji: '🦭', label: 'Sæl' },
    { id: 'penguin', emoji: '🐧', label: 'Pingvin' },
  ];

  const COLORS = [
    { id: 'red', hex: '#d8433b', label: 'Julerød' },
    { id: 'pine', hex: '#2e8b57', label: 'Grangrøn' },
    { id: 'gold', hex: '#d9a521', label: 'Guld' },
    { id: 'fjord', hex: '#2f6fc8', label: 'Fjordblå' },
    { id: 'navy', hex: '#24407a', label: 'Marineblå' },
    { id: 'sea', hex: '#1a9c9c', label: 'Havgrøn' },
    { id: 'plum', hex: '#8e5bc0', label: 'Blomme' },
    { id: 'gloegg', hex: '#9c2a4f', label: 'Gløgg' },
    { id: 'candy', hex: '#e0609e', label: 'Bolsjelyserød' },
    { id: 'orange', hex: '#e07b2a', label: 'Klementin' },
    { id: 'copper', hex: '#a0623a', label: 'Kobber' },
    { id: 'frost', hex: '#5fa8d3', label: 'Frost' },
  ];

  const iconById = new Map(ICONS.map((i) => [i.id, i]));
  const colorById = new Map(COLORS.map((c) => [c.id, c]));

  // Fill in a missing or unknown choice with the one fewest others have.
  function pick(list, wanted, taken) {
    if (wanted && list.some((x) => x.id === wanted)) return wanted;
    const counts = new Map(list.map((x) => [x.id, 0]));
    for (const t of taken) if (counts.has(t)) counts.set(t, counts.get(t) + 1);
    const fewest = Math.min(...counts.values());
    const free = list.filter((x) => counts.get(x.id) === fewest);
    return free[Math.floor(Math.random() * free.length)].id;
  }

  function choose(wanted, others) {
    const icon = pick(ICONS, wanted?.icon, others.map((o) => o.icon));
    const color = pick(COLORS, wanted?.color, others.map((o) => o.color));
    return { icon, color };
  }

  const emoji = (id) => (iconById.get(id) ?? ICONS[0]).emoji;
  const hex = (id) => (colorById.get(id) ?? COLORS[0]).hex;

  // A round badge with the player's icon on their colour (browser only).
  function badge(player, className = '') {
    const span = document.createElement('span');
    span.className = `avatar ${className}`.trim();
    span.style.setProperty('--avatar', hex(player?.color));
    span.textContent = emoji(player?.icon);
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  return { ICONS, COLORS, choose, emoji, hex, badge };
});
