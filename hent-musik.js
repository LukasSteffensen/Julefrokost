// Downloads the music for the shared screen (public/music/tracks.json) into
// public/music/. Tracks that are already there are skipped, so it is quick to
// run again. Run it with hent-musik.cmd, or: node hent-musik.js
//
// The tracks are by Kevin MacLeod (incompetech.com), licensed CC BY 4.0: free
// to use as long as he is credited, which the TV does in the lobby corner.

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'public', 'music');
const { moods } = JSON.parse(fs.readFileSync(path.join(DIR, 'tracks.json'), 'utf8'));

async function main() {
  let failed = 0;
  for (const [mood, track] of Object.entries(moods)) {
    const file = path.join(DIR, track.file);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) {
      console.log(`  ok        ${track.file}  (${track.title})`);
      continue;
    }
    if (!track.source) {
      console.log(`  MANGLER   ${track.file}  (${mood}): læg selv filen i public/music`);
      failed += 1;
      continue;
    }
    process.stdout.write(`  henter    ${track.file}  (${track.title})... `);
    try {
      const res = await fetch(track.source);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(`${file}.part`, data);
      fs.renameSync(`${file}.part`, file); // never leave half a file behind
      console.log(`${(data.length / 1e6).toFixed(1)} MB`);
    } catch (err) {
      console.log(`fejlede (${err.message})`);
      failed += 1;
    }
  }
  if (failed) {
    console.log(`\n${failed} nummer(e) mangler. Spillet virker stadig, bare uden musik til dem.`);
    process.exitCode = 1;
  }
}

console.log('Musik til skærmen:');
main();
