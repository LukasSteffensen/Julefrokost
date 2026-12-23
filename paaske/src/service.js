// The service layer: the only file in the website that talks to the database.
//
// Every query is written out here and takes its values as parameters. The rest
// of the site can only call these functions, never send SQL of its own.
// test/service-layer.test.js fails if SQL turns up in any other source file.
//
// Limits (one person per dish, no more chairs than needed) are part of the
// queries themselves, so two people tapping at the same moment can't both win.

export function createService(db) {
  const run = async (sql, ...values) => (await db.prepare(sql).bind(...values).run()).meta.changes > 0;
  const first = (sql, ...values) => db.prepare(sql).bind(...values).first();

  return {
    // --- Login ---
    findUserForLogin: (name) =>
      first('SELECT id, password_hash, locked_until FROM users WHERE name = ?', name),

    // After `max` wrong passwords in a row the account pauses until `pauseUntil`.
    recordFailedLogin: (userId, max, pauseUntil) =>
      run(
        `UPDATE users SET
           locked_until = CASE WHEN failed_logins + 1 >= ?2 THEN ?3 ELSE locked_until END,
           failed_logins = CASE WHEN failed_logins + 1 >= ?2 THEN 0 ELSE failed_logins + 1 END
         WHERE id = ?1`,
        userId, max, pauseUntil,
      ),

    async startSession(userId, tokenHash, expiresAt, now) {
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
        db.prepare('UPDATE users SET failed_logins = 0 WHERE id = ?').bind(userId),
        db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(tokenHash, userId, expiresAt),
      ]);
    },

    findSession: (tokenHash, now) =>
      first(
        `SELECT s.expires_at, u.id, u.name, u.icon, u.color, u.must_change, u.is_admin
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
        tokenHash, now,
      ),
    extendSession: (tokenHash, expiresAt) =>
      run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', expiresAt, tokenHash),
    endSession: (tokenHash) => run('DELETE FROM sessions WHERE token_hash = ?', tokenHash),

    // Only while a one-time password is in use.
    chooseFirstPassword: (userId, passwordHash) =>
      run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ? AND must_change = 1', passwordHash, userId),

    // A new one-time password also logs the person out everywhere.
    async resetPassword(userId, passwordHash) {
      const [updated] = await db.batch([
        db.prepare('UPDATE users SET password_hash = ?, must_change = 1, failed_logins = 0, locked_until = 0 WHERE id = ?').bind(passwordHash, userId),
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
      ]);
      return updated.meta.changes > 0;
    },

    // --- People ---
    addUser: (name, icon, color, passwordHash) =>
      run('INSERT INTO users (name, icon, color, password_hash) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', name, icon, color, passwordHash),
    setAvatar: (userId, icon, color) =>
      run('UPDATE users SET icon = ?, color = ? WHERE id = ?', icon, color, userId),

    // --- Everything the page shows ---
    async readAll() {
      const results = await db.batch([
        db.prepare('SELECT id, name, icon, color, is_admin, must_change FROM users ORDER BY name'),
        db.prepare('SELECT id, day, time, created_by FROM date_options ORDER BY day, time'),
        db.prepare('SELECT option_id, user_id, answer FROM date_votes ORDER BY user_id'),
        db.prepare('SELECT id, kind, title, capacity, created_by FROM food_items ORDER BY id'),
        db.prepare('SELECT item_id, user_id FROM food_claims ORDER BY rowid'),
        db.prepare('SELECT id, user_id, title, details FROM games ORDER BY id'),
        db.prepare('SELECT locked_option_id, host_id, address, info FROM party WHERE id = 1'),
        db.prepare('SELECT id, title, amount FROM needs ORDER BY id'),
        db.prepare('SELECT need_id, user_id, amount FROM need_pledges ORDER BY rowid'),
      ]);
      const [users, dates, votes, food, claims, games, party, needs, pledges] = results.map((r) => r.results);
      return { users, dates, votes, food, claims, games, party: party[0], needs, pledges };
    },

    // --- Dates ---
    addDate: (day, time, userId) =>
      run('INSERT INTO date_options (day, time, created_by) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', day, time, userId),
    // Your own suggestion, as long as nobody else has voted on it. Admins can remove any.
    removeDate: (id, userId, isAdmin) =>
      run(
        `DELETE FROM date_options WHERE id = ?1 AND (?3 = 1 OR (created_by = ?2
           AND NOT EXISTS (SELECT 1 FROM date_votes WHERE option_id = ?1 AND user_id <> ?2)))`,
        id, userId, isAdmin,
      ),
    vote: (optionId, userId, answer) =>
      run(
        `INSERT INTO date_votes (option_id, user_id, answer)
         SELECT id, ?2, ?3 FROM date_options WHERE id = ?1
         ON CONFLICT (option_id, user_id) DO UPDATE SET answer = excluded.answer`,
        optionId, userId, answer,
      ),
    // The same answer for every date this person hasn't answered yet.
    voteOnRest: (userId, answer) =>
      run('INSERT INTO date_votes (option_id, user_id, answer) SELECT id, ?1, ?2 FROM date_options WHERE true ON CONFLICT DO NOTHING', userId, answer),
    removeVote: (optionId, userId) =>
      run('DELETE FROM date_votes WHERE option_id = ? AND user_id = ?', optionId, userId),
    lockDate: (optionId) =>
      run('UPDATE party SET locked_option_id = (SELECT id FROM date_options WHERE id = ?) WHERE id = 1', optionId),
    unlockDate: () => run('UPDATE party SET locked_option_id = NULL WHERE id = 1'),

    // --- Food and drinks ---
    addFood: (kind, title, capacity, userId) =>
      run('INSERT INTO food_items (kind, title, capacity, created_by) VALUES (?, ?, ?, ?)', kind, title, capacity, userId),
    removeFood: (id, userId, isAdmin) =>
      run(
        `DELETE FROM food_items WHERE id = ?1 AND (?3 = 1 OR (created_by = ?2
           AND NOT EXISTS (SELECT 1 FROM food_claims WHERE item_id = ?1 AND user_id <> ?2)))`,
        id, userId, isAdmin,
      ),
    // Does nothing when the dish is full.
    claimFood: (itemId, userId) =>
      run(
        `INSERT INTO food_claims (item_id, user_id)
         SELECT f.id, ?2 FROM food_items f
         WHERE f.id = ?1 AND (SELECT COUNT(*) FROM food_claims WHERE item_id = ?1) < f.capacity
         ON CONFLICT DO NOTHING`,
        itemId, userId,
      ),
    releaseFood: (itemId, userId) =>
      run('DELETE FROM food_claims WHERE item_id = ? AND user_id = ?', itemId, userId),

    // --- Entertainment ---
    addGame: (userId, title, details) =>
      run('INSERT INTO games (user_id, title, details) VALUES (?, ?, ?)', userId, title, details),
    editGame: (id, userId, isAdmin, title, details) =>
      run('UPDATE games SET title = ?4, details = ?5 WHERE id = ?1 AND (user_id = ?2 OR ?3 = 1)', id, userId, isAdmin, title, details),
    removeGame: (id, userId, isAdmin) =>
      run('DELETE FROM games WHERE id = ?1 AND (user_id = ?2 OR ?3 = 1)', id, userId, isAdmin),

    // --- Location ---
    becomeHost: (userId) => run('UPDATE party SET host_id = ? WHERE id = 1 AND host_id IS NULL', userId),
    // The address goes with the host. The list of needs stays for the next one.
    withdrawHost: (userId, isAdmin) =>
      run(`UPDATE party SET host_id = NULL, address = '' WHERE id = 1 AND (host_id = ?1 OR ?2 = 1)`, userId, isAdmin),
    editLocation: (userId, isAdmin, address, info) =>
      run('UPDATE party SET address = ?3, info = ?4 WHERE id = 1 AND (host_id = ?1 OR ?2 = 1)', userId, isAdmin, address, info),

    // --- Needs (written by the host or an admin) ---
    addNeed: (userId, isAdmin, title, amount) =>
      run('INSERT INTO needs (title, amount) SELECT ?3, ?4 FROM party WHERE host_id = ?1 OR ?2 = 1', userId, isAdmin, title, amount),
    removeNeed: (id, userId, isAdmin) =>
      run('DELETE FROM needs WHERE id = ?1 AND (?3 = 1 OR EXISTS (SELECT 1 FROM party WHERE host_id = ?2))', id, userId, isAdmin),
    // Does nothing when it would add up to more than is needed.
    pledge: (needId, userId, amount) =>
      run(
        `INSERT INTO need_pledges (need_id, user_id, amount)
         SELECT n.id, ?2, ?3 FROM needs n
         WHERE n.id = ?1 AND ?3 + (SELECT COALESCE(SUM(amount), 0) FROM need_pledges WHERE need_id = ?1 AND user_id <> ?2) <= n.amount
         ON CONFLICT (need_id, user_id) DO UPDATE SET amount = excluded.amount`,
        needId, userId, amount,
      ),
    removePledge: (needId, userId) =>
      run('DELETE FROM need_pledges WHERE need_id = ? AND user_id = ?', needId, userId),
  };
}
