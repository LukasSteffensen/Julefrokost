// The icons and colours people can pick. Used by the page and by the server.
export const ICONS = [
  ['chick', '🐥', 'Kylling'], ['rabbit', '🐰', 'Hare'], ['lamb', '🐑', 'Lam'], ['sailboat', '⛵', 'Sejlbåd'],
  ['anchor', '⚓', 'Anker'], ['tulip', '🌷', 'Tulipan'], ['crab', '🦀', 'Krabbe'], ['egg', '🥚', 'Æg'],
  ['duck', '🦆', 'And'], ['octopus', '🐙', 'Blæksprutte'], ['daffodil', '🌼', 'Påskelilje'], ['fish', '🐟', 'Sild'],
  ['lifebuoy', '🛟', 'Redningskrans'], ['hatching', '🐣', 'Nyklækket'], ['seal', '🦭', 'Sæl'], ['compass', '🧭', 'Kompas'],
  ['beer', '🍺', 'Påskebryg'], ['speedboat', '🚤', 'Speedbåd'], ['whale', '🐳', 'Hval'], ['sun', '🌞', 'Sol'],
].map(([id, emoji, label]) => ({ id, emoji, label }));

export const COLORS = [
  ['daffodil', '#ffcf33', 'Påskelilje'], ['coral', '#ff7a59', 'Koral'], ['lagoon', '#2fb5ad', 'Lagune'], ['lilac', '#b49be8', 'Krokus'],
  ['mint', '#9adbb0', 'Mynte'], ['sky', '#86c5f0', 'Himmel'], ['rose', '#f59ab5', 'Tulipan'], ['sand', '#e3c08f', 'Sand'],
].map(([id, hex, label]) => ({ id, hex, label }));

// The first id that the fewest others have.
export function leastUsed(list, taken) {
  const uses = (item) => taken.filter((t) => t === item.id).length;
  return list.reduce((best, item) => (uses(item) < uses(best) ? item : best)).id;
}
