require("dotenv").config();

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Tesseract = require("tesseract.js");

const app = express();

// FRICK BINGO API CORS — allow the Telegram Mini App hosting origin.
// The frontend is hosted separately from this Railway API, and sends
// X-Telegram-Init-Data, which requires a successful OPTIONS preflight.
const allowedApiOrigins = new Set([
    "https://frickbingo-production.up.railway.app",
    "https://frickbingo1.enzonic.dev",
    "https://frickbingo.onrender.com",
    "https://frickbingo.vercel.app",
    "https://frickbingo.firofiraoll2.workers.dev"
]);
try {
    if (process.env.WEB_APP_URL) {
        allowedApiOrigins.add(new URL(process.env.WEB_APP_URL).origin);
    }
} catch (error) {
    console.warn("⚠️ WEB_APP_URL is not a valid absolute URL for CORS:", error.message);
}

app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedApiOrigins.has(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        res.setHeader(
            "Access-Control-Allow-Headers",
            "Content-Type, X-Telegram-Init-Data, Authorization"
        );
        res.setHeader("Access-Control-Max-Age", "86400");
    }

    if (req.method === "OPTIONS") {
        return res.sendStatus(origin && !allowedApiOrigins.has(origin) ? 403 : 204);
    }

    next();
});

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = String(process.env.BOT_TOKEN || "").trim();
const WEB_APP_URL = String(process.env.WEB_APP_URL || "").trim();
const ADMIN_CHAT_ID = String(process.env.ADMIN_CHAT_ID || "8880903910").trim();
const ADMIN_IDS = [...new Set([ADMIN_CHAT_ID, "8006029091", "8880903910", "5152548736", ...String(process.env.ADMIN_IDS || "").split(",").map(id => id.trim())].filter(Boolean))];
const PAYMENT_ADDRESS = String(process.env.PAYMENT_ADDRESS || "").trim();
const TELEBIRR_SMS_WEBHOOK_TOKEN = String(process.env.TELEBIRR_SMS_WEBHOOK_TOKEN || "").trim();
const TELEBIRR_ALLOWED_SIM_NUMBER = String(process.env.TELEBIRR_ALLOWED_SIM_NUMBER || "0991929790").trim();
const DATABASE_FILE =
String(process.env.DATABASE_FILE || "frickbingo.db").trim();

const MIN_DEPOSIT = 10;
const MAX_DEPOSIT = 1000;
const MIN_WITHDRAW = 50;
const REFERRAL_PLAY_BONUS = 5;
const NEW_PLAYER_PLAY_BONUS = 10;
const DAILY_LOGIN_BONUS = 10;

const GAME_STAKES = [10, 20];
const MAX_CARDS = 2;

const WIN_RATE = 0.85;
const MIN_PLAYERS = 2;
const COUNTDOWN_SECONDS = 40;

// ============================================================
// SHARED WINNER CLAIM WINDOW
// ============================================================

const winnerClaimTimers = new Map();

const WINNER_CLAIM_WINDOW_MS = 3000;
// ======================================================
// EXPRESS
// ======================================================

// Read Telebirr SMS webhook bodies as raw text first. SMS messages can contain
// literal line breaks, which are invalid inside JSON strings unless escaped.
app.use("/api/webhooks/telebirr-sms", express.text({ type: "*/*", limit: "2mb" }));

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, "public")));

// ======================================================
// DATABASE
// ======================================================

const db = new Database(DATABASE_FILE);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

console.log("✅ Database connected");

// ======================================================
// DATABASE TABLES
// ======================================================

db.exec(`
CREATE TABLE IF NOT EXISTS join_reward_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    reward_type TEXT NOT NULL CHECK(reward_type IN ('channel','group')),
    amount REAL NOT NULL DEFAULT 5,
    claimed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, reward_type),
    FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS join_reward_reminder_state (
    user_id INTEGER PRIMARY KEY,
    last_sent_at INTEGER,
    completed_at INTEGER,
    FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS users (
id INTEGER PRIMARY KEY AUTOINCREMENT,
telegram_id TEXT UNIQUE NOT NULL,
username TEXT DEFAULT '',
first_name TEXT DEFAULT '',
balance REAL NOT NULL DEFAULT 0,
play_balance REAL NOT NULL DEFAULT 0,
created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
language TEXT NOT NULL DEFAULT 'en'
);

CREATE TABLE IF NOT EXISTS bot_settings (
setting_key TEXT PRIMARY KEY,
setting_value TEXT NOT NULL,
updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS referral_rewards (
id INTEGER PRIMARY KEY AUTOINCREMENT,
inviter_user_id INTEGER NOT NULL,
invited_user_id INTEGER NOT NULL UNIQUE,
bonus REAL NOT NULL DEFAULT 5,
created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
FOREIGN KEY(inviter_user_id) REFERENCES users(id),
FOREIGN KEY(invited_user_id) REFERENCES users(id),
CHECK(inviter_user_id != invited_user_id)
);

CREATE TABLE IF NOT EXISTS deposits (
id INTEGER PRIMARY KEY AUTOINCREMENT,
user_id INTEGER NOT NULL,
amount REAL NOT NULL,
reference TEXT NOT NULL,
status TEXT NOT NULL DEFAULT 'pending',
created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
approved_at DATETIME,

FOREIGN KEY(user_id)  
REFERENCES users(id)

);

CREATE TABLE IF NOT EXISTS withdrawals (
id INTEGER PRIMARY KEY AUTOINCREMENT,
user_id INTEGER NOT NULL,
amount REAL NOT NULL,
account_details TEXT NOT NULL,
status TEXT NOT NULL DEFAULT 'pending',
created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
approved_at DATETIME,

FOREIGN KEY(user_id)  
REFERENCES users(id)

);

CREATE TABLE IF NOT EXISTS matches (
id INTEGER PRIMARY KEY AUTOINCREMENT,

stake REAL NOT NULL,  

status TEXT NOT NULL DEFAULT 'WAITING',  

prize_pool REAL NOT NULL DEFAULT 0,  

winner_count INTEGER NOT NULL DEFAULT 0,  

paid INTEGER NOT NULL DEFAULT 0,  

created_at DATETIME DEFAULT CURRENT_TIMESTAMP,  

started_at DATETIME,  

finished_at DATETIME

);

CREATE TABLE IF NOT EXISTS games (
id INTEGER PRIMARY KEY AUTOINCREMENT,

match_id INTEGER,  

user_id INTEGER NOT NULL,  

stake REAL NOT NULL,  

cards INTEGER NOT NULL,  

result TEXT DEFAULT 'STARTED',  

prize REAL NOT NULL DEFAULT 0,  

card_number INTEGER,  

status TEXT NOT NULL DEFAULT 'STARTED',  

play_spent REAL NOT NULL DEFAULT 0,  

main_spent REAL NOT NULL DEFAULT 0,  

created_at DATETIME DEFAULT CURRENT_TIMESTAMP,  

finished_at DATETIME,  

FOREIGN KEY(user_id)  
REFERENCES users(id),  

FOREIGN KEY(match_id) REFERENCES matches(id)

);
`);

db.exec(`
    CREATE TABLE IF NOT EXISTS daily_bonus_claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        claim_date TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 10,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, claim_date),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS eight_hour_bonus_rounds (
        round_key TEXT PRIMARY KEY,
        opens_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'SCHEDULED',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS eight_hour_bonus_claims (
        round_key TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        telegram_id TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 10,
        claimed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(round_key, user_id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS eight_hour_bonus_announcements (
        round_key TEXT NOT NULL,
        stage TEXT NOT NULL,
        sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(round_key, stage)
    );
        CREATE TABLE IF NOT EXISTS weekly_competition_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        week_start TEXT NOT NULL,
        week_end TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        player_name TEXT NOT NULL,
        games_played INTEGER NOT NULL,
        rank INTEGER NOT NULL,
        reward REAL NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0,
        claimed_at DATETIME,
        UNIQUE(week_start, user_id),
        UNIQUE(week_start, rank),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS weekly_competition_announcements (
        week_start TEXT PRIMARY KEY,
        announced_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
`);

db.exec(`
    
    CREATE TABLE IF NOT EXISTS lucky_spin_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        starts_at INTEGER NOT NULL,
        ends_at INTEGER NOT NULL,
        announced INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        completed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS lucky_spin_entries (
        event_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(event_id, user_id),
        FOREIGN KEY(event_id) REFERENCES lucky_spin_events(id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS lucky_spin_winners (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        reward REAL NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(event_id, user_id),
        FOREIGN KEY(event_id) REFERENCES lucky_spin_events(id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS lucky_spin_spins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        result TEXT NOT NULL,
        reward REAL NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(event_id, user_id),
        FOREIGN KEY(event_id) REFERENCES lucky_spin_events(id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    );

CREATE TABLE IF NOT EXISTS telegram_broadcast_deliveries (
        audience TEXT NOT NULL,
        slot_key TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        attempted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        delivered INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (audience, slot_key, recipient_id)
    )
`);

try {
    db.exec(`
        ALTER TABLE games
        ADD COLUMN winner_card_number INTEGER
    `);
} catch (error) {
    // Column already exists; no action needed.
}
// ======================================================
// MIGRATION HELPER
// ======================================================

function addColumnIfMissing(table, column, definition) {
const columns = db
.prepare(`PRAGMA table_info(${table})`)
.all();

const exists = columns.some(  
    c => c.name === column  
);  

if (!exists) {  
    db.exec(`  
        ALTER TABLE ${table}  
        ADD COLUMN ${column} ${definition}  
    `);  

    console.log(  
        `✅ Added column ${table}.${column}`  
    );  
}
}

// ======================================================
// OLD DATABASE COMPATIBILITY
// ======================================================

addColumnIfMissing(
"games",
"match_id",
"INTEGER"
);

addColumnIfMissing(
"games",
"play_spent", 
"REAL NOT NULL DEFAULT 0"
);

addColumnIfMissing(
"games",
"main_spent",
"REAL NOT NULL DEFAULT 0"
);
addColumnIfMissing(
    "games",
    "card_numbers",
    "TEXT NOT NULL DEFAULT '[]'"
);
addColumnIfMissing(
"withdrawals",
"telegram_id",
"TEXT"
);

addColumnIfMissing("deposits", "verified_transaction_ref", "TEXT");
addColumnIfMissing("deposits", "verification_sms", "TEXT");
addColumnIfMissing("deposits", "extracted_date", "TEXT");
addColumnIfMissing("deposits", "extracted_time", "TEXT");
addColumnIfMissing("deposits", "extracted_amount", "REAL");
addColumnIfMissing("deposits", "extracted_reference", "TEXT");
addColumnIfMissing("deposits", "extracted_status", "TEXT");
addColumnIfMissing("deposits", "extracted_from", "TEXT");
addColumnIfMissing("deposits", "extracted_to", "TEXT");
addColumnIfMissing("deposits", "reviewed_by", "TEXT");
addColumnIfMissing("deposits", "review_note", "TEXT");
addColumnIfMissing("deposits", "bonus_amount", "REAL NOT NULL DEFAULT 0");
addColumnIfMissing("daily_bonus_claims", "expired_at", "DATETIME");
addColumnIfMissing("daily_bonus_claims", "expire_if_unplayed", "INTEGER NOT NULL DEFAULT 0");

db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_deposits_verified_transaction_ref
    ON deposits(verified_transaction_ref)
    WHERE verified_transaction_ref IS NOT NULL AND verified_transaction_ref != '';
    CREATE TABLE IF NOT EXISTS deposit_verification_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deposit_id INTEGER NOT NULL,
        action TEXT NOT NULL,
        transaction_ref TEXT,
        player_amount REAL,
        admin_amount REAL,
        admin_id TEXT,
        details TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(deposit_id) REFERENCES deposits(id)
    );
    CREATE TABLE IF NOT EXISTS telebirr_sms_inbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender TEXT NOT NULL,
        message_body TEXT NOT NULL,
        received_date TEXT,
        transaction_ref TEXT,
        amount REAL,
        direction TEXT,
        transaction_status TEXT,
        matched_deposit_id INTEGER,
        processing_status TEXT NOT NULL DEFAULT 'RECEIVED',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_ref)
    );
`);


addColumnIfMissing(
"withdrawals",
"account_details",
"TEXT"
);
addColumnIfMissing(
"matches",
"countdown_started_at",
"DATETIME"
);

addColumnIfMissing(
"matches",
"countdown_seconds",
"INTEGER NOT NULL DEFAULT 30"
);

addColumnIfMissing(
"matches",
"winner_claim_started_at",
"DATETIME"
);

// Recover any claim window left open by an earlier server version.
db.prepare(`
    UPDATE matches
    SET winner_claim_started_at = strftime('%Y-%m-%d %H:%M:%f','now')
    WHERE status = 'CLAIM_WINDOW'
      AND winner_claim_started_at IS NULL
`).run();

addColumnIfMissing(
"matches",
"called_balls",
"TEXT DEFAULT '[]'"
);

addColumnIfMissing(
"matches",
"current_ball",
"TEXT DEFAULT ''"
);

// ======================================================
// HELPERS
// ======================================================

function num(value) {
const n = Number(value);

if (!Number.isFinite(n)) {  
    return 0;  
}  

return Math.round(  
    n * 100  
) / 100;

}

function getSelectedStakeTotal(matchId) {
    const games = db.prepare(`
        SELECT stake, cards, card_numbers
        FROM games
        WHERE match_id = ?
          AND COALESCE(cards, 0) > 0
          AND card_numbers IS NOT NULL
          AND TRIM(card_numbers) != ''
          AND TRIM(card_numbers) != '[]'
    `).all(matchId);

    return games.reduce((total, game) => {
        let selectedCards = [];
        try {
            selectedCards = JSON.parse(game.card_numbers || "[]");
        } catch (error) {
            selectedCards = [];
        }
        if (!Array.isArray(selectedCards) || selectedCards.length === 0) return total;
        return total + Number(game.stake || 0) * selectedCards.length;
    }, 0);
}

function integer(value) {
const n = Number(value);

if (!Number.isInteger(n)) {  
    return null;  
}  

return n;

}

function validStake(stake) {
return GAME_STAKES.includes(
Number(stake)
);
}

function validCards(cards) {
return (
Number.isInteger(Number(cards)) &&
Number(cards) >= 1 &&
Number(cards) <= MAX_CARDS
);

}
// ======================================================
// FIND WAITING MATCH
// ======================================================


const MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL = 50;

function getApprovedDepositTotal(userId) {
    const row = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM deposits
        WHERE user_id = ?
          AND LOWER(status) = 'approved'
    `).get(userId);
    return num(row?.total || 0);
}

function findActiveMatch(stake) {

    return db.prepare(`
        SELECT *
        FROM matches
        WHERE stake = ?
          AND status IN ('WAITING', 'PLAYING', 'CLAIM_WINDOW')
        ORDER BY
            CASE
                WHEN status = 'PLAYING' THEN 0
                WHEN status = 'CLAIM_WINDOW' THEN 1
                WHEN status = 'WAITING' THEN 2
            END,
            id ASC
        LIMIT 1
    `).get(stake);

}
// ======================================================
// GET MATCH COUNTDOWN
// ======================================================

function getMatchCountdown(match) {

    if (!match.countdown_started_at) {
        return COUNTDOWN_SECONDS;
    }

    const started =
        new Date(
            match.countdown_started_at + "Z"
        ).getTime();

    const elapsed =
        Math.floor(
            (Date.now() - started) / 1000
        );

    return Math.max(
        0,
        COUNTDOWN_SECONDS - elapsed
    );

}

// ============================================================
// SERVER-GENERATED BINGO CARDS
// ============================================================

try {

    db.exec(`
        ALTER TABLE games
        ADD COLUMN generated_cards TEXT DEFAULT '{}'
    `);

    console.log(
        "✅ Added generated_cards column to games"
    );

} catch(error) {

    if (
        !String(error.message)
            .toLowerCase()
            .includes("duplicate column")
    ) {

        console.error(
            "❌ generated_cards migration error:",
            error
        );

    }

}


app.get("/api/match/active", auth, (req, res) => {
    try {
        const stake = Number(req.query.stake);

       if (!Number.isFinite(stake) || ![10, 20].includes(stake)) {
            return res.status(400).json({
                success: false,
                error: "Invalid stake"
            });
        }

        // Find an existing active match only.
        // This endpoint never creates a match or charges money.
        const match = findActiveMatch(stake);

        if (!match) {
            return res.json({
                success: true,
                match: null,
                players: []
            });
        }

        // Get every player's selected cards in this match.
        const players = db.prepare(`
            SELECT
                g.id,
                g.user_id,
                g.stake,
                g.cards,
                g.card_numbers,
                u.username,
                u.first_name
            FROM games g
            LEFT JOIN users u ON u.id = g.user_id
            WHERE g.match_id = ?
            ORDER BY g.id ASC
        `).all(match.id);
console.log("🎮 ACTIVE MATCH ID:", match.id);
console.log("👥 PLAYER ROWS:", players.length);

console.log(
    "👤 PAGE 2 — PLAYERS:",
    players.map(p => ({
        userId: p.user_id,
        cards: p.card_numbers
    }))
);

console.log(
    "👤 PLAYERS IN MATCH:",
    players.map(p => ({
        userId: p.user_id,
        cards: p.card_numbers
    }))
);
        const formattedPlayers = players.map(player => {
            let cardNumbers = [];

            try {
                cardNumbers = JSON.parse(player.card_numbers || "[]");
            } catch (error) {
                cardNumbers = [];
            }

            return {
                ...player,
                cardNumbers: Array.isArray(cardNumbers)
                    ? cardNumbers
                    : []
            };
        }).filter(player =>
            Number(player.cards || 0) > 0 &&
            player.cardNumbers.length > 0
        );

        const playerCount = new Set(
            formattedPlayers.map(player => String(player.user_id))
        ).size;

        return res.json({
            success: true,
            match: {
                id: Number(match.id),
                stake: Number(match.stake),
                status: match.status,
                countdown: getMatchCountdown(match),
                playerCount
            },
            players: formattedPlayers
        });

    } catch (error) {
        console.error("ACTIVE MATCH ERROR:", error);

        return res.status(500).json({
            success: false,
            error: "Could not load active match"
        });
    }
});

// ======================================================
// PROCESS WAITING MATCHES
// ======================================================

function processWaitingMatches() {

    try {

        const waitingMatches =
            db.prepare(`
                SELECT *
                FROM matches
                WHERE status = 'WAITING'
                  AND countdown_started_at IS NOT NULL
            `).all();


        for (const match of waitingMatches) {

           
const playerCount = db.prepare(`
    SELECT COUNT(DISTINCT user_id) AS count
    FROM games
    WHERE match_id = ?
      AND COALESCE(cards, 0) > 0
      AND card_numbers IS NOT NULL
      AND TRIM(card_numbers) != ''
      AND TRIM(card_numbers) != '[]'
`).get(match.id).count;


            const countdown =
                getMatchCountdown(match);


            // Countdown still running
            if (countdown > 0) {
                continue;
            }


            // ==================================================
            // ENOUGH PLAYERS → START MATCH
            // ==================================================

            if (playerCount >= MIN_PLAYERS) {

                const result =
                    db.prepare(`
                        UPDATE matches
                        SET
                            status = 'PLAYING',
                            started_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                          AND status = 'WAITING'
                    `).run(
                        match.id
                    );


                if (result.changes === 1) {

                    db.prepare(`
    UPDATE games
    SET status = 'PLAYING'
    WHERE match_id = ?
      AND status = 'WAITING'
`).run(
    match.id
);


                    console.log(
                        `🎮 Match ${match.id} STARTED with ${playerCount} players`
                    );

                }

            }

            // ==================================================
            // NOT ENOUGH PLAYERS → WAIT FOR MORE
            // ==================================================

            else {

                db.prepare(`
                    UPDATE matches
                    SET
                        countdown_started_at =
                            CURRENT_TIMESTAMP,
                        countdown_seconds = ?,
                        status = 'WAITING'
                    WHERE id = ?
                      AND status = 'WAITING'
                `).run(
                    COUNTDOWN_SECONDS,
                    match.id
                );


                console.log(
                    `⏳ Match ${match.id}: only ${playerCount} player(s). Countdown restarted.`
                );

            }

        }

    } catch (error) {

        console.error(
            "❌ MATCH PROCESSOR ERROR:",
            error
        );

    }

}


// ======================================================
// RUN MATCH PROCESSOR EVERY SECOND
// ======================================================

setInterval(
    () => {
        processWaitingMatches();
    },
    1000
);


// ======================================================
// SERVER-CONTROLLED BINGO BALL CALLING
// ======================================================
function processPlayingMatches(){

    try{

        const playingMatches =
            db.prepare(`
                SELECT
                    id,
                    called_balls,
                    current_ball
                FROM matches
                WHERE status = 'PLAYING'
            `).all();


        for(const match of playingMatches){

            // ====================================================
            // MATCH ID
            // ====================================================

            const matchId = Number(match.id);


            // ====================================================
            // LOAD CALLED BALLS
            // ====================================================

            let calledBalls = [];

            try{

                calledBalls =
                    match.called_balls
                        ? JSON.parse(match.called_balls)
                        : [];

            }catch(error){

                console.error(
                    "❌ INVALID CALLED BALLS:",
                    {
                        matchId,
                        calledBalls:
                            match.called_balls
                    }
                );

                calledBalls = [];

            }


            if(!Array.isArray(calledBalls)){
                calledBalls = [];
            }


            calledBalls =
                calledBalls
                    .map(Number)
                    .filter(
                        number =>
                            Number.isInteger(number) &&
                            number >= 1 &&
                            number <= 75
                    );


            // ====================================================
            // FIND AVAILABLE BALLS
            // ====================================================

            const available = [];

            for(
                let number = 1;
                number <= 75;
                number++
            ){

                if(
                    !calledBalls.includes(number)
                ){

                    available.push(number);

                }

            }


            // ====================================================
            // DO NOT FINISH AT 75
            // ====================================================

            if(available.length === 0){

                console.warn(
                    "⚠️ ALL 75 BALLS CALLED — CANCELLING UNFINISHED MATCH AND REFUNDING STAKES:",
                    {
                        matchId,
                        calledCount: calledBalls.length
                    }
                );

                // No winning card was found after all 75 numbers were called.
                // Cancel the abandoned round and return each player's exact
                // wallet contributions. The transaction and status guards make
                // this refund idempotent, even if this processor runs again.
                const refundUnfinishedMatch = db.transaction(() => {
                    const currentMatch = db.prepare(`
                        SELECT status, paid
                        FROM matches
                        WHERE id = ?
                    `).get(matchId);

                    if (
                        !currentMatch ||
                        currentMatch.status !== "PLAYING" ||
                        Number(currentMatch.paid) === 1
                    ) {
                        return { cancelled: false, refundedPlayers: 0, totalRefund: 0 };
                    }

                    const games = db.prepare(`
                        SELECT id, user_id, play_spent, main_spent
                        FROM games
                        WHERE match_id = ?
                    `).all(matchId);

                    let refundedPlayers = 0;
                    let totalRefund = 0;

                    for (const game of games) {
                        const playRefund = num(Math.max(0, Number(game.play_spent || 0)));
                        const mainRefund = num(Math.max(0, Number(game.main_spent || 0)));
                        const refundTotal = num(playRefund + mainRefund);

                        if (refundTotal > 0) {
                            const credit = db.prepare(`
                                UPDATE users
                                SET
                                    play_balance = COALESCE(play_balance, 0) + ?,
                                    balance = COALESCE(balance, 0) + ?
                                WHERE id = ?
                            `).run(playRefund, mainRefund, game.user_id);

                            if (credit.changes !== 1) {
                                throw new Error(`Could not refund game ${game.id} to user ${game.user_id}`);
                            }

                            refundedPlayers += 1;
                            totalRefund = num(totalRefund + refundTotal);
                        }

                        db.prepare(`
                            UPDATE games
                            SET
                                status = 'REFUNDED',
                                result = 'REFUNDED',
                                prize = 0,
                                play_spent = 0,
                                main_spent = 0,
                                finished_at = CURRENT_TIMESTAMP
                            WHERE id = ?
                              AND match_id = ?
                              AND status NOT IN ('PAID', 'WIN', 'REFUNDED')
                        `).run(game.id, matchId);
                    }

                    const cancelled = db.prepare(`
                        UPDATE matches
                        SET
                            status = 'CANCELLED',
                            paid = 1,
                            winner_count = 0,
                            prize_pool = 0,
                            finished_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                          AND status = 'PLAYING'
                          AND paid = 0
                    `).run(matchId);

                    if (cancelled.changes !== 1) {
                        throw new Error(`Could not safely cancel unfinished match ${matchId}`);
                    }

                    return { cancelled: true, refundedPlayers, totalRefund };
                });

                try {
                    const refundResult = refundUnfinishedMatch();
                    console.log("💸 UNFINISHED MATCH REFUND RESULT:", {
                        matchId,
                        ...refundResult
                    });
                } catch (refundError) {
                    console.error("❌ UNFINISHED MATCH REFUND FAILED:", {
                        matchId,
                        error: refundError.message
                    });
                }

                // A cancelled match is no longer active. When players return
                // and start again, the normal flow creates a fresh match.
                continue;

            }


            // ====================================================
            // SELECT NEXT BALL
            // ====================================================

            const index =
                Math.floor(
                    Math.random() *
                    available.length
                );


            const number =
                available[index];


            calledBalls.push(number);


            console.log(
                `🎱 SERVER MATCH ${matchId}: CALLED ${number}`
            );


            // ====================================================
            // CHECK ALL PLAYERS FOR WINNER
            // ====================================================

            let serverWinnerFound = false;


            const activeGames =
                db.prepare(`
                    SELECT
                        id,
                        user_id,
                        card_numbers,
                        status
                    FROM games
                    WHERE match_id = ?
                    AND status = 'PLAYING'
                `).all(matchId);


            for(const game of activeGames){

                let playerCards = [];


                try{

                    playerCards =
                        game.card_numbers
                            ? JSON.parse(
                                game.card_numbers
                              )
                            : [];

                }catch(error){

                    console.error(
                        "❌ INVALID PLAYER CARDS:",
                        {
                            gameId: game.id,
                            cardNumbers:
                                game.card_numbers
                        }
                    );

                    playerCards = [];

                }


                if(!Array.isArray(playerCards)){
                    playerCards = [];
                }


                playerCards =
                    playerCards
                        .map(Number)
                        .filter(
                            cardNumber =>
                                Number.isInteger(
                                    cardNumber
                                ) &&
                                cardNumber >= 1 &&
                                cardNumber <= 200
                        );


                for(
                    const cardNumber
                    of playerCards
                ){

                    const card =
                        generateServerBingoNumbers(
                            cardNumber
                        );


                    const won =
                        isServerWinningCard(
                            card,
                            calledBalls
                        );


                    if(won){

                        console.log(
                            "🏆 SERVER DETECTED WINNER:",
                            {
                                matchId,
                                gameId: game.id,
                                userId: game.user_id,
                                cardNumber,
                                calledCount:
                                    calledBalls.length
                            }
                        );


                        serverWinnerFound = true;

                        break;

                    }

                }


                if(serverWinnerFound){
                    break;
                }

            }


            // ====================================================
            // WINNER FOUND
            // STOP BALL CALLING
            // ENTER CLAIM WINDOW
            // ====================================================

            if(serverWinnerFound){

                const result =
                    db.prepare(`
                        UPDATE matches
                        SET
                            called_balls = ?,
                            current_ball = ?,
                            status = 'CLAIM_WINDOW',
                            winner_claim_started_at = strftime('%Y-%m-%d %H:%M:%f','now')
                        WHERE id = ?
                        AND status = 'PLAYING'
                    `).run(
                        JSON.stringify(
                            calledBalls
                        ),
                        number,
                        matchId
                    );


                if(result.changes === 1){

                    console.log(
                        "🛑 SERVER ENTERED CLAIM WINDOW:",
                        {
                            matchId,
                            currentBall: number,
                            calledCount:
                                calledBalls.length
                        }
                    );

                }


                // Do NOT process this match again
                // during this timer cycle.
                continue;

            }


            // ====================================================
            // NO WINNER
            // SAVE BALL
            // ====================================================

            const result =
                db.prepare(`
                    UPDATE matches
                    SET
                        called_balls = ?,
                        current_ball = ?
                    WHERE id = ?
                    AND status = 'PLAYING'
                `).run(
                    JSON.stringify(
                        calledBalls
                    ),
                    number,
                    matchId
                );


            if(result.changes === 1){

                console.log(
                    `✅ MATCH ${matchId} SAVED BALL ${number} — TOTAL ${calledBalls.length}`
                );

            }else{

                console.warn(
                    "⚠️ BALL SAVE FAILED:",
                    {
                        matchId,
                        number
                    }
                );

            }

        }


    }catch(error){

        console.error(
            "❌ SERVER BALL CALLING ERROR:",
            error
        );

    }

}


// ========================================================
// EXPIRE UNCLAIMED WINNERS AND RESUME THE MATCH
// ========================================================

function processExpiredWinnerClaimWindows() {
    try {
        const expiredMatches = db.prepare(`
            SELECT id, called_balls
            FROM matches
            WHERE status = 'CLAIM_WINDOW'
              AND winner_claim_started_at IS NOT NULL
              AND (julianday('now') - julianday(winner_claim_started_at)) * 86400000 >= ?
        `).all(WINNER_CLAIM_WINDOW_MS);

        for (const match of expiredMatches) {
            const matchId = Number(match.id);

            const claimedWinner = db.prepare(`
                SELECT COUNT(*) AS count
                FROM games
                WHERE match_id = ?
                  AND result = 'WIN'
                  AND status IN ('WIN', 'PAID')
            `).get(matchId).count;

            // A player returned and claimed during the window.
            // Complete the payout even if the in-memory timer was lost.
            if (claimedWinner > 0) {
                const currentMatch = db.prepare(`
                    SELECT paid FROM matches WHERE id = ?
                `).get(matchId);

                if (currentMatch && Number(currentMatch.paid) !== 1) {
                    const payout = finalizeMatchPayout(matchId);
                    console.log("💰 CLAIM-WINDOW PAYOUT:", { matchId, payout });
                }
                continue;
            }

            // Do not disqualify players who are offline when this short
            // claim window expires. Keep every unclaimed game PLAYING so
            // the owner can reconnect and submit a claim against the full
            // called-ball history. The server validates the card again
            // in /api/game/finish, and payout remains locked after paid=1.

            // Continue calling balls for the remaining active players.
            db.prepare(`
                UPDATE matches
                SET status = 'PLAYING',
                    winner_claim_started_at = NULL
                WHERE id = ?
                  AND status = 'CLAIM_WINDOW'
                  AND paid = 0
            `).run(matchId);

            console.log("▶️ RESUMED MATCH AFTER MISSED CLAIM:", matchId);
        }
    } catch (error) {
        console.error("❌ EXPIRED WINNER CLAIM PROCESSOR ERROR:", error);
    }
}

// ========================================================
// GENERATE NEXT BALL EVERY 3 SECONDS
// ========================================================

setInterval(
    processPlayingMatches,
    3000
);

setInterval(
    processExpiredWinnerClaimWindows,
    500
);
// ======================================================
// TELEGRAM INIT DATA
// ======================================================

function verifyTelegramInitData(initData) {

if (!BOT_TOKEN) {  
    throw new Error(  
        "BOT_TOKEN is not configured"  
    );  
}  

if (!initData) {  
    throw new Error(  
        "Telegram authentication data missing"  
    );  
}  

const params = new URLSearchParams(  
    initData  
);  

const hash = params.get("hash");  

if (!hash) {  
    throw new Error(  
        "Telegram hash missing"  
    );  
}  

params.delete("hash");  

const dataCheckString =  
    [...params.entries()]  
        .sort(  
            ([a], [b]) =>  
                a.localeCompare(b)  
        )  
        .map(  
            ([key, value]) =>  
                `${key}=${value}`  
        )  
        .join("\n");  

const secretKey =  
    crypto  
        .createHmac(  
            "sha256",  
            "WebAppData"  
        )  
        .update(BOT_TOKEN)  
        .digest();  

const calculatedHash =  
    crypto  
        .createHmac(  
            "sha256",  
            secretKey  
        )  
        .update(dataCheckString)  
        .digest("hex");  

if (  
    calculatedHash.length !==  
    hash.length  
) {  
    throw new Error(  
        "Invalid Telegram authentication"  
    );  
}  

if (  
    !crypto.timingSafeEqual(  
        Buffer.from(calculatedHash),  
        Buffer.from(hash)  
    )  
) {  
    throw new Error(  
        "Invalid Telegram authentication"  
    );  
}  

const userString =  
    params.get("user");  

if (!userString) {  
    throw new Error(  
        "Telegram user missing"  
    );  
}  

return JSON.parse(  
    userString  
);

}

// ======================================================
// GET TELEGRAM USER
// ======================================================

function getTelegramUser(req) {

const initData =  
    req.headers[  
        "x-telegram-init-data"  
    ];  

return verifyTelegramInitData(  
    initData  
);

}

// ======================================================
// FIND / CREATE USER
// ======================================================

function getOrCreateUser(telegramUser, referralTelegramId = null) {

    const telegramId = String(telegramUser.id);
    let user = db.prepare(`
        SELECT * FROM users WHERE telegram_id = ?
    `).get(telegramId);

    if (!user) {
        const referralId = String(referralTelegramId || "").trim();

        user = db.transaction(() => {
            // Grant the signup bonus only when this request creates the account.
            const inserted = db.prepare(`
                INSERT OR IGNORE INTO users (
                    telegram_id, username, first_name, play_balance
                )
                VALUES (?, ?, ?, ?)
            `).run(
                telegramId,
                telegramUser.username || "",
                telegramUser.first_name || "",
                NEW_PLAYER_PLAY_BONUS
            );

            const newUser = db.prepare(`
                SELECT * FROM users WHERE telegram_id = ?
            `).get(telegramId);

            // Pay the inviter only for a genuinely new account and only once.
            if (inserted.changes === 1 && referralId && referralId !== telegramId) {
                const inviter = db.prepare(`
                    SELECT id FROM users WHERE telegram_id = ?
                `).get(referralId);

                if (inviter && inviter.id !== newUser.id) {
                    const reward = db.prepare(`
                        INSERT OR IGNORE INTO referral_rewards (
                            inviter_user_id, invited_user_id, bonus
                        )
                        VALUES (?, ?, ?)
                    `).run(inviter.id, newUser.id, REFERRAL_PLAY_BONUS);

                    if (reward.changes === 1) {
                        db.prepare(`
                            UPDATE users
                            SET play_balance = COALESCE(play_balance, 0) + ?
                            WHERE id = ?
                        `).run(REFERRAL_PLAY_BONUS, inviter.id);
                    }
                }
            }

            return newUser;
        })();
    } else {
        db.prepare(`
            UPDATE users
            SET username = ?, first_name = ?
            WHERE id = ?
        `).run(
            telegramUser.username || "",
            telegramUser.first_name || "",
            user.id
        );

        user = db.prepare(`
            SELECT * FROM users WHERE id = ?
        `).get(user.id);
    }

    return user;
}

// PLAYER LANGUAGE PREFERENCE
try {
    const columns = db.prepare("PRAGMA table_info(users)").all();
    if (!columns.some(column => column.name === "language")) {
        db.exec("ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en'");
    }
} catch (error) {
    console.error("LANGUAGE MIGRATION ERROR:", error.message);
}
const SUPPORTED_LANGUAGES = ["en", "am", "om", "ti"];
function playerLanguage(telegramId) {
    // Normal bot interactions follow each player's saved language preference.
    const user = telegramId ? getUserByTelegramId(telegramId) : null;
    return normalizeLanguage(user?.language || "en");
}
function playerText(telegramId, key, values = {}) {
    const lang = playerLanguage(telegramId);
    const messages = {
        openGame: { en: "🎮 FRICK BINGO — PLAY", am: "🎮 FRICK BINGO ተጫወት", om: "🎮 FRICK BINGO TAPHI", ti: "🎮 FRICK BINGO ተጻወት" },
        playPrompt: { en: "🎮 Frick Bingoን ለመክፈት ከታች ይጫኑ።", am: "🎮 Frick Bingoን ለመክፈት ከታች ይጫኑ።", om: "🎮 Frick Bingo banuuf armaan gadii tuqaa.", ti: "🎮 Frick Bingo ንምኽፋት ኣብ ታሕቲ ጠውቑ።" },
        openSpin: { en: "🍀 የዕድል ጎማውን ክፈት", am: "🍀 የዕድል ጎማ ክፈት", om: "🍀 LUCKY SPIN BANI", ti: "🍀 LUCKY SPIN ክፈት" },
        depositChoose: {
            en: "Choose your deposit payment method:",
            am: "የተቀማጭ ክፍያ ዘዴዎን ይምረጡ።",
            om: "Mala kaffaltii maallaqa galchuu filadhaa:",
            ti: "ኣገባብ ክፍሊት ተቐማጢ ምረጹ:"
        },
        depositAccountInfo: {
            en: "1. Send your deposit to this {method} account:\n\nName: Firaol\nPhone: 0991929790",
            am: "1. ተቀማጭ ገንዘብዎን ወደዚህ {method} አካውንት ይላኩ፦\n\nስም፦ Firaol\nስልክ፦ 0991929790",
            om: "1. Maallaqa keessan gara herrega {method} kanaatti ergaa:\n\nMaqaa: Firaol\nBilbila: 0991929790",
            ti: "1. ተቐማጢ ገንዘብኩም ናብዚ {method} ሕሳብ ስደዱ፦\n\nስም፦ Firaol\nተሌፎን፦ 0991929790"
        },
        depositEnter: {
            en: "2. Copy the phone number using the button, then tap Continue and enter the amount you sent (minimum {min} ETB).",
            am: "2. ከታች ያለውን ቁልፍ በመጫን ስልክ ቁጥሩን ኮፒ ያድርጉ፤ ከዚያ Continue በመጫን የላኩትን መጠን ያስገቡ (ቢያንስ {min} ETB)።",
            om: "2. Lakkoofsa bilbilaa buttoniin copy godhaa; achiis Continue tuqaa fi maallaqa ergitan galchaa (xiqqaate {min} ETB).",
            ti: "2. ቁጽሪ ተሌፎን ብኣብ ታሕቲ ዘሎ ቁልፊ ቅዳሕዎ፤ ድሕሪኡ Continue ጠውቑ እሞ ዝሰደድኩምዎ መጠን ኣእትዉ (ብውሑዱ {min} ETB)።"
        },
        depositCopyPhone: {
            en: "📋 Copy phone number",
            am: "📋 የስልክ ቁጥሩን ኮፒ ያድርጉ",
            om: "📋 Lakkoofsa bilbilaa copy godhaa",
            ti: "📋 ቁጽሪ ተሌፎን ቅዳሕ",
        },
        depositContinue: {
            en: "Continue",
            am: "ቀጥል",
            om: "Itti fufi",
            ti: "ቀጽል"
        },
        depositEnterAmount: {
            en: "💰 Enter the amount you sent. Minimum deposit: {min} ETB.",
            am: "💰 የላኩትን ገንዘብ መጠን ያስገቡ። ዝቅተኛው ተቀማጭ: {min} ETB።",
            om: "💰 Maallaqa ergitan galchaa. Maallaqa galchuu xiqqaan: {min} ETB.",
            ti: "💰 መጠን እቲ ዝሰደድኩምዎ ገንዘብ ኣእትዉ። ዝተሓተ ተቐማጢ: {min} ETB።"
        },
        depositSend: {
            en: "1. Send your deposit to this {method} account:\n\nName: Firaol\nPhone: 0991929790\n\n2. Enter the amount sent (minimum {min} ETB).",
            am: "1. ተቀማጭ ገንዘብዎን ወደዚህ {method} አካውንት ይላኩ፦\n\nስም፦ Firaol\nስልክ፦ 0991929790\n\n2. የላኩትን መጠን ያስገቡ (ቢያንስ {min} ETB)።",
            om: "1. Maallaqa keessan gara herrega {method} kanaatti ergaa:\n\nMaqaa: Firaol\nBilbila: 0991929790\n\n2. Maallaqa ergitan galchaa (xiqqaate {min} ETB).",
            ti: "1. ተቐማጢ ገንዘብኩም ናብዚ {method} ሕሳብ ስደዱ፦\n\nስም፦ Firaol\nተሌፎን፦ 0991929790\n\n2. ዝሰደድኩምዎ መጠን ኣእትዉ (ብውሑዱ {min} ETB)።"
        },
        depositAmountInvalid: {
            en: "❌ Enter a valid amount of at least {min} ETB.",
            am: "❌ ቢያንስ {min} ETB የሆነ ትክክለኛ መጠን ያስገቡ።",
            om: "❌ Maallaqa sirrii xiqqaate {min} ETB galchaa.",
            ti: "❌ ብውሑዱ {min} ETB ዝኾነ ቅኑዕ መጠን ኣእትዉ።"
        },
        depositSmsPrompt: {
            en: "3. Paste the full payment SMS / confirmation you received from {method}, or upload a screenshot of the payment you made.",
            am: "3. ከ{method} የደረሰዎትን ሙሉ የክፍያ SMS / ማረጋገጫ እዚህ ይለጥፉ፤ ወይንም የላኩትን ክፍያ ስክሪንሹት ይጫኑ።",
            om: "3. SMS kaffaltii / mirkaneessa {method} irraa argattan guutuu asitti maxxansaa; yookaan suuraa iskiriinii kaffaltii raawwattan olkaa'aa.",
            ti: "3. ካብ {method} ዝተቐበልኩምዎ ምሉእ SMS ክፍሊት / መረጋገጺ ኣብዚ ለጥፉ፤ ወይ ስክሪንሾት ናይቲ ዝፈጸምኩምዎ ክፍሊት ስቐሉ።"
        },
        depositSmsInvalid: {
            en: "❌ Please paste the full payment SMS or confirmation.",
            am: "❌ እባክዎ ሙሉ የክፍያ SMS ወይም ማረጋገጫ ይለጥፉ።",
            om: "❌ Maaloo SMS kaffaltii ykn mirkaneessa guutuu maxxansaa.",
            ti: "❌ በጃኹም ምሉእ SMS ክፍሊት ወይ መረጋገጺ ለጥፉ።"
        },
        depositMissingUser: {
            en: "❌ Player account not found. Please use /start.",
            am: "❌ የተጫዋች መለያው አልተገኘም። /start ይጠቀሙ።",
            om: "❌ Herregni taphataa hin argamne. /start fayyadamaa.",
            ti: "❌ ኣካውንት ተጻዋታይ ኣይተረኽበን። /start ተጠቀሙ።"
        },
        depositReceived: {
            en: "✅ Your deposit request has been received.\n\n💰 መጠን፦ {amount} ETB\n📌 Status: PENDING\n\n⏳ The amount will be added to your Play Wallet after admin approval.",
            am: "✅ የተቀማጭ ጥያቄዎ ደርሶናል።\n\n💰 መጠን፦ {amount} ETB\n📌 ሁኔታ፦ በመጠባበቅ ላይ\n\n⏳ አስተዳዳሪው ካጸደቀው በኋላ ገንዘቡ ወደ Play Wallet ይገባል።",
            om: "✅ Gaaffiin maallaqa galchuu keessan nu gaheera.\n\n💰 Baay’ina: {amount} ETB\n📌 Haala: EEGGAA JIRA\n\n⏳ Erga admin mirkaneessee booda Play Wallet keessan keessa seena.",
            ti: "✅ ሕቶ ተቐማጢኹም ተቐቢልናዮ።\n\n💰 መጠን፦ {amount} ETB\n📌 ኩነታት፦ ይጽበ ኣሎ\n\n⏳ ኣማሓዳሪ ምስ ኣጽደቖ ገንዘብ ናብ Play Wallet ይኣቱ።"
        },
        depositMismatch: {
            en: "❌ Deposit not submitted. Your payment SMS does not match the amount or required transaction details. Please check that you pasted the complete successful incoming Telebirr SMS and that the SMS amount exactly matches the amount entered, then correct it and try again.",
            am: "❌ ተቀማጭ ጥያቄው አልተላከም። የክፍያ SMSዎ ከገቡት መጠን ወይም ከሚያስፈልጉ የግብይት መረጃዎች ጋር አይዛመድም። ሙሉና የተሳካ ገቢ የቴሌብር SMS መሆኑን እና በSMS ያለው መጠን ካስገቡት መጠን ጋር በትክክል መመሳሰሉን ያረጋግጡ፤ ከዚያ አስተካክለው እንደገና ይሞክሩ።",
            om: "❌ Gaaffiin maallaqa galchuu hin ergamne. SMS kaffaltii keessan maallaqa galchitan ykn odeeffannoo daldalaa barbaachisu waliin wal hin simu. SMS Telebirr guutuu, milkaa'aa fi maallaqa seenee ta'uu isaa, akkasumas maallaqni SMS keessa jiru maallaqa galchitan wajjin sirriitti walqixa ta'uu mirkaneessaa; sirreessitanii irra deebi'aa.",
            ti: "❌ ሕቶ ተቐማጢ ኣይተላእከን። SMS ክፍሊትኩም ምስ ዝኣተወ መጠን ወይ ዘድሊ ሓበሬታ ግብይት ኣይሰማማዕን። ምሉእን ዝተዛዘመን ናይ ገቢ Telebirr SMS ምዃኑን ኣብ SMS ዘሎ መጠን ምስ ዝኣተኹሞ መጠን ብትኽክል ምስምማዑን ኣረጋግጹ፤ ኣስተኻኺልኩም ደጊምኩም ፈትኑ።"
        },
        depositDuplicate: {
            en: "❌ Deposit rejected automatically. This Telebirr transaction reference has already been submitted (Request #{requestId}). Each reference can be used only once. Please submit a new genuine payment reference.",
            am: "❌ ተቀማጭ ገንዘቡ በራስ-ሰር ተከልክሏል። ይህ የቴሌብር ግብይት መለያ ቁጥር ከዚህ በፊት ቀርቧል (የጥያቄ ቁጥር #{requestId})። እያንዳንዱ መለያ ቁጥር አንድ ጊዜ ብቻ መጠቀም ይቻላል። እባክዎ አዲስና ትክክለኛ የክፍያ መለያ ቁጥር ያስገቡ።",
            om: "❌ Gaaffiin maallaqa galchuu ofumaan didameera. Lakkoofsi wabii daldala Telebirr kun duraan dhiyaateera (Lakkoofsa gaaffii #{requestId}). Lakkoofsi wabii tokko yeroo tokko qofa fayyadamuun ni danda’ama. Maaloo lakkoofsa wabii kaffaltii haaraa fi dhugaa galchaa.",
            ti: "❌ ሕቶ ተቐማጢ ብኣውቶማቲክ ተነጺጉ። እዚ መለለዪ ቁጽሪ ግብይት Telebirr ቅድሚ ሕጂ ቀሪቡ እዩ (ቁጽሪ ሕቶ #{requestId})። ነፍሲ ወከፍ መለለዪ ቁጽሪ ሓንሳብ ጥራይ ክጥቀመሉ ይከኣል። በጃኹም ሓድሽን ቅኑዕን መለለዪ ቁጽሪ ክፍሊት ኣእትዉ።"
        }
    };
    let message = (messages[key] && messages[key][lang]) || messages[key]?.en || key;
    for (const [name, value] of Object.entries(values)) message = message.replaceAll("{" + name + "}", String(value));
    return message;
}
const LANGUAGE_NAMES = { en: "English", am: "አማርኛ", om: "Afaan Oromoo", ti: "ትግርኛ" };
function normalizeLanguage(value) {
    const code = String(value || "en").toLowerCase();
    return SUPPORTED_LANGUAGES.includes(code) ? code : "en";
}
function setPlayerLanguage(telegramId, language) {
    const code = normalizeLanguage(language);
    db.prepare("UPDATE users SET language = ? WHERE telegram_id = ?").run(code, String(telegramId));
    return code;
}

// AUTH MIDDLEWARE
// ======================================================

function auth(req, res, next) {
    try {
        const telegramUser = getTelegramUser(req);
        console.log("AUTH TELEGRAM USER:", telegramUser);

        const user = getUserByTelegramId(telegramUser.id);
        if (!user) {
            return res.status(403).json({
                success: false,
                registrationRequired: true,
                error: "Please register with the Telegram bot before playing."
            });
        }

        req.telegramUser = telegramUser;
        req.user = user;
        next();
    } catch (error) {
        console.error("AUTH ERROR:", error.message);
        res.status(401).json({
            success: false,
            error: error.message || "Unauthorized"
        });
    }
}

// ======================================================
// HEALTH
// ======================================================

app.get(
"/api/health",
(req, res) => {

res.json({  
        success: true,  
        status: "OK",  
        database: "connected",  
        time: new Date().toISOString()  
    });  

}

);

// ======================================================
// DAILY LOGIN BONUS — one claim per Ethiopia calendar day
// ======================================================
function getEthiopiaDateKey(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Addis_Ababa",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function getEthiopiaMondayKey(date = new Date()) {
    const key = getEthiopiaDateKey(date);
    const [year, month, day] = key.split("-").map(Number);
    const localDate = new Date(Date.UTC(year, month - 1, day));
    const weekday = localDate.getUTCDay();
    localDate.setUTCDate(localDate.getUTCDate() - ((weekday + 6) % 7));
    return localDate.toISOString().slice(0, 10);
}

function ethiopiaMidnightUtc(dateKey) {
    return new Date(dateKey + "T00:00:00+03:00").toISOString().replace("T", " ").slice(0, 19);
}

function getPreviousEthiopiaWeek() {
    const currentMonday = getEthiopiaMondayKey();
    const [year, month, day] = currentMonday.split("-").map(Number);
    const start = new Date(Date.UTC(year, month - 1, day - 7));
    const end = new Date(Date.UTC(year, month - 1, day - 1));
    return {
        weekStart: start.toISOString().slice(0, 10),
        weekEnd: end.toISOString().slice(0, 10),
        startUtc: ethiopiaMidnightUtc(start.toISOString().slice(0, 10)),
        endUtc: ethiopiaMidnightUtc(currentMonday)
    };
}

function buildWeeklyLeaderboard(startUtc, endUtc) {
    return db.prepare(`
        SELECT u.id AS user_id,
               COALESCE(NULLIF(TRIM(u.first_name), ''), NULLIF(TRIM(u.username), ''), 'Player ' || u.id) AS player_name,
               COUNT(DISTINCT g.match_id) AS games_played
        FROM games g
        JOIN matches m ON m.id = g.match_id
        JOIN users u ON u.id = g.user_id
        WHERE m.status = 'FINISHED'
          AND m.paid = 1
          AND g.cards > 0
          AND m.started_at >= ?
          AND m.started_at < ?
        GROUP BY u.id
        HAVING COUNT(DISTINCT g.match_id) > 0
        ORDER BY games_played DESC, u.id ASC
        LIMIT 5
    `).all(startUtc, endUtc);
}

function finalizeWeeklyCompetition(week) {
    const existing = db.prepare("SELECT COUNT(*) AS total FROM weekly_competition_results WHERE week_start = ?").get(week.weekStart);
    if (existing.total > 0) return;
    const standings = buildWeeklyLeaderboard(week.startUtc, week.endUtc);
    const rewards = [200, 150, 100, 50, 30];
    const insert = db.prepare(`
        INSERT OR IGNORE INTO weekly_competition_results
        (week_start, week_end, user_id, player_name, games_played, rank, reward)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const save = db.transaction(() => {
        standings.forEach((player, index) => insert.run(
            week.weekStart, week.weekEnd, player.user_id, player.player_name,
            player.games_played, index + 1, rewards[index]
        ));
    });
    save();
}

async function announceWeeklyCompetition() {
    const week = getPreviousEthiopiaWeek();
    finalizeWeeklyCompetition(week);
    const already = db.prepare("SELECT 1 FROM weekly_competition_announcements WHERE week_start = ?").get(week.weekStart);
    if (already || !bot) return;
    const rows = db.prepare("SELECT player_name, games_played, rank, reward FROM weekly_competition_results WHERE week_start = ? ORDER BY rank").all(week.weekStart);
    const lines = rows.length
        ? rows.map(row => `${row.rank}. ${row.player_name} — ${row.games_played} ጨዋታዎች — ${row.reward} ETB`).join("\n")
        : "በዚህ ሳምንት ብቁ የሆኑ የተጠናቀቁ ጨዋታዎች የሉም።";
    const message = `🏆 <b>FRICK BINGO — የሳምንቱ ምርጥ ተጫዋች</b>\n📅 ${week.weekStart} እስከ ${week.weekEnd} (የኢትዮጵያ ሰዓት)\n\n${lines}\n\n💰 ሽልማቶች ወደ የጨዋታ ዋሌት ይገባሉ። የሳምንቱን ሽልማት ከዋሌት ክፍል ይቀበሉ።\n\nየሳምንቱ ጠቅላላ ሽልማት፦ 530 ETB`;
    let sent = false;
    try {
        const poster = getScheduledPosterFileId("weekly_top5_poster_file_id");
        if (poster) await bot.sendPhoto(BINGO_CHANNEL_TARGET, poster, { caption: message, parse_mode: "HTML" });
        else await bot.sendMessage(BINGO_CHANNEL_TARGET, message, { parse_mode: "HTML" });
        sent = true;
    } catch (error) {
        console.error("WEEKLY CHANNEL ANNOUNCEMENT ERROR:", error.message);
        try { await bot.sendMessage(BINGO_CHANNEL_TARGET, message, { parse_mode: "HTML" }); sent = true; }
        catch (fallbackError) { console.error("WEEKLY TEXT FALLBACK ERROR:", fallbackError.message); }
    }
    // Admins receive payment requests only. Weekly/game/promotional notices
    // stay in the player channel and are never sent to admin private chats.
    if (sent) db.prepare("INSERT OR IGNORE INTO weekly_competition_announcements (week_start) VALUES (?)").run(week.weekStart);
}


// =====================================================
// LUCKY SPIN API — authenticated entry and status
// =====================================================
function getOpenLuckySpin(){
    let event = db.prepare("SELECT * FROM lucky_spin_events WHERE status='OPEN' ORDER BY id DESC LIMIT 1").get();
    if(!event){
        const now = Date.now();
        const result = db.prepare("INSERT INTO lucky_spin_events (starts_at, ends_at) VALUES (?, ?)").run(now, now + 8 * 60 * 60 * 1000);
        event = db.prepare("SELECT * FROM lucky_spin_events WHERE id=?").get(result.lastInsertRowid);
    }
    return event;
}
app.get("/api/lucky-spin/status", auth, (req,res)=>{
    try{
        const event = getOpenLuckySpin();
        const participantCount = db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id=?").get(event.id).count;
        const joined = !!db.prepare("SELECT 1 FROM lucky_spin_entries WHERE event_id=? AND user_id=?").get(event.id,req.user.id);
        const mySpin = db.prepare("SELECT result,reward FROM lucky_spin_spins WHERE event_id=? AND user_id=?").get(event.id,req.user.id);
        const spunCount = db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_spins WHERE event_id=?").get(event.id).count;
        const winnerCount = db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_winners WHERE event_id=?").get(event.id).count;
        const remaining = event.ends_at - Date.now();
        return res.json({success:true,eventId:event.id,endsAt:event.ends_at,participantCount,joined,
            announced:!!event.announced,canJoin:remaining>0,closed:remaining<=0,spinOpen:remaining<=0,
            spun:!!mySpin,myResult:mySpin?.result||null,myReward:Number(mySpin?.reward||0),
            spunCount,winnerCount,winnerLimit:10});
    }catch(error){
        console.error("LUCKY SPIN STATUS ERROR:",error);
        return res.status(500).json({success:false,error:"Could not load Lucky Spin."});
    }
});
app.post("/api/lucky-spin/join", auth, (req,res)=>{
    try{
        const event = getOpenLuckySpin();
        if(event.ends_at<=Date.now()) return res.status(409).json({success:false,error:"The joining period has ended. Wait for the spin round."});
        const result = db.prepare("INSERT OR IGNORE INTO lucky_spin_entries (event_id,user_id) VALUES (?,?)").run(event.id,req.user.id);
        const count = db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id=?").get(event.id).count;
        return res.json({success:true,joined:true,participantCount:count,message:result.changes?"You joined the Lucky Spin! 🍀":"You have already joined this Lucky Spin."});
    }catch(error){
        console.error("LUCKY SPIN JOIN ERROR:",error);
        return res.status(500).json({success:false,error:"Could not join Lucky Spin."});
    }
});
app.post("/api/lucky-spin/spin", auth, (req,res)=>{
    try{
        const event = getOpenLuckySpin();
        if(event.ends_at>Date.now()) return res.status(409).json({success:false,error:"The countdown has not finished yet."});
        if(!db.prepare("SELECT 1 FROM lucky_spin_entries WHERE event_id=? AND user_id=?").get(event.id,req.user.id))
            return res.status(403).json({success:false,error:"You did not join this round."});
        const outcome = db.transaction(()=>{
            const prior=db.prepare("SELECT result,reward FROM lucky_spin_spins WHERE event_id=? AND user_id=?").get(event.id,req.user.id);
            if(prior) return {result:prior.result,reward:Number(prior.reward),alreadySpun:true};
            const players=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id=?").get(event.id).count;
            const wonSoFar=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_winners WHERE event_id=?").get(event.id).count;
            const chance=wonSoFar>=10?0:Math.min(1,10/Math.max(1,players));
            const won=crypto.randomInt(10000)<Math.floor(chance*10000);
            const reward=won?crypto.randomInt(5,21):0;
            const result=won?"WIN":"NO_WIN";
            db.prepare("INSERT INTO lucky_spin_spins (event_id,user_id,result,reward) VALUES (?,?,?,?)").run(event.id,req.user.id,result,reward);
            if(won){
                db.prepare("INSERT INTO lucky_spin_winners (event_id,user_id,reward) VALUES (?,?,?)").run(event.id,req.user.id,reward);
                db.prepare("UPDATE users SET play_balance=play_balance+? WHERE id=?").run(reward,req.user.id);
            }
            return {result,reward,alreadySpun:false,totalPlayers:players,winnerCount:wonSoFar+(won?1:0),winChance:Math.round(chance*100)};
        })();
        const spun=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_spins WHERE event_id=?").get(event.id).count;
        const entrants=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id=?").get(event.id).count;
        if(entrants>0&&spun>=entrants) completeLuckySpin(event).catch(error=>console.error("LUCKY SPIN CLOSE ERROR:",error));
        const user=db.prepare("SELECT telegram_id FROM users WHERE id=?").get(req.user.id);
        if(outcome.result==="WIN"&&bot&&user) sendBotMessage(user.telegram_id,`🎉 እንኳን ደስ አለዎት! በዕድል ጎማው ${outcome.reward} ETB አሸንፈዋል። ገንዘቡ ወደ የጨዋታ ዋሌትዎ ተጨምሯል።`).catch(error=>console.error("LUCKY SPIN WIN DM ERROR:",error.message));
        return res.json({success:true,...outcome});
    }catch(error){
        console.error("LUCKY SPIN SPIN ERROR:",error);
        return res.status(500).json({success:false,error:"Could not spin. Please try again."});
    }
});

// ======================================================
// CURRENT USER
// ======================================================

app.get(
"/api/me",
auth,
(req, res) => {

const user =  
        db.prepare(`  
            SELECT  
                id,  
                telegram_id,  
                username,  
                first_name,  
                balance,  
                play_balance,  
                created_at,  
                language  
            FROM users  
            WHERE id = ?  
        `).get(  
            req.user.id  
        );  

    res.json({  
        success: true,  
        user: { ...user, language: normalizeLanguage(user.language) }  
    });  

}

);

// SHARED LANGUAGE SETTING — Mini App and Telegram bot
app.post("/api/language", auth, (req, res) => {
    try {
        const language = normalizeLanguage(req.body?.language);
        db.prepare("UPDATE users SET language = ? WHERE id = ?").run(language, req.user.id);
        return res.json({ success: true, language, languageName: LANGUAGE_NAMES[language] });
    } catch (error) {
        console.error("LANGUAGE UPDATE ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not update language." });
    }
});

// ======================================================
// BALANCE
// ======================================================

app.get(
"/api/balance",
auth,
(req, res) => {

const user =  
        db.prepare(`  
            SELECT  
                balance,  
                play_balance  
            FROM users  
            WHERE id = ?  
        `).get(  
            req.user.id  
        );  

    res.json({  
        success: true,  

        mainBalance:  
            num(user.balance),  

        playBalance:  
            num(user.play_balance),  

        balance:  
            num(user.balance),  

        play_balance:  
            num(user.play_balance)  
    });  

}

);

// ======================================================
// DAILY LOGIN BONUS
// ======================================================
const EIGHT_HOUR_BONUS_INTERVAL_MS = 8 * 60 * 60 * 1000;
const EIGHT_HOUR_BONUS_CLAIM_MS = 5 * 60 * 1000;
const EIGHT_HOUR_BONUS_MAX_WINNERS = 10;

function getEightHourBonusRound(now = Date.now()) {
    const intervalIndex = Math.floor(now / EIGHT_HOUR_BONUS_INTERVAL_MS);
    const currentOpenAt = intervalIndex * EIGHT_HOUR_BONUS_INTERVAL_MS;
    const currentRound = db.prepare("SELECT * FROM eight_hour_bonus_rounds WHERE round_key = ?").get(String(currentOpenAt));
    if (currentRound && now < currentRound.expires_at) return currentRound;
    const opensAt = (intervalIndex + 1) * EIGHT_HOUR_BONUS_INTERVAL_MS;
    const roundKey = String(opensAt);
    db.prepare(`
        INSERT OR IGNORE INTO eight_hour_bonus_rounds (round_key, opens_at, expires_at, status)
        VALUES (?, ?, ?, 'SCHEDULED')
    `).run(roundKey, opensAt, opensAt + EIGHT_HOUR_BONUS_CLAIM_MS);
    return db.prepare("SELECT * FROM eight_hour_bonus_rounds WHERE round_key = ?").get(roundKey);
}

function claimEightHourBonus(user, roundKey, now = Date.now()) {
    const round = db.prepare("SELECT * FROM eight_hour_bonus_rounds WHERE round_key = ?").get(String(roundKey));
    if (!round || now < round.opens_at || now >= round.expires_at) return { claimed: false, reason: "closed" };
    const result = db.transaction(() => {
        const winners = db.prepare("SELECT COUNT(*) AS total FROM eight_hour_bonus_claims WHERE round_key = ?").get(round.round_key).total;
        if (winners >= EIGHT_HOUR_BONUS_MAX_WINNERS) return { claimed: false, reason: "full" };
        const inserted = db.prepare(`
            INSERT OR IGNORE INTO eight_hour_bonus_claims (round_key, user_id, telegram_id, amount)
            VALUES (?, ?, ?, ?)
        `).run(round.round_key, user.id, String(user.telegram_id), DAILY_LOGIN_BONUS);
        if (inserted.changes !== 1) return { claimed: false, reason: "already" };
        db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?")
            .run(DAILY_LOGIN_BONUS, user.id);
        return { claimed: true, reason: "claimed" };
    })();
    return { ...result, round };
}

// Expire only new daily 10 ETB claims that were not used to play on their claim date.
// Game timestamps are stored in UTC, so +3 hours converts them to Ethiopia calendar time.
function expireUnusedDailyBonuses() {
    const today = getEthiopiaDateKey();
    const pending = db.prepare(`
        SELECT c.id, c.user_id, c.amount
        FROM daily_bonus_claims c
        WHERE c.expire_if_unplayed = 1
          AND c.expired_at IS NULL
          AND c.claim_date < ?
          AND NOT EXISTS (
              SELECT 1 FROM games g
              WHERE g.user_id = c.user_id
                AND date(g.created_at, '+3 hours') = c.claim_date
          )
    `).all(today);
    if (!pending.length) return 0;
    return db.transaction(() => {
        const markExpired = db.prepare("UPDATE daily_bonus_claims SET expired_at = CURRENT_TIMESTAMP WHERE id = ? AND expired_at IS NULL");
        const deduct = db.prepare("UPDATE users SET play_balance = MAX(0, COALESCE(play_balance, 0) - ?) WHERE id = ?");
        let expired = 0;
        for (const claim of pending) {
            const marked = markExpired.run(claim.id);
            if (marked.changes === 1) {
                deduct.run(Number(claim.amount) || DAILY_LOGIN_BONUS, claim.user_id);
                expired++;
            }
        }
        return expired;
    })();
}

// Check once per minute so unused daily claims expire shortly after Ethiopia midnight.
setInterval(() => {
    try { expireUnusedDailyBonuses(); }
    catch (error) { console.error("DAILY BONUS EXPIRY ERROR:", error); }
}, 60 * 1000);

// DAILY LOGIN BONUS: one claim per Ethiopia calendar day.
app.get("/api/daily-bonus/status", auth, (req, res) => {
    try {
        expireUnusedDailyBonuses();
        const today = getEthiopiaDateKey();
        const claim = db.prepare("SELECT amount, created_at FROM daily_bonus_claims WHERE user_id = ? AND claim_date = ?")
            .get(req.user.id, today);
        return res.json({ success: true, bonus: DAILY_LOGIN_BONUS, claimDate: today,
            claimed: Boolean(claim), claimedAt: claim?.created_at || null, timezone: "Africa/Addis_Ababa" });
    } catch (error) {
        console.error("DAILY LOGIN BONUS STATUS ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not load daily bonus." });
    }
});

app.post("/api/daily-bonus/claim", auth, (req, res) => {
    try {
        expireUnusedDailyBonuses();
        const today = getEthiopiaDateKey();
        const result = db.transaction(() => {
            const inserted = db.prepare(`
                INSERT OR IGNORE INTO daily_bonus_claims (user_id, claim_date, amount, expire_if_unplayed)
                VALUES (?, ?, ?, 1)
            `).run(req.user.id, today, DAILY_LOGIN_BONUS);
            if (inserted.changes !== 1) return { claimed: false, reason: "already" };
            db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?")
                .run(DAILY_LOGIN_BONUS, req.user.id);
            return { claimed: true, reason: "claimed" };
        })();
        const user = db.prepare("SELECT balance, play_balance FROM users WHERE id = ?").get(req.user.id);
        return res.json({ success: true, ...result, bonus: result.claimed ? DAILY_LOGIN_BONUS : 0,
            mainBalance: num(user.balance), playBalance: num(user.play_balance), claimDate: today });
    } catch (error) {
        console.error("DAILY LOGIN BONUS CLAIM ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not claim daily bonus." });
    }
});

// JOIN & EARN — 5 ETB for channel membership + 5 ETB for group membership.
const JOIN_REWARD_TARGETS = {
    channel: { chat: "@frickbingo", url: "https://t.me/frickbingo", amount: 5 },
    group: { chat: "@Frickbingochat", url: "https://t.me/Frickbingochat", amount: 5 }
};
async function getJoinRewardMembership(telegramId) {
    if (!bot) throw new Error("Telegram bot is not available.");
    const checks = await Promise.all(Object.entries(JOIN_REWARD_TARGETS).map(async ([type, target]) => {
        try {
            const member = await bot.getChatMember(target.chat, String(telegramId));
            const joined = ["creator", "administrator", "member"].includes(member.status) ||
                (member.status === "restricted" && member.is_member === true);
            return [type, joined];
        } catch (error) {
            console.error("JOIN REWARD MEMBERSHIP CHECK ERROR:", type, error.message);
            return [type, false];
        }
    }));
    return Object.fromEntries(checks);
}
app.get("/api/join-rewards/status", auth, async (req, res) => {
    try {
        const membership = await getJoinRewardMembership(req.telegramUser.id);
        const claims = db.prepare("SELECT reward_type FROM join_reward_claims WHERE user_id = ?").all(req.user.id);
        const claimed = Object.fromEntries(claims.map(row => [row.reward_type, true]));
        return res.json({ success: true, rewards: {
            channel: { amount: 5, joined: membership.channel, claimed: !!claimed.channel, url: JOIN_REWARD_TARGETS.channel.url },
            group: { amount: 5, joined: membership.group, claimed: !!claimed.group, url: JOIN_REWARD_TARGETS.group.url }
        }, totalEarned: claims.reduce((sum, row) => sum + 5, 0) });
    } catch (error) {
        console.error("JOIN REWARDS STATUS ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not verify channel and group membership." });
    }
});
app.post("/api/join-rewards/claim", auth, async (req, res) => {
    try {
        const type = String(req.body?.type || "");
        const target = JOIN_REWARD_TARGETS[type];
        if (!target) return res.status(400).json({ success: false, error: "Invalid reward type." });
        const membership = await getJoinRewardMembership(req.telegramUser.id);
        if (!membership[type]) return res.status(403).json({ success: false, error: "Join the required Telegram channel or group first." });
        const result = db.transaction(() => {
            const inserted = db.prepare("INSERT OR IGNORE INTO join_reward_claims (user_id, reward_type, amount) VALUES (?, ?, 5)")
                .run(req.user.id, type);
            if (inserted.changes !== 1) return false;
            db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + 5 WHERE id = ?").run(req.user.id);
            return true;
        })();
        const wallet = db.prepare("SELECT play_balance FROM users WHERE id = ?").get(req.user.id);
        return res.json({ success: true, claimed: result, amount: result ? 5 : 0, playBalance: num(wallet.play_balance),
            message: result ? "5 ETB added to Play Wallet." : "This reward has already been claimed." });
    } catch (error) {
        console.error("JOIN REWARD CLAIM ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not claim this reward. Please try again." });
    }
});

// Separate 8-hour lucky-player event. The Mini App button opens the bot;
// only the Telegram bot's time-limited claim button awards this bonus.
app.get("/api/eight-hour-bonus/status", auth, async (req, res) => {
    try {
        const now = Date.now();
        const round = getEightHourBonusRound(now);
        const winnerCount = db.prepare("SELECT COUNT(*) AS total FROM eight_hour_bonus_claims WHERE round_key = ?")
            .get(round.round_key).total;
        const claim = db.prepare("SELECT 1 FROM eight_hour_bonus_claims WHERE round_key = ? AND user_id = ?")
            .get(round.round_key, req.user.id);
        const botUsername = await getBotUsername();
        return res.json({ success: true, bonus: DAILY_LOGIN_BONUS, roundKey: round.round_key,
            opensAt: round.opens_at, expiresAt: round.expires_at, serverTime: now,
            claimWindowMs: EIGHT_HOUR_BONUS_CLAIM_MS, maxWinners: EIGHT_HOUR_BONUS_MAX_WINNERS,
            winnerCount, claimed: Boolean(claim),
            isOpen: now >= round.opens_at && now < round.expires_at && winnerCount < EIGHT_HOUR_BONUS_MAX_WINNERS,
            full: winnerCount >= EIGHT_HOUR_BONUS_MAX_WINNERS,
            botLink: botUsername ? `https://t.me/${botUsername}?start=bonus` : null });
    } catch (error) {
        console.error("8-HOUR LUCKY BONUS STATUS ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not load lucky bonus." });
    }
});

// ======================================================
// WEEKLY PLAYER OF THE WEEK REWARDS
// ======================================================
app.get("/api/weekly-rewards/status", auth, (req, res) => {
    try {
        const currentMonday = getEthiopiaMondayKey();
        const [y, m, d] = currentMonday.split("-").map(Number);
        const priorMonday = new Date(Date.UTC(y, m - 1, d - 7)).toISOString().slice(0, 10);
        const priorSunday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
        const activeWeek = {
            weekStart: currentMonday,
            weekEnd: new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10),
            startUtc: ethiopiaMidnightUtc(currentMonday),
            endUtc: ethiopiaMidnightUtc(new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10))
        };
        const liveLeaderboard = buildWeeklyLeaderboard(activeWeek.startUtc, activeWeek.endUtc);
        const previousWeek = { weekStart: priorMonday, weekEnd: priorSunday };
        finalizeWeeklyCompetition({
            ...previousWeek,
            startUtc: ethiopiaMidnightUtc(priorMonday),
            endUtc: ethiopiaMidnightUtc(currentMonday)
        });
        const reward = db.prepare(`
            SELECT week_start, week_end, player_name, games_played, rank, reward, claimed
            FROM weekly_competition_results
            WHERE week_start = ? AND user_id = ?
        `).get(priorMonday, req.user.id);
        const winners = db.prepare(`
            SELECT player_name, games_played, rank, reward
            FROM weekly_competition_results
            WHERE week_start = ?
            ORDER BY rank
        `).all(priorMonday);
        return res.json({
            success: true,
            timezone: "Africa/Addis_Ababa",
            activeWeek: { weekStart: currentMonday, weekEnd: activeWeek.weekEnd },
            leaderboard: liveLeaderboard.map((p, i) => ({ rank: i + 1, playerName: p.player_name, gamesPlayed: p.games_played, reward: [200, 150, 100, 50, 30][i] })),
            previousWeek: { ...previousWeek, winners },
            reward: reward || null,
            canClaim: Boolean(reward && !reward.claimed)
        });
    } catch (error) {
        console.error("WEEKLY REWARD STATUS ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not load weekly rewards." });
    }
});

app.post("/api/weekly-rewards/claim", auth, (req, res) => {
    try {
        const week = getPreviousEthiopiaWeek();
        finalizeWeeklyCompetition(week);
        const result = db.transaction(() => {
            const reward = db.prepare(`
                SELECT reward, claimed, rank
                FROM weekly_competition_results
                WHERE week_start = ? AND user_id = ?
            `).get(week.weekStart, req.user.id);
            if (!reward) return { claimed: false, reason: "not_winner" };
            if (reward.claimed) return { claimed: false, reason: "already_claimed" };
            const updated = db.prepare(`
                UPDATE weekly_competition_results
                SET claimed = 1, claimed_at = CURRENT_TIMESTAMP
                WHERE week_start = ? AND user_id = ? AND claimed = 0
            `).run(week.weekStart, req.user.id);
            if (updated.changes !== 1) return { claimed: false, reason: "already_claimed" };
            db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?").run(reward.reward, req.user.id);
            return { claimed: true, amount: reward.reward, rank: reward.rank };
        })();
        const user = db.prepare("SELECT balance, play_balance FROM users WHERE id = ?").get(req.user.id);
        return res.json({
            success: true,
            ...result,
            mainBalance: num(user.balance),
            playBalance: num(user.play_balance)
        });
    } catch (error) {
        console.error("WEEKLY REWARD CLAIM ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not claim weekly reward." });
    }
});

// ======================================================
// HISTORY
// ======================================================
app.get(
    "/api/history",
    auth,
    (req, res) => {

        try{

            const rows =
                db.prepare(`
                    SELECT
                        g.id,
                        g.match_id,
                        g.stake,
                        g.cards,
                        g.result,
                        g.prize,
                        g.status,
                        g.created_at,
                        g.finished_at
                    FROM games g
                    WHERE g.user_id = ?
                    ORDER BY g.id DESC
                    LIMIT 100
                `).all(
                    req.user.id
                );

            console.log(
                "📜 HISTORY USER:",
                req.user.id
            );

            console.log(
                "📜 HISTORY ROWS:",
                rows
            );

            res.json({
                success: true,
                history: rows
            });

        }catch(error){

            console.error(
                "❌ HISTORY ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }
);
// ======================================================
// SCORE / TOP 10
// ======================================================

app.get(
"/api/score",
(req, res) => {

const rows =  
        db.prepare(`  
            SELECT  
                u.id,  
                u.username,  
                u.first_name,  

                COUNT(DISTINCT CASE WHEN g.result = 'WIN' THEN g.match_id END) AS wins,  

                COALESCE(  
                    SUM(  
                        CASE  
                            WHEN g.result = 'WIN'  
                            THEN g.prize  
                            ELSE 0  
                        END  
                    ),  
                    0  
                ) AS total_prize  

            FROM users u  

            LEFT JOIN games g  
                ON g.user_id = u.id  

            GROUP BY u.id

            HAVING COUNT(DISTINCT CASE WHEN g.result = 'WIN' THEN g.match_id END) > 0

            ORDER BY wins DESC,
                     total_prize DESC,
                     u.id ASC  

            LIMIT 10  
        `).all();  

    res.json({  
        success: true,  
        players: rows  
    });  

}

);


// ============================================================
// SERVER CARD ASSIGNMENT
// The client does NOT choose card numbers.
// The server chooses them.
// ============================================================

function generateRandomCardNumbers(
    count,
    excludedNumbers = []
){

    const excluded =
        new Set(
            excludedNumbers.map(Number)
        );

    const available = [];

    for(let n = 1; n <= 200; n++){

        if(!excluded.has(n)){
            available.push(n);
        }

    }

    // Shuffle available card numbers
    for(
        let i = available.length - 1;
        i > 0;
        i--
    ){

        const j =
            Math.floor(
                Math.random() * (i + 1)
            );

        [
            available[i],
            available[j]
        ] =
        [
            available[j],
            available[i]
        ];

    }

    return available.slice(
        0,
        count
    );
}
// ======================================================
// CREATE MATCH
// ======================================================

app.post("/api/match/create", auth, (req, res) => {

    try {

        // ============================================================
        // BASIC INPUT
        // ============================================================

        const stake =
            num(req.body.stake);

        const cards =
            Number(req.body.cards);

        console.log(
            "🎴 MATCH CARD REQUEST:",
            {
                bodyCards: req.body.cards,
                parsedCards: cards
            }
        );


        // ============================================================
        // VALIDATE STAKE
        // ============================================================

        if (!validStake(stake)) {

            return res.status(400).json({
                success: false,
                error: "Invalid stake"
            });

        }


        // ============================================================
        // VALIDATE CARD COUNT
        // ============================================================

        if (
            !Number.isInteger(cards) ||
            cards < 0 ||
            cards > MAX_CARDS
        ) {

            return res.status(400).json({
                success: false,
                error: "Invalid number of cards"
            });

        }


        const userId =
            req.user.id;

        const requestedCardNumbers = Array.isArray(req.body.cardNumbers)
            ? req.body.cardNumbers.map(Number)
            : [];

        if (
            requestedCardNumbers.length !== cards ||
            new Set(requestedCardNumbers).size !== requestedCardNumbers.length ||
            requestedCardNumbers.some(number =>
                !Number.isInteger(number) || number < 1 || number > 200
            )
        ) {
            return res.status(400).json({
                success: false,
                error: "Invalid card selection."
            });
        }


        // ============================================================
        // FIND OR CREATE ACTIVE MATCH
        // ============================================================

        let match =
            findActiveMatch(stake);


        if (!match) {

            const result =
                db.prepare(`
                    INSERT INTO matches (
                        stake,
                        status,
                        countdown_started_at,
                        countdown_seconds,
                        called_balls,
                        current_ball
                    )
                    VALUES (
                        ?,
                        'WAITING',
                        CURRENT_TIMESTAMP,
                        ?,
                        '[]',
                        ''
                    )
                `).run(
                    stake,
                    COUNTDOWN_SECONDS
                );


            match =
                db.prepare(`
                    SELECT *
                    FROM matches
                    WHERE id = ?
                `).get(
                    Number(
                        result.lastInsertRowid
                    )
                );

        }


        const matchId =
            Number(match.id);


        // ============================================================
        // CHECK EXISTING PLAYER GAME
        // ============================================================

        let existingGame =
            db.prepare(`
                SELECT *
                FROM games
                WHERE match_id = ?
                  AND user_id = ?
                LIMIT 1
            `).get(
                matchId,
                userId
            );

        
        // ============================================================
        // LATE ARRIVAL: WATCH WITHOUT JOINING OR PAYING
        // ============================================================

        const matchStatus = String(
            match.status || ""
        ).toUpperCase();

        // A player who already joined cannot change, remove, or add cards
        // after the round starts. Return their original server-owned cards.
        if (
            existingGame &&
            ["PLAYING", "CLAIM_WINDOW"].includes(matchStatus)
        ) {
            let lockedCardNumbers = [];
            let lockedGeneratedCards = {};
            try {
                lockedCardNumbers = JSON.parse(existingGame.card_numbers || "[]");
                if (!Array.isArray(lockedCardNumbers)) lockedCardNumbers = [];
            } catch (error) {
                lockedCardNumbers = [];
            }
            try {
                lockedGeneratedCards = JSON.parse(existingGame.generated_cards || "{}");
                if (!lockedGeneratedCards || typeof lockedGeneratedCards !== "object") {
                    lockedGeneratedCards = {};
                }
            } catch (error) {
                lockedGeneratedCards = {};
            }

            const playerCount = db.prepare(`
                SELECT COUNT(DISTINCT user_id) AS count
                FROM games
                WHERE match_id = ?
                  AND COALESCE(cards, 0) > 0
                  AND card_numbers IS NOT NULL
                  AND TRIM(card_numbers) != ''
                  AND TRIM(card_numbers) != '[]'
            `).get(matchId).count;

            return res.json({
                success: true,
                locked: true,
                alreadyJoined: true,
                matchId,
                gameId: matchId,
                sharedGameId: matchId,
                stake: Number(match.stake),
                status: matchStatus,
                cards: Number(existingGame.cards || 0),
                cardNumbers: lockedCardNumbers,
                generatedCards: lockedGeneratedCards,
                playerCount,
                minPlayers: MIN_PLAYERS,
                countdown: getMatchCountdown(match),
                message: "This round has started. Your card selection is locked."
            });
        }

        if (
            !existingGame &&
            ["PLAYING", "CLAIM_WINDOW"].includes(matchStatus)
        ) {
            
const playerCount = db.prepare(`
    SELECT COUNT(DISTINCT user_id) AS count
    FROM games
    WHERE match_id = ?
      AND COALESCE(cards, 0) > 0
      AND card_numbers IS NOT NULL
      AND TRIM(card_numbers) != ''
      AND TRIM(card_numbers) != '[]'
`).get(matchId).count;

            console.log("👀 SPECTATOR MODE:", {
                userId,
                matchId,
                matchStatus,
                playerCount
            });

            return res.json({
                success: true,
                spectator: true,
                matchId,
                gameId: matchId,
                sharedGameId: matchId,
                stake: Number(match.stake),
                status: matchStatus,
                playerCount,
                minPlayers: MIN_PLAYERS,
                countdown: getMatchCountdown(match),
                cardNumbers: [],
                generatedCards: {},
                message: "Match already started. Watching as spectator."
            });
        }

        // ============================================================
        // NEW PLAYER
        // ============================================================

        if (!existingGame) {

            const user =
                db.prepare(`
                    SELECT
                        balance,
                        play_balance
                    FROM users
                    WHERE id = ?
                `).get(userId);


            if (!user) {

                return res.status(404).json({
                    success: false,
                    error: "User not found"
                });

            }


            // ========================================================
            // SERVER ASSIGNS CARD NUMBERS
            // ========================================================

           // ============================================================
// USE PLAYER-REQUESTED CARD NUMBERS
// SERVER VALIDATES THEM
// ============================================================

const cardNumbers =
    requestedCardNumbers;


console.log(
    "🎴 PLAYER REQUESTED CARDS:",
    {
        userId,
        matchId,
        cards,
        cardNumbers
    }
);
            // ========================================================
            // CALCULATE COST
            // ========================================================

            const cost =
                num(
                    stake * cards
                );


            const totalBalance =
                num(
                    Number(user.balance || 0) +
                    Number(user.play_balance || 0)
                );


            if (totalBalance < cost) {

                return res.status(400).json({
                    success: false,
                    error: "Insufficient balance",
                    required: cost,
                    mainBalance:
                        num(user.balance),
                    playBalance:
                        num(user.play_balance)
                });

            }


            // ========================================================
            // PLAY BALANCE FIRST
            // ========================================================

            const playSpent =
                Math.min(
                    Number(user.play_balance || 0),
                    cost
                );


            const mainSpent =
                num(
                    cost - playSpent
                );


            // ========================================================
            // TRANSACTION
            // ========================================================

            const transaction =
                db.transaction(() => {

                    const updateBalance =
                        db.prepare(`
                            UPDATE users
                            SET
                                balance =
                                    balance - ?,

                                play_balance =
                                    play_balance - ?

                            WHERE id = ?

                            AND balance >= ?

                            AND play_balance >= ?
                        `).run(
                            mainSpent,
                            playSpent,
                            userId,
                            mainSpent,
                            playSpent
                        );


                    if (
                        updateBalance.changes !== 1
                    ) {

                        throw new Error(
                            "Balance changed. Please try again."
                        );

                    }


                    // =================================================
                    // GENERATE SERVER CARDS
                    // =================================================

                    const generatedCards =
                        generateServerCards(
                            cardNumbers
                        );


                    console.log(
                        "🎴 SERVER GENERATED CARDS:",
                        {
                            userId,
                            matchId,
                            cardNumbers,
                            generatedCards
                        }
                    );


                    // =================================================
                    // CREATE GAME
                    // =================================================

                    db.prepare(`
                        INSERT INTO games (
                            match_id,
                            user_id,
                            stake,
                            cards,
                            card_numbers,
                            generated_cards,
                            result,
                            prize,
                            status,
                            play_spent,
                            main_spent
                        )
                        VALUES (
                            ?,
                            ?,
                            ?,
                            ?,
                            ?,
                            ?,
                            'WAITING',
                            0,
                            'WAITING',
                            ?,
                            ?
                        )
                    `).run(
                        matchId,
                        userId,
                        stake,
                        cards,
                        JSON.stringify(
                            cardNumbers
                        ),
                        JSON.stringify(
                            generatedCards
                        ),
                        playSpent,
                        mainSpent
                    );

                });


            transaction();

        }


        // ============================================================
        // EXISTING PLAYER
        // ============================================================

        else {

            const oldCards =
                Number(
                    existingGame.cards || 0
                );


            const newCards =
                Number(cards);


            const cardDifference =
                newCards - oldCards;


            // ========================================================
            // REMOVE CARDS
            // ========================================================

            if (cardDifference < 0) {

                const removedCards =
                    Math.abs(
                        cardDifference
                    );


                const oldPlaySpent =
                    Number(
                        existingGame.play_spent || 0
                    );


                const oldMainSpent =
                    Number(
                        existingGame.main_spent || 0
                    );


                // ====================================================
                // Refund the removed-card cost from the same wallets that
                // funded the existing cards. Play balance was spent first.
                // ====================================================

                const refund = Math.min(
                    num(stake * removedCards),
                    Math.max(0, oldPlaySpent) + Math.max(0, oldMainSpent)
                );
                const totalSpent = Math.max(0, oldPlaySpent) + Math.max(0, oldMainSpent);
                const playRefund = totalSpent > 0
                    ? num(Math.min(Math.max(0, oldPlaySpent), refund * oldPlaySpent / totalSpent))
                    : 0;
                const mainRefund = num(Math.min(Math.max(0, oldMainSpent), refund - playRefund));


                // ====================================================
                // GET SERVER CARD NUMBERS
                // ====================================================

                let oldCardNumbers = [];

                try {

                    oldCardNumbers =
                        existingGame.card_numbers
                            ? JSON.parse(
                                existingGame.card_numbers
                            )
                            : [];

                } catch(error) {

                    oldCardNumbers = [];

                }


                if (
                    !Array.isArray(
                        oldCardNumbers
                    )
                ) {

                    oldCardNumbers = [];

                }


                oldCardNumbers =
                    oldCardNumbers
                        .map(Number)
                        .filter(
                            n =>
                                Number.isInteger(n) &&
                                n >= 1 &&
                                n <= 200
                        );


                // ====================================================
                // KEEP ONLY REMAINING SERVER CARDS
                // ====================================================

                const updatedCardNumbers = requestedCardNumbers.slice();


                const generatedCards =
                    generateServerCards(
                        updatedCardNumbers
                    );


                console.log(
                    "🎴 SERVER REMOVED CARD:",
                    {
                        userId,
                        matchId,
                        oldCardNumbers,
                        updatedCardNumbers,
                        generatedCards
                    }
                );


                // ====================================================
                // REFUND + UPDATE GAME
                // ====================================================

                const transaction =
                    db.transaction(() => {

                        const refundResult =
                            db.prepare(`
                                UPDATE users
                                SET
                                    play_balance =
                                        COALESCE(
                                            play_balance,
                                            0
                                        ) + ?,

                                    balance =
                                        COALESCE(
                                            balance,
                                            0
                                        ) + ?

                                WHERE id = ?
                            `).run(
                                playRefund,
                                mainRefund,
                                userId
                            );


                        if (
                            refundResult.changes !== 1
                        ) {

                            throw new Error(
                                "Failed to refund card cost."
                            );

                        }


                        // =================================================
                        // UPDATE GAME
                        // =================================================

                        db.prepare(`
                            UPDATE games
                            SET
                                cards = ?,

                                card_numbers = ?,

                                generated_cards = ?,

                                play_spent =
                                    MAX(
                                        0,
                                        COALESCE(
                                            play_spent,
                                            0
                                        ) - ?
                                    ),

                                main_spent =
                                    MAX(
                                        0,
                                        COALESCE(
                                            main_spent,
                                            0
                                        ) - ?

                                    )

                            WHERE id = ?

                            AND user_id = ?
                        `).run(
                            newCards,

                            JSON.stringify(
                                updatedCardNumbers
                            ),

                            JSON.stringify(
                                generatedCards
                            ),

                            playRefund,

                            mainRefund,

                            existingGame.id,

                            userId
                        );

                    });


                transaction();


                console.log(
                    "💰 CARD REMOVAL REFUND:",
                    {
                        oldCards,
                        newCards,
                        removedCards,
                        refund,
                        playRefund,
                        mainRefund,
                        latestCards:
                            updatedCardNumbers
                    }
                );

            }


            // ========================================================
            // ADD CARDS
            // ========================================================

            else if (cardDifference > 0) {

                const additionalCards =
                    cardDifference;


                const additionalCost =
                    num(
                        stake *
                        additionalCards
                    );


                const user =
                    db.prepare(`
                        SELECT
                            balance,
                            play_balance
                        FROM users
                        WHERE id = ?
                    `).get(userId);


                if (!user) {

                    return res.status(404).json({
                        success: false,
                        error: "User not found"
                    });

                }


                const totalBalance =
                    num(
                        Number(
                            user.balance || 0
                        ) +
                        Number(
                            user.play_balance || 0
                        )
                    );


                if (
                    totalBalance <
                    additionalCost
                ) {

                    return res.status(400).json({

                        success: false,

                        error:
                            "Insufficient balance for additional card",

                        required:
                            additionalCost,

                        mainBalance:
                            num(
                                user.balance
                            ),

                        playBalance:
                            num(
                                user.play_balance
                            )

                    });

                }


                // ====================================================
                // PLAY BALANCE FIRST
                // ====================================================

                const additionalPlaySpent =
                    Math.min(
                        Number(
                            user.play_balance || 0
                        ),
                        additionalCost
                    );


                const additionalMainSpent =
                    num(
                        additionalCost -
                        additionalPlaySpent
                    );


                // ====================================================
                // TRANSACTION
                // ====================================================

                const transaction =
                    db.transaction(() => {

                        const updateBalance =
                            db.prepare(`
                                UPDATE users
                                SET
                                    balance =
                                        balance - ?,

                                    play_balance =
                                        play_balance - ?

                                WHERE id = ?

                                AND balance >= ?

                                AND play_balance >= ?
                            `).run(
                                additionalMainSpent,
                                additionalPlaySpent,
                                userId,
                                additionalMainSpent,
                                additionalPlaySpent
                            );


                        if (
                            updateBalance.changes !== 1
                        ) {

                            throw new Error(
                                "Balance changed. Please try again."
                            );

                        }


                        // =============================================
                        // GET OLD SERVER CARD NUMBERS
                        // =============================================

                        let oldCardNumbers = [];


                        try {

                            oldCardNumbers =
                                existingGame.card_numbers
                                    ? JSON.parse(
                                        existingGame.card_numbers
                                    )
                                    : [];

                        } catch(error) {

                            oldCardNumbers = [];

                        }


                        if (
                            !Array.isArray(
                                oldCardNumbers
                            )
                        ) {

                            oldCardNumbers = [];

                        }


                        oldCardNumbers =
                            oldCardNumbers
                                .map(Number)
                                .filter(
                                    n =>
                                        Number.isInteger(n) &&
                                        n >= 1 &&
                                        n <= 200
                                );


                        // =============================================
                        // GENERATE ONLY NEW SERVER CARDS
                        // =============================================
// ============================================================
// ADD PLAYER-REQUESTED NEW CARDS
// ============================================================

const newCardNumbers =
    requestedCardNumbers.filter(
        number =>
            !oldCardNumbers.includes(number)
    );


if(
    newCardNumbers.length !==
    additionalCards
){

    return res.status(400).json({

        success: false,

        error:
            "Invalid additional card selection."

    });

}


const updatedCardNumbers = [
    ...oldCardNumbers,
    ...newCardNumbers
];


console.log(
    "🎴 ADDITIONAL PLAYER CARDS:",
    {
        userId,
        matchId,
        oldCardNumbers,
        requestedCardNumbers,
        newCardNumbers,
        updatedCardNumbers
    }
);


                        // =============================================
                        // GENERATE ALL CARDS
                        // =============================================

                        const generatedCards =
                            generateServerCards(
                                updatedCardNumbers
                            );


                        console.log(
                            "🎴 SERVER ADDED CARDS:",
                            {
                                userId,
                                matchId,
                                oldCardNumbers,
                                newCardNumbers,
                                updatedCardNumbers,
                                generatedCards
                            }
                        );


                        // =============================================
                        // UPDATE GAME
                        // =============================================

                        db.prepare(`
                            UPDATE games
                            SET
                                cards = ?,

                                card_numbers = ?,

                                generated_cards = ?,

                                play_spent =
                                    COALESCE(
                                        play_spent,
                                        0
                                    ) + ?,

                                main_spent =
                                    COALESCE(
                                        main_spent,
                                        0
                                    ) + ?

                            WHERE id = ?

                            AND user_id = ?
                        `).run(
                            newCards,

                            JSON.stringify(
                                updatedCardNumbers
                            ),

                            JSON.stringify(
                                generatedCards
                            ),

                            additionalPlaySpent,

                            additionalMainSpent,

                            existingGame.id,

                            userId
                        );

                    });


                transaction();


                console.log(
                    "💳 ADDITIONAL CARD CHARGE:",
                    {
                        oldCards,
                        newCards,
                        additionalCards,
                        additionalCost,
                        additionalPlaySpent,
                        additionalMainSpent,
                        latestCards:
                            (() => {

                                try {

                                    const latest =
                                        db.prepare(`
                                            SELECT
                                                card_numbers
                                            FROM games
                                            WHERE id = ?
                                        `).get(
                                            existingGame.id
                                        );

                                    return latest?.card_numbers
                                        ? JSON.parse(
                                            latest.card_numbers
                                        )
                                        : [];

                                } catch(error) {

                                    return [];

                                }

                            })()
                    }
                );

            }


            // ========================================================
            // SAME NUMBER OF CARDS
            // ========================================================

            else {
                let oldCardNumbers = [];
                try {
                    oldCardNumbers = existingGame.card_numbers
                        ? JSON.parse(existingGame.card_numbers)
                        : [];
                } catch (error) {
                    oldCardNumbers = [];
                }
                oldCardNumbers = Array.isArray(oldCardNumbers) ? oldCardNumbers.map(Number) : [];

                if (JSON.stringify(oldCardNumbers) !== JSON.stringify(requestedCardNumbers)) {
                    const generatedCards = generateServerCards(requestedCardNumbers);
                    db.prepare(`
                        UPDATE games
                        SET card_numbers = ?, generated_cards = ?
                        WHERE id = ? AND user_id = ?
                    `).run(
                        JSON.stringify(requestedCardNumbers),
                        JSON.stringify(generatedCards),
                        existingGame.id,
                        userId
                    );
                }

            }

        }


        // ============================================================
        // GET PLAYER COUNT
        // ============================================================

 
const playerCount = db.prepare(`
    SELECT COUNT(DISTINCT user_id) AS count
    FROM games
    WHERE match_id = ?
      AND COALESCE(cards, 0) > 0
      AND card_numbers IS NOT NULL
      AND TRIM(card_numbers) != ''
      AND TRIM(card_numbers) != '[]'
`).get(matchId).count;


        // ============================================================
        // GET UPDATED MATCH
        // ============================================================

        const updatedMatch =
            db.prepare(`
                SELECT *
                FROM matches
                WHERE id = ?
            `).get(matchId);


        // ============================================================
        // GET PLAYER GAME
        // ============================================================

        const playerGame =
            db.prepare(`
                SELECT
                    id,
                    card_numbers,
                    generated_cards
                FROM games
                WHERE match_id = ?
                  AND user_id = ?
                ORDER BY id DESC
                LIMIT 1
            `).get(
                matchId,
                userId
            );


        // ============================================================
        // READ GENERATED CARDS
        // ============================================================

        let generatedCards = {};

        try {

            generatedCards =
                playerGame?.generated_cards
                    ? JSON.parse(
                        playerGame.generated_cards
                    )
                    : {};

        } catch(error) {

            generatedCards = {};

        }


        // ============================================================
        // READ SERVER CARD NUMBERS
        // ============================================================

        let playerCardNumbers = [];

        try {

            playerCardNumbers =
                playerGame?.card_numbers
                    ? JSON.parse(
                        playerGame.card_numbers
                    )
                    : [];

        } catch(error) {

            playerCardNumbers = [];

        }


        if (
            !Array.isArray(
                playerCardNumbers
            )
        ) {

            playerCardNumbers = [];

        }


        // ============================================================
        // FINAL RESPONSE
        // ============================================================

        return res.json({

            success: true,

            matchId:
                matchId,

            gameId:
                matchId,

            sharedGameId:
                matchId,

            stake:
                num(
                    updatedMatch.stake
                ),

            status:
                updatedMatch.status,

            playerCount:
                playerCount,

            minPlayers:
                MIN_PLAYERS,

            countdown:
                getMatchCountdown(
                    updatedMatch
                ),

            // IMPORTANT:
            // Return SERVER-ASSIGNED cards
            cardNumbers:
                playerCardNumbers,

            // IMPORTANT:
            // Return exact SERVER-GENERATED cards
            generatedCards:
                generatedCards

        });


    } catch (err) {

        console.error(
            "MATCH CREATE ERROR:",
            err
        );

        return res.status(500).json({

            success: false,

            error:
                "Failed to create/join match"

        });

    }

});

// Restore the most recent real game owned by the authenticated player.
// This is checked before spectator routing so reconnecting players recover their
// original cards and can see the final result even if another round is waiting.
app.get("/api/game/recent", auth, (req, res) => {
    try {
        const row = db.prepare(`
            SELECT
                g.id AS playerGameId,
                g.match_id AS matchId,
                g.stake,
                g.cards,
                g.card_numbers,
                g.generated_cards,
                g.status AS gameStatus,
                g.result,
                g.prize,
                g.winner_card_number AS winnerCardNumber,
                m.status AS matchStatus,
                m.called_balls AS calledBalls,
                m.current_ball AS currentBall,
                m.prize_pool AS prizePool,
                m.paid
            FROM games g
            JOIN matches m ON m.id = g.match_id
            WHERE g.user_id = ?
              AND COALESCE(g.cards, 0) > 0
              AND g.card_numbers IS NOT NULL
              AND TRIM(g.card_numbers) != ''
              AND TRIM(g.card_numbers) != '[]'
            ORDER BY g.id DESC
            LIMIT 1
        `).get(req.user.id);

        if (!row) return res.json({ success: true, game: null });

        let cardNumbers = [];
        let generatedCards = {};
        let calledBalls = [];
        try { cardNumbers = JSON.parse(row.card_numbers || "[]"); } catch (_) {}
        try { generatedCards = JSON.parse(row.generated_cards || "{}"); } catch (_) {}
        try { calledBalls = JSON.parse(row.calledBalls || "[]"); } catch (_) {}

        return res.json({
            success: true,
            game: {
                playerGameId: Number(row.playerGameId),
                matchId: Number(row.matchId),
                stake: Number(row.stake),
                cards: Number(row.cards || 0),
                cardNumbers: Array.isArray(cardNumbers) ? cardNumbers.map(Number) : [],
                generatedCards: generatedCards && typeof generatedCards === "object" ? generatedCards : {},
                gameStatus: row.gameStatus,
                result: row.result,
                prize: num(row.prize),
                winnerCardNumber: row.winnerCardNumber == null ? null : Number(row.winnerCardNumber),
                matchStatus: row.matchStatus,
                calledBalls: Array.isArray(calledBalls) ? calledBalls.map(Number) : [],
                currentBall: row.currentBall || null,
                prizePool: num(row.prizePool),
                paid: Boolean(row.paid)
            }
        });
    } catch (error) {
        console.error("RECENT PLAYER GAME ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not restore your previous game." });
    }
});

app.get("/api/match/:matchId", auth, (req, res) => {

    try {

        const matchId =
            Number.parseInt(
                req.params.matchId,
                10
            );

        if (
            !Number.isInteger(matchId) ||
            matchId <= 0
        ) {

            return res.status(400).json({
                success: false,
                error: "Invalid match ID"
            });

        }

        const match =
            db.prepare(`
                SELECT *
                FROM matches
                WHERE id = ?
            `).get(
                matchId
            );
            console.log(
    "🔄 MATCH STATUS CHECK:",
    {
        matchId,
        status: match?.status,
        paid: match?.paid,
        winnerCount: match?.winner_count,
        calledBalls: match?.called_balls
            ? JSON.parse(match.called_balls).length
            : 0
    }
);

        if (!match) {

            return res.status(404).json({
                success: false,
                error: "Match not found"
            });

        }

        // Derash is 85% of the stakes on cards actually selected.
        const selectedStakeTotal = getSelectedStakeTotal(matchId);
        const livePrizePool = Math.floor(selectedStakeTotal * WIN_RATE);

       const players =
    db.prepare(`
        SELECT
            g.id,
            g.user_id,
            g.stake,
            g.cards,
            g.card_numbers,
            g.winner_card_number,
            g.result,
            g.prize,
            g.status,
            u.username,
            u.first_name
        FROM games g
        LEFT JOIN users u
            ON u.id = g.user_id
        WHERE g.match_id = ?
          AND COALESCE(g.cards, 0) > 0
          AND g.card_numbers IS NOT NULL
          AND TRIM(g.card_numbers) != ''
          AND TRIM(g.card_numbers) != '[]'
        ORDER BY g.id ASC
    `).all(matchId);

    // ========================================================
// FIND CURRENT WINNERS FROM SHARED MATCH STATE
// ========================================================
// ========================================================
// FIND CURRENT WINNERS FROM SHARED MATCH STATE
// ========================================================

let winnerCards = [];


if (
    String(match.status || "").toUpperCase() ===
    "CLAIM_WINDOW"
) {

    let calledBalls = [];

    try {

        calledBalls =
            match.called_balls
                ? JSON.parse(match.called_balls)
                : [];

    } catch (error) {

        console.error(
            "❌ WINNER BALL JSON ERROR:",
            error
        );

        calledBalls = [];

    }


    if (!Array.isArray(calledBalls)) {

        calledBalls = [];

    }


    calledBalls =
        calledBalls
            .map(Number)
            .filter(
                number =>
                    Number.isInteger(number) &&
                    number >= 1 &&
                    number <= 75
            );


    console.log(
        "🔎 CHECKING SHARED WINNERS:",
        {
            matchId,
            calledCount:
                calledBalls.length
        }
    );


    // ====================================================
    // USE THE ALREADY LOADED players ARRAY
    // ====================================================

    for (const game of players) {

        let cardNumbers = [];

        try {

            cardNumbers =
                game.card_numbers
                    ? JSON.parse(
                        game.card_numbers
                    )
                    : [];

        } catch (error) {

            console.error(
                "❌ PLAYER CARD JSON ERROR:",
                {
                    gameId:
                        game.id,

                    error:
                        error.message
                }
            );

            cardNumbers = [];

        }


        if (!Array.isArray(cardNumbers)) {

            cardNumbers = [];

        }


        cardNumbers =
            cardNumbers
                .map(Number)
                .filter(
                    cardNumber =>
                        Number.isInteger(
                            cardNumber
                        ) &&
                        cardNumber >= 1 &&
                        cardNumber <= 200
                );


        // =================================================
        // CHECK EVERY CARD OF THIS PLAYER
        // =================================================

        for (const cardNumber of cardNumbers) {

            const card =
                generateServerBingoNumbers(
                    cardNumber
                );


            const won =
                isServerWinningCard(
                    card,
                    calledBalls
                );


            if (won) {

                const winningPattern =
    getServerWinningPattern(
        card,
        calledBalls
    );


winnerCards.push({

    gameId:
        Number(game.id),

    userId:
        Number(game.user_id),

    cardNumber:
        cardNumber,

    username:
        game.username || null,

    firstName:
        game.first_name || null,

    prize:
        Number(
            game.prize || 0
        ),

    winningCard:
        card,

    winningCells:
        winningPattern
            ? winningPattern.cells
            : []

});

                console.log(
                    "🏆 SHARED WINNER FOUND:",
                    {
                        matchId,

                        gameId:
                            game.id,

                        userId:
                            game.user_id,

                        cardNumber
                    }
                );

            }

        }

    }


    console.log(
        "🏆 ALL SHARED WINNERS:",
        winnerCards
    );

}

if (String(match.status || "").toUpperCase() === "FINISHED") {
    // Use persisted winner and prize records for the final result shown to
    // winners, other players, and spectators.
    let finishedCalledBalls = [];
    try {
        finishedCalledBalls = match.called_balls
            ? JSON.parse(match.called_balls)
            : [];
    } catch (error) {
        console.error("❌ FINISHED MATCH BALL JSON ERROR:", error);
    }
    if (!Array.isArray(finishedCalledBalls)) {
        finishedCalledBalls = [];
    }
    finishedCalledBalls = finishedCalledBalls
        .map(Number)
        .filter(number => Number.isInteger(number) && number >= 1 && number <= 75);

    const paidWinners = db.prepare(`
        SELECT
            g.id AS game_id,
            g.user_id,
            g.winner_card_number,
            g.prize,
            u.username,
            u.first_name
        FROM games g
        LEFT JOIN users u ON u.id = g.user_id
        WHERE g.match_id = ?
          AND g.result = 'WIN'
          AND g.status = 'PAID'
        ORDER BY g.id ASC
    `).all(matchId);

    for (const winner of paidWinners) {
        const cardNumber = Number(winner.winner_card_number);
        if (!Number.isInteger(cardNumber) || cardNumber < 1 || cardNumber > 200) continue;
        const winningCard = generateServerBingoNumbers(cardNumber);
        const winningPattern = getServerWinningPattern(
            winningCard,
            finishedCalledBalls
        );
        winnerCards.push({
            gameId: Number(winner.game_id),
            userId: Number(winner.user_id),
            cardNumber,
            username: winner.username || null,
            firstName: winner.first_name || null,
            prize: num(winner.prize),
            winningCard,
            winningCells: winningPattern ? winningPattern.cells : [],
            winningPattern: winningPattern || null
        });
    }
}

if (String(match.status || "").toUpperCase() === "CLAIM_WINDOW" && winnerCards.length) {
    const currentWinnerUsers = new Set(winnerCards.map(winner => String(winner.userId)));
    const estimatedShare = Math.floor(
        livePrizePool / currentWinnerUsers.size
    );
    winnerCards.forEach(winner => {
        winner.prize = estimatedShare;
    });
}

players.forEach(game => {

    try {

        game.cardNumbers =
            JSON.parse(
                game.card_numbers || "[]"
            );

        if (!Array.isArray(game.cardNumbers)) {
            game.cardNumbers = [];
        }

    } catch (error) {

        game.cardNumbers = [];

    }

});

players.forEach(game => {
    game.winnerCardNumber =
        game.winner_card_number == null
            ? null
            : Number(game.winner_card_number);
});


const activePlayerCount = new Set(
    players
        .filter(game =>
            Number(game.cards || 0) > 0 &&
            Array.isArray(game.cardNumbers) &&
            game.cardNumbers.length > 0
        )
        .map(game => Number(game.user_id))
).size;

console.log("👥 ACTIVE PLAYER COUNT:", {
    matchId,
    totalGameRecords: players.length,
    activePlayerCount
});



     const games =
    db.prepare(`
        SELECT
            g.id,
            g.user_id,
            g.stake,
            g.cards,
            g.card_numbers,
            g.status,
            g.result,
            g.prize,
            u.username,
            u.first_name
        FROM games g
        LEFT JOIN users u
            ON u.id = g.user_id
        WHERE g.match_id = ?
        ORDER BY g.id ASC
    `).all(matchId);
        const myGame =
            players.find(
                player =>
                    Number(player.user_id) ===
                    Number(req.user.id)
            ) || null;
const callerUserId =
    players.length > 0
        ? Number(players[0].user_id)
        : null;

const isCaller =
    callerUserId !== null &&
    Number(req.user.id) ===
    callerUserId;

    console.log(
    "🎯 CALLER USER ID:",
    callerUserId
);

console.log(
    "👤 CURRENT USER ID:",
    req.user.id,
    "IS CALLER:",
    isCaller
);
        return res.json({

            success: true,

            match: {

                id:
                    match.id,

                gameId:
                    match.id,

                sharedGameId:
                    match.id,

                stake:
                    num(match.stake),

                status:
                    match.status,

                countdown:
                    getMatchCountdown(match),

                prizePool:
                    livePrizePool,

                winnerCount:
    new Set(winnerCards.map(winner => String(winner.userId))).size ||
    Number(match.winner_count || 0),

winnerCards:
    winnerCards,

paid:
    Boolean(match.paid),
               playerCount:
    activePlayerCount,
                isCaller:
                    isCaller,
                minPlayers:
                    MIN_PLAYERS,

                createdAt:
                    match.created_at,

                startedAt:
                    match.started_at,

                finishedAt:
    match.finished_at,

calledBalls:
    match.called_balls
        ? JSON.parse(match.called_balls)
        : [],

currentBall:
    match.current_ball || null
            },

            players,

            myGame

        });

    } catch (error) {

        console.error(
            "MATCH INFO ERROR:",
            error
        );

        return res.status(500).json({

            success: false,

            error:
                "Could not load match"

        });

    }

});


app.post("/api/match/:matchId/call",
    auth,
    (req, res) => {

    console.log(
        "📞 SERVER CALL REQUEST — MATCH:",
        req.params.matchId,
        "USER:",
        req.user?.id
    );

    try {

        const matchId =
            Number.parseInt(
                req.params.matchId,
                10
            );

        if (
            !Number.isInteger(matchId) ||
            matchId <= 0
        ) {

            return res.status(400).json({
                success: false,
                error: "Invalid match ID"
            });

        }


        /*
         * ==========================================
         * TRANSACTION
         *
         * Read + generate + save must happen
         * together.
         * ==========================================
         */

        const result =
            db.transaction(() => {

                const match =
                    db.prepare(`
                        SELECT *
                        FROM matches
                        WHERE id = ?
                    `).get(matchId);


                if (!match) {

                    return {
                        type: "ERROR",
                        status: 404,
                        body: {
                            success: false,
                            error: "Match not found"
                        }
                    };

                }
if (
    String(match.status).toUpperCase() ===
    "FINISHED"
) {

    let calledBalls = [];

    try {

        calledBalls =
            match.called_balls
                ? JSON.parse(
                    match.called_balls
                  )
                : [];

    } catch(error) {

        calledBalls = [];

    }


    if(!Array.isArray(calledBalls)) {

        calledBalls = [];

    }


    calledBalls =
        calledBalls
            .map(Number)
            .filter(
                number =>
                    Number.isInteger(number) &&
                    number >= 1 &&
                    number <= 75
            );


    // ========================================================
    // GET ALL WINNING GAMES
    // ========================================================

    const winningGames =
        db.prepare(`
            SELECT
                user_id,
                card_numbers,
                prize,
                status,
                result
            FROM games
            WHERE match_id = ?
            AND status IN ('WIN', 'PAID')
            AND result = 'WIN'
        `).all(match.id);


    // ========================================================
    // FIND WINNING CARD NUMBERS
    // ========================================================

    const winnerCards = [];


    for(const game of winningGames){

        let cards = [];

        try {

            cards =
                game.card_numbers
                    ? JSON.parse(
                        game.card_numbers
                      )
                    : [];

        } catch(error) {

            cards = [];

        }


        if(!Array.isArray(cards)){
            cards = [];
        }


        cards =
            cards
                .map(Number)
                .filter(
                    cardNumber =>
                        Number.isInteger(
                            cardNumber
                        )
                );


        // Check every card belonging to this winner
        for(const cardNumber of cards){

            const card =
                generateServerBingoNumbers(
                    cardNumber
                );


            if(
                isServerWinningCard(
                    card,
                    calledBalls
                )
            ){

                const winningPattern =
    getServerWinningPattern(
        card,
        calledBalls
    );

winnerCards.push({

    userId:
        Number(game.user_id),

    cardNumber:
        Number(cardNumber),

    prize:
        Number(
            game.prize || 0
        ),

    // EXACT SERVER-GENERATED WINNING CARD
    winningCard:
        card,

    // EXACT WINNING CELLS
    winningCells:
        winningPattern
            ? winningPattern.cells
            : []

});

            }

        }

    }


    console.log(
        "🏁 FINISHED MATCH RESULT:",
        {
            matchId: match.id,
            winnerCount:
                Number(
                    match.winner_count || 0
                ),
            winnerCards
        }
    );


    return {

        type: "SUCCESS",

        body: {

            success: true,

            matchStatus:
                "FINISHED",

            currentBall:
                match.current_ball
                    ? Number(
                        match.current_ball
                      )
                    : null,

            calledBalls,

            winnerCount:
                Number(
                    match.winner_count || 0
                ),

            winnerCards,

            paid:
                Boolean(match.paid)

        }

    };

}
/*
 * ======================================
 * STOP BALL CALLING DURING CLAIM WINDOW
 * ======================================
 */

const matchStatus =
    String(
        match.status || ""
    ).toUpperCase();


if (
    matchStatus === "CLAIM_WINDOW"
) {

    // ----------------------------------
    // Read existing called balls
    // ----------------------------------

    let calledBalls = [];

    try {

        calledBalls =
            match.called_balls
                ? JSON.parse(
                    match.called_balls
                )
                : [];

    } catch(error) {

        console.error(
            "❌ CLAIM WINDOW BALL PARSE ERROR:",
            error
        );

        calledBalls = [];

    }


    if (!Array.isArray(calledBalls)) {

        calledBalls = [];

    }


    calledBalls =
        calledBalls
            .map(Number)
            .filter(
                number =>
                    Number.isInteger(number) &&
                    number >= 1 &&
                    number <= 75
            );


    console.log(
        "🛑 BALL CALL BLOCKED — CLAIM WINDOW:",
        {
            matchId,
            calledCount:
                calledBalls.length,
            currentBall:
                match.current_ball
                    ? Number(
                        match.current_ball
                    )
                    : null
        }
    );


    return {
        type: "SUCCESS",

        body: {

            success: true,

            stopped: true,

            matchStatus:
                "CLAIM_WINDOW",

            currentBall:
                match.current_ball
                    ? Number(
                        match.current_ball
                    )
                    : null,

            calledBalls

        }
    };

}


/*
 * ======================================
 * MATCH MUST BE PLAYING
 * ======================================
 */

if (
    matchStatus !== "PLAYING"
) {

    return {
        type: "ERROR",

        status: 400,

        body: {

            success: false,

            error:
                "Match is not playing",

            matchStatus:
                match.status

        }

    };

}

                /*
                 * ======================================
                 * READ CURRENT SERVER BALLS
                 * ======================================
                 */

                let calledBalls = [];

                try {

                    calledBalls =
                        match.called_balls
                            ? JSON.parse(
                                match.called_balls
                            )
                            : [];

                } catch(error) {

                    calledBalls = [];

                }


                if (!Array.isArray(calledBalls)) {

                    calledBalls = [];

                }


                calledBalls =
                    calledBalls
                        .map(Number)
                        .filter(
                            number =>
                                Number.isInteger(number) &&
                                number >= 1 &&
                                number <= 75
                        );


                /*
                 * ======================================
                 * FIND AVAILABLE NUMBERS
                 * ======================================
                 */

                const available = [];

                for (
                    let number = 1;
                    number <= 75;
                    number++
                ) {

                    if (
                        !calledBalls.includes(number)
                    ) {

                        available.push(number);

                    }

                }


                if (
                    available.length === 0
                ) {

                    return {
                        type: "SUCCESS",
                        body: {

                            success: true,

                            matchStatus:
                                "PLAYING",

                            currentBall:
                                null,

                            calledBalls

                        }
                    };

                }


                /*
                 * ======================================
                 * GENERATE NEXT BALL
                 * ======================================
                 */

                const index =
                    Math.floor(
                        Math.random() *
                        available.length
                    );

                const number =
                    available[index];


                calledBalls.push(
                    number
                );
/*
 * ======================================
 * SERVER-SIDE WINNER DETECTION
 *
 * Check every player's cards immediately
 * after the new ball is added.
 * ======================================
 */

let serverWinnerFound = false;

const activeGames =
    db.prepare(`
        SELECT
            id,
            user_id,
            card_numbers,
            status
        FROM games
        WHERE match_id = ?
          AND status = 'PLAYING'
    `).all(matchId);


for(const game of activeGames){

    let playerCards = [];

    try{

        playerCards =
            game.card_numbers
                ? JSON.parse(
                    game.card_numbers
                )
                : [];

    }catch(error){

        console.error(
            "❌ SERVER CARD JSON ERROR:",
            {
                gameId: game.id,
                error: error.message
            }
        );

        playerCards = [];

    }


    if(!Array.isArray(playerCards)){
        playerCards = [];
    }


    playerCards =
        playerCards
            .map(Number)
            .filter(
                cardNumber =>
                    Number.isInteger(cardNumber) &&
                    cardNumber >= 1 &&
                    cardNumber <= 200
            );


    for(const cardNumber of playerCards){

        const card =
            generateServerBingoNumbers(
                cardNumber
            );


        const won =
            isServerWinningCard(
                card,
                calledBalls
            );


        if(won){

            console.log(
                "🏆 SERVER DETECTED WINNER:",
                {
                    matchId,
                    gameId: game.id,
                    userId: game.user_id,
                    cardNumber,
                    calledCount:
                        calledBalls.length
                }
            );

            serverWinnerFound = true;

            break;

        }

    }


    if(serverWinnerFound){
        break;
    }

}


/*
 * ======================================
 * SAVE SHARED SERVER STATE
 * ======================================
 */
if (serverWinnerFound) {

    db.prepare(`
        UPDATE matches
        SET
            called_balls = ?,
            current_ball = ?,
            status = 'CLAIM_WINDOW',
            winner_claim_started_at = strftime('%Y-%m-%d %H:%M:%f','now')
        WHERE id = ?
          AND status = 'PLAYING'
    `).run(

        JSON.stringify(
            calledBalls
        ),

        number,

        matchId

    );


    // ========================================================
    // FIND ALL WINNERS AFTER SAVING THE WINNING BALL
    // ========================================================

    const winnerCards = [];


    const winnerGames =
        db.prepare(`
            SELECT
                g.id,
                g.user_id,
                g.card_numbers,
                g.prize,
                u.username,
                u.first_name
            FROM games g
            LEFT JOIN users u
                ON u.id = g.user_id
            WHERE g.match_id = ?
              AND g.status = 'PLAYING'
        `).all(matchId);


    for (const game of winnerGames) {

        let cardNumbers = [];

        try {

            cardNumbers =
                game.card_numbers
                    ? JSON.parse(
                        game.card_numbers
                    )
                    : [];

        } catch (error) {

            cardNumbers = [];

        }


        if (!Array.isArray(cardNumbers)) {
            cardNumbers = [];
        }


        for (const cardNumberRaw of cardNumbers) {

            const cardNumber =
                Number(cardNumberRaw);


            if (
                !Number.isInteger(cardNumber) ||
                cardNumber < 1 ||
                cardNumber > 200
            ) {
                continue;
            }


            const card =
                generateServerBingoNumbers(
                    cardNumber
                );


            const won =
                isServerWinningCard(
                    card,
                    calledBalls
                );


            if (won) {

               const winningPattern =
    getServerWinningPattern(
        card,
        calledBalls
    );

winnerCards.push({

    gameId:
        Number(game.id),

    userId:
        Number(game.user_id),

    cardNumber:
        cardNumber,

    username:
        game.username || null,

    firstName:
        game.first_name || null,

    prize:
        Number(
            game.prize || 0
        ),

    // EXACT SERVER-GENERATED WINNING CARD
    winningCard:
        card,

    // EXACT CELLS THAT CREATED THE WIN
    winningCells:
        winningPattern
            ? winningPattern.cells
            : []

});
            }

        }

    }


    console.log(
        "🏆 SHARED MATCH WINNERS:",
        winnerCards
    );


    return {

        type: "SUCCESS",

        body: {

            success: true,

            stopped: true,

            matchStatus:
                "CLAIM_WINDOW",

            currentBall:
                number,

            calledBalls,

            winnerCount:
                winnerCards.length,

            winnerCards

        }

    };

}
                /*
                 * ======================================
                 * SAVE SHARED SERVER STATE
                 * ======================================
                 */

                db.prepare(`
                    UPDATE matches

                    SET
                        called_balls = ?,
                        current_ball = ?

                    WHERE id = ?

                      AND status = 'PLAYING'
                `).run(

                    JSON.stringify(
                        calledBalls
                    ),

                    number,

                    matchId

                );
/*
 * ======================================
 * ALL 75 NUMBERS CALLED — NO WINNER
 * ======================================
 */

if(
    calledBalls.length >= 75
){

    db.prepare(`
        UPDATE matches

        SET
            status = 'FINISHED',
            current_ball = ?

        WHERE id = ?

          AND status = 'PLAYING'
    `).run(
        number,
        matchId
    );


    console.log(
        "🏁 ALL 75 BALLS CALLED — NO WINNER:",
        {
            matchId,
            calledCount:
                calledBalls.length
        }
    );


    return {
        type: "SUCCESS",

        body: {

            success: true,

            matchStatus:
                "FINISHED",

            currentBall:
                number,

            calledBalls,

            winnerCount: 0,

            paid: false

        }
    };

}

                console.log(
                    "🎱 SERVER CALLED BALL:",
                    number,
                    "MATCH:",
                    matchId,
                    "TOTAL CALLED:",
                    calledBalls.length
                );


                /*
                 * ======================================
                 * RETURN EXACT SERVER STATE
                 * ======================================
                 */

                return {
                    type: "SUCCESS",
                    body: {

                        success: true,

                        matchStatus:
                            "PLAYING",

                        currentBall:
                            number,

                        calledBalls

                    }
                };

            })();


        /*
         * ==========================================
         * SEND TRANSACTION RESULT
         * ==========================================
         */

        if (
            result.type === "ERROR"
        ) {

            return res.status(
                result.status
            ).json(
                result.body
            );

        }


        return res.json(
            result.body
        );


    } catch(error) {

        console.error(
            "❌ CALL NUMBER ERROR:",
            error
        );

        console.error(
            "❌ ERROR MESSAGE:",
            error?.message
        );

        console.error(
            "❌ ERROR STACK:",
            error?.stack
        );

        return res.status(500).json({

            success: false,

            error:
                "Could not call Bingo number",

            debug:
                error?.message ||
                "Unknown error"

        });

    }

});
// ======================================================
// JOIN / START GAME
// ======================================================

app.post("/api/game/start", auth, async (req, res) => {
  try {
    const stake = num(req.body.stake);
const cards = Number(req.body.cards);

const cardNumbers = Array.isArray(req.body.cardNumbers)
    ? req.body.cardNumbers.map(Number)
    : [];
    if (cardNumbers.length !== cards) {
    return res.status(400).json({
        success: false,
        error: "Card numbers do not match card count"
    });
}

if (cardNumbers.some(card => !Number.isInteger(card) || card < 1 || card > 200)) {
    return res.status(400).json({
        success: false,
        error: "Invalid card number"
    });
}


    if (!validStake(stake)) {  
      return res.status(400).json({  
        success: false,  
        error: "Invalid stake"  
      });  
    }  

   if (
    !Number.isInteger(cards) ||
    cards < 0 ||
    cards > MAX_CARDS
) {
    return res.status(400).json({
        success: false,
        error: "Invalid number of cards"
    });
}

    const userId = req.user.id;  

    // -----------------------------  
    // FIND OR CREATE WAITING MATCH  
    // -----------------------------  
    let match = findActiveMatch(stake);  

    if (!match) {  
      const result = db.prepare(`  
        INSERT INTO matches (  
          stake, status, prize_pool, winner_count, paid, countdown_seconds, called_balls, current_ball  
        ) VALUES (?, 'WAITING', 0, 0, 0, ?, '[]', '')  
      `).run(stake, COUNTDOWN_SECONDS);  

      const matchId = Number(result.lastInsertRowid);  
      match = db.prepare(`SELECT * FROM matches WHERE id = ?`).get(matchId);  
    }  

    const matchId = Number(match.id);  

    // -----------------------------  
    // CHECK MATCH STATUS  
    // -----------------------------  
    if (match.status === "FINISHED") {  
      return res.status(400).json({  
        success: false,  
        error: "This game has already finished"  
      });  
    }  


    // ==================================================
// LATE PLAYER JOINING A PLAYING MATCH
// ==================================================

if (match.status === "PLAYING") {

    // ----------------------------------------------
    // Check whether this player already has a record
    // ----------------------------------------------

    const existingLateGame = db.prepare(`
        SELECT *
        FROM games
        WHERE match_id = ?
          AND user_id = ?
        LIMIT 1
    `).get(matchId, userId);

    if (existingLateGame) {

        return res.json({

            success: true,

            gameId: matchId,
            sharedGameId: matchId,
            matchId: matchId,

            playerGameId:
                existingLateGame.id,

            stake: stake,

            cards:
                existingLateGame.cards || 0,

            status: "PLAYING",

            playerStatus:
                existingLateGame.status,

            lateJoin: true,

            started: true,

            message:
                "Game already playing. Waiting for next round."

        });

    }

    // ----------------------------------------------
    // DO NOT charge this player
    // DO NOT select cards
    // DO NOT start a new match
    // ----------------------------------------------

    const lateGame = db.prepare(`
        INSERT INTO games (
            match_id,
            user_id,
            stake,
            cards,
            result,
            prize,
            status,
            play_spent,
            main_spent
        )
        VALUES (
            ?,
            ?,
            ?,
            0,
            'WAITING_NEXT_ROUND',
            0,
            'WAITING_NEXT_ROUND',
            0,
            0
        )
    `).run(
        matchId,
        userId,
        stake
    );

    return res.json({

        success: true,

        gameId: matchId,
        sharedGameId: matchId,
        matchId: matchId,

        playerGameId:
            Number(
                lateGame.lastInsertRowid
            ),

        stake: stake,

        cards: 0,

        status: "PLAYING",

        playerStatus:
            "WAITING_NEXT_ROUND",

        lateJoin: true,

        started: true,

        message:
            "Game is already playing. " +
            "Wait for the next card selection."

    });
}
    // -----------------------------  
    // CHECK IF PLAYER ALREADY JOINED  
    // -----------------------------  
    const existingGame = db.prepare(`  
      SELECT * FROM games WHERE match_id = ? AND user_id = ? LIMIT 1  
    `).get(matchId, userId);  

    if (existingGame) {  
       const players= db.prepare(`
        SELECT COUNT(DISTINCT user_id) AS count
        FROM games
        WHERE match_id = ?
          AND COALESCE(cards, 0) > 0
          AND card_numbers IS NOT NULL
          AND TRIM(card_numbers) != ''
          AND TRIM(card_numbers) != '[]'
      `).get(matchId);

      return res.json({  
        success: true,  
        gameId: matchId,  
        sharedGameId: matchId,  
        matchId,  
        playerGameId: existingGame.id,  
        stake: existingGame.stake,  
        cards: existingGame.cards,  
        playerCount: players.count,  
        minPlayers: MIN_PLAYERS,  
        countdown: getMatchCountdown(match),  
        status: match.status,  
        alreadyJoined: true  
      });  
    }  

    const cost = num(stake * cards);  
    const user = db.prepare(`  
      SELECT id, balance, play_balance FROM users WHERE id = ?  
    `).get(userId);  

    if (!user) {  
      return res.status(404).json({  
        success: false,  
        error: "User not found"  
      });  
    }  

    const totalBalance = num(Number(user.balance) + Number(user.play_balance));  
    if (totalBalance < cost) {  
      return res.status(400).json({  
        success: false,  
        error: "Insufficient balance",  
        required: cost,  
        balance: totalBalance  
      });  
    }  

    const playSpent = Math.min(Number(user.play_balance), cost);  
    const mainSpent = num(cost - playSpent);  

    // -----------------------------  
    // TRANSACTION  
    // -----------------------------  
    const transaction = db.transaction(() => {  
      const updateBalance = db.prepare(`  
        UPDATE users  
        SET balance = balance - ?, play_balance = play_balance - ?  
        WHERE id = ? AND balance >= ? AND play_balance >= ?  
      `).run(mainSpent, playSpent, userId, mainSpent, playSpent);  

      if (updateBalance.changes !== 1) {  
        throw new Error("Balance changed. Please try again.");  
      }  

     const gameResult = db.prepare(`
  INSERT INTO games (
    match_id,
    user_id,
    stake,
    cards,
    card_numbers,
    result,
    prize,
    status,
    play_spent,
    main_spent
  )
  VALUES (?, ?, ?, ?, ?, 'STARTED', 0, 'STARTED', ?, ?)
`).run(
    matchId,
    userId,
    stake,
    cards,
    JSON.stringify(cardNumbers),
    playSpent,
    mainSpent
);
      if (!match.countdown_started_at) {  
        db.prepare(`  
          UPDATE matches  
          SET countdown_started_at = CURRENT_TIMESTAMP, countdown_seconds = ?, prize_pool = ?  
          WHERE id = ? AND status = 'WAITING'  
        `).run(COUNTDOWN_SECONDS, 0, matchId);  
      } else {  
        const totalCost = db.prepare(`  
          SELECT COALESCE(SUM(stake * cards), 0) AS total FROM games WHERE match_id = ?  
        `).get(matchId).total;  

        db.prepare(`  
          UPDATE matches SET prize_pool = ? WHERE id = ?  
        `).run(Math.floor(totalCost * WIN_RATE), matchId);
      }  

      // Recalculate the prize pool after every join, including the first.
      const eligibleTotal = db.prepare(`
        SELECT COALESCE(SUM(stake * cards), 0) AS total
        FROM games
        WHERE match_id = ?
          AND COALESCE(cards, 0) > 0
          AND card_numbers IS NOT NULL
          AND TRIM(card_numbers) != ''
          AND TRIM(card_numbers) != '[]'
      `).get(matchId).total;
      db.prepare(`UPDATE matches SET prize_pool = ? WHERE id = ?`)
        .run(Math.floor(eligibleTotal * WIN_RATE), matchId);

      return Number(gameResult.lastInsertRowid);  
    });  

    // Execute transaction  
   const playerGameId = transaction();

// -----------------------------
// RESPONSE
// -----------------------------

const updatedMatch = db.prepare(`
    SELECT *
    FROM matches
    WHERE id = ?
`).get(matchId);

const playerCount = db.prepare(`
    SELECT COUNT(DISTINCT user_id) AS count
    FROM games
    WHERE match_id = ?
      AND COALESCE(cards, 0) > 0
      AND card_numbers IS NOT NULL
      AND TRIM(card_numbers) != ''
      AND TRIM(card_numbers) != '[]'
`).get(matchId).count;

const newBalance = db.prepare(`
    SELECT
        balance,
        play_balance
    FROM users
    WHERE id = ?
`).get(userId);

return res.json({

    success: true,

    // SHARED GAME ID
    gameId: matchId,
    sharedGameId: matchId,
    matchId: matchId,

    // THIS PLAYER'S OWN GAME RECORD
    playerGameId: playerGameId,

    stake: stake,
    cards: cards,

    // SHARED MATCH INFORMATION
    playerCount: playerCount,
    minPlayers: MIN_PLAYERS,

    countdown:
        getMatchCountdown(updatedMatch),

    status:
        updatedMatch.status,

    ready:
        playerCount >= MIN_PLAYERS,

    started:
        updatedMatch.status === "PLAYING",

    balance:
        num(newBalance.balance),

    playBalance:
        num(newBalance.play_balance),

    totalBalance:
        num(
            Number(newBalance.balance) +
            Number(newBalance.play_balance)
        )
});

} catch (err) {

    console.error(
        "GAME START ERROR:",
        err
    );

    return res.status(500).json({
        success: false,
        error:
            err.message ||
            "Failed to start/join game"
    });
}

});
// ============================================================
// FINALIZE SHARED MATCH PAYOUT
// ============================================================


function finalizeMatchPayout(matchId) {

    console.log(
        "💰 FINALIZING MATCH PAYOUT:",
        matchId
    );

    const transaction =
        db.transaction(() => {

            // ==================================================
            // GET MATCH
            // ==================================================

            const match =
                db.prepare(`
                    SELECT *
                    FROM matches
                    WHERE id = ?
                `).get(matchId);

            if (!match) {

                throw new Error(
                    "Match not found: " + matchId
                );

            }


            // ==================================================
            // PREVENT DOUBLE PAYOUT
            // ==================================================

            if (Number(match.paid) === 1) {

                console.log(
                    "⚠️ MATCH ALREADY PAID:",
                    matchId
                );

                return {
                    complete: true,
                    alreadyPaid: true,
                    totalCost: 0,
                    totalPrize: 0,
                    winnerCount: 0,
                    winnerPrize: 0
                };

            }


            // ==================================================
            // GET ALL WINNERS
            // ==================================================

console.log(
    "🔎 PAYOUT DIAGNOSTIC:",
    db.prepare(`
        SELECT id, user_id, status, result, prize
        FROM games
        WHERE match_id = ?
    `).all(matchId)
);

            const winners =
                db.prepare(`
                    SELECT *
                    FROM games
                    WHERE match_id = ?
                      AND status = 'WIN'
                      AND result = 'WIN'
                    ORDER BY id ASC
                `).all(matchId);

            // A player receives one equal share even if multiple winning
            // game rows exist for that same account.
            const winnersByUser = new Map();
            for (const winner of winners) {
                const userId = String(winner.user_id);
                if (!winnersByUser.has(userId)) {
                    winnersByUser.set(userId, []);
                }
                winnersByUser.get(userId).push(winner);
            }
            const winningPlayers = [...winnersByUser.values()];

            console.log(
                "🏆 VERIFIED WINNERS:",
                winners.map(w => ({
                    gameId: w.id,
                    userId: w.user_id,
                    cardNumbers: w.card_numbers,
                    winnerCardNumber:
                        w.winner_card_number,
                    playSpent:
                        Number(w.play_spent || 0),
                    mainSpent:
                        Number(w.main_spent || 0)
                }))
            );


            // ==================================================
            // NO WINNERS
            // ==================================================

            if (winningPlayers.length === 0) {

                console.log(
                    "⚠️ NO WINNERS FOUND:",
                    matchId
                );

                return {
                    complete: false,
                    alreadyPaid: false,
                    totalCost: 0,
                    totalPrize: 0,
                    winnerCount: 0,
                    winnerPrize: 0
                };

            }


            // ==================================================
            // GET ALL MATCH GAMES
            // ==================================================

            const matchGames =
                db.prepare(`
                    SELECT
                        id,
                        user_id,
                        stake,
                        cards,
                        card_numbers,
                        status,
                        result
                    FROM games
                    WHERE match_id = ?
                `).all(matchId);


            // ==================================================
            // TOTAL MONEY USED
            // ==================================================

            const totalCost =
                matchGames.reduce(
                    (total, game) => {

                        let selectedCards = [];
                        try {
                            selectedCards = JSON.parse(game.card_numbers || "[]");
                        } catch (error) {
                            selectedCards = [];
                        }
                        if (
                            Number(game.cards || 0) <= 0 ||
                            !Array.isArray(selectedCards) ||
                            selectedCards.length === 0
                        ) return total;

                        return total + Number(game.stake || 0) * selectedCards.length;

                    },
                    0
                );


            console.log(
                "💵 TOTAL MATCH COST:",
                totalCost
            );


            // ==================================================
            // 85% PRIZE POOL
            // ==================================================

            const totalPrize = Math.floor(totalCost * WIN_RATE);


            // ==================================================
            // NUMBER OF WINNERS
            // ==================================================

            const winnerCount =
                winningPlayers.length;


            // ==================================================
            // WHOLE ETB WINNER SHARE
            // ==================================================

            const winnerPrize = Math.floor(totalPrize / winnerCount);


            console.log(
                "💰 PAYOUT CALCULATION:",
                {
                    matchId,
                    totalCost,
                    totalPrize,
                    winnerCount,
                    winnerPrize
                }
            );


            // ==================================================
            // PAY ALL WINNERS
            // ==================================================

            for (const playerWinningGames of winningPlayers) {
                const winner = playerWinningGames[0];

                // Pay each winner a whole-number share, rounding down.
                const individualPrize = winnerPrize;

                const userId =
                    Number(
                        winner.user_id
                    );


                // ------------------------------------------------
                // CREDIT MAIN BALANCE
                // ------------------------------------------------

                if (individualPrize > 0) {

                    const payment =
                        db.prepare(`
                            UPDATE users
                            SET balance =
                                COALESCE(
                                    balance,
                                    0
                                ) + ?
                            WHERE id = ?
                        `).run(
                            individualPrize,
                            userId
                        );


                    if (
                        payment.changes !== 1
                    ) {

                        throw new Error(
                            `Could not credit winner user ${userId}`
                        );

                    }


                    console.log(
                        "✅ MAIN BALANCE CREDITED:",
                        {
                            userId,
                            amount:
                                individualPrize
                        }
                    );

                }


                // ------------------------------------------------
                // SAVE WINNER PRIZE
                // ------------------------------------------------

                for (const [gameIndex, winningGame] of playerWinningGames.entries()) {
                    const paidGame = db.prepare(`
                        UPDATE games
                        SET
                            prize = ?,
                            status = 'PAID'
                        WHERE id = ?
                          AND status = 'WIN'
                          AND result = 'WIN'
                    `).run(
                        gameIndex === 0 ? individualPrize : 0,
                        winningGame.id
                    );

                    if (paidGame.changes !== 1) {
                        throw new Error(
                            `Could not mark winner game ${winningGame.id} as PAID`
                        );
                    }
                }

                console.log(
                    "🏆 WINNER PAID:",
                    {
                        gameId:
                            winner.id,
                        userId,
                        prize:
                            individualPrize
                    }
                );

            }


            // ==================================================
            // FINISH NON-WINNING GAMES
            // ==================================================

            db.prepare(`
                UPDATE games
                SET
                    status = 'FINISHED'
                WHERE match_id = ?
                  AND status NOT IN ('PAID')
            `).run(matchId);


            // ==================================================
            // FINISH MATCH
            // ==================================================

            db.prepare(`
                UPDATE matches
                SET
                    status = 'FINISHED',
                    paid = 1,
                    winner_count = ?
                WHERE id = ?
            `).run(
                winnerCount,
                matchId
            );


            console.log(
                "✅ MATCH FINISHED:",
                {
                    matchId,
                    totalCost,
                    totalPrize,
                    winnerCount,
                    winnerPrize
                }
            );


            return {

                complete: true,

                alreadyPaid: false,

                totalCost:
                    Number(totalCost),

                totalPrize:
                    Number(totalPrize),

                winnerCount:
                    Number(winnerCount),

                winnerPrize:
                    Number(winnerPrize)

            };

        });


    return transaction();
}
// ======================================================
/* ==================================================
   SERVER BINGO CARD GENERATOR
   Must match frontend generateBingoNumbers()
   ================================================== */
function generateServerBingoNumbers(cardNumber){

    const ranges = [
        [1, 15],    // B
        [16, 30],   // I
        [31, 45],   // N
        [46, 60],   // G
        [61, 75]    // O
    ];

    const columns = [];

    for(let column = 0; column < 5; column++){

        const min = ranges[column][0];
        const max = ranges[column][1];

        const numbers = [];

        // Create only numbers for this column
        for(let n = min; n <= max; n++){
            numbers.push(n);
        }

        // Deterministic shuffle
        let seed =
            Number(cardNumber) * 1000 +
            column * 100;

        for(let i = numbers.length - 1; i > 0; i--){

            seed =
                Math.sin(seed) * 100000;

            const random =
                seed - Math.floor(seed);

            const j =
                Math.floor(
                    random * (i + 1)
                );

            const temp = numbers[i];

            numbers[i] = numbers[j];
            numbers[j] = temp;
        }

        // Five unique numbers
        columns.push(
            numbers.slice(0, 5)
        );
    }

    const grid = [];

    for(let row = 0; row < 5; row++){

        for(let column = 0; column < 5; column++){

            if(row === 2 && column === 2){

                grid.push("FREE");

            }else{

                grid.push(
                    columns[column][row]
                );

            }
        }
    }

    return grid;
}
const testServerCard =
    generateServerBingoNumbers(48);

console.log(
    "🧪 SERVER CARD 48:",
    testServerCard
);

console.log(
    "🧪 CARD LENGTH:",
    testServerCard.length
);

console.log(
    "🧪 FREE CELL:",
    testServerCard[12]
);
/* ==================================================
   SERVER MARK CHECK
   Must match frontend isMarked()
   ================================================== */

function isServerMarked(
    value,
    calledBalls
){

    return (
        value === "FREE" ||
        calledBalls.includes(
            Number(value)
        )
    );
}
function generateServerCards(
    cardNumbers
) {

    const result = {};

    if (
        !Array.isArray(cardNumbers)
    ) {

        return result;

    }


    for (
        const cardNumber of cardNumbers
    ) {

        const number =
            Number(cardNumber);


        if (
            !Number.isInteger(number) ||
            number < 1 ||
            number > 200
        ) {

            continue;

        }


        result[number] =
            generateServerBingoNumbers(
                number
            );

    }


    return result;

}
/* ==================================================
   SERVER WIN CHECK
   Must match frontend isWinningCard()
   ================================================== */

function isServerWinningCard(
    card,
    calledBalls
){

    if(
        !Array.isArray(card) ||
        card.length !== 25
    ){

        return false;
    }

    function marked(value){

        return isServerMarked(
            value,
            calledBalls
        );

    }


    // ----------------------------------------------
    // ROWS
    // ----------------------------------------------

    for(
        let row = 0;
        row < 5;
        row++
    ){

        let complete = true;

        for(
            let column = 0;
            column < 5;
            column++
        ){

            if(
                !marked(
                    card[
                        row * 5 +
                        column
                    ]
                )
            ){

                complete = false;
                break;

            }

        }

        if(complete){

            return true;

        }

    }


    // ----------------------------------------------
    // COLUMNS
    // ----------------------------------------------

    for(
        
        column = 0;
        column < 5;
        column++
    ){

        let complete = true;

        for(
            let row = 0;
            row < 5;
            row++
        ){

            if(
                !marked(
                    card[
                        row * 5 +
                        column
                    ]
                )
            ){

                complete = false;
                break;

            }

        }

        if(complete){

            return true;

        }

    }


    // ----------------------------------------------
    // DIAGONAL 1
    // ----------------------------------------------

    if(
        [0,1,2,3,4].every(
            index =>
                marked(
                    card[
                        index * 5 +
                        index
                    ]
                )
        )
    ){

        return true;

    }


    // ----------------------------------------------
    // DIAGONAL 2
    // ----------------------------------------------

    if(
        [0,1,2,3,4].every(
            index =>
                marked(
                    card[
                        index * 5 +
                        (4 - index)
                    ]
                )
        )
    ){

        return true;

    }


    // ----------------------------------------------
    // FOUR CORNERS
    // ----------------------------------------------

    return (
        marked(card[0]) &&
        marked(card[4]) &&
        marked(card[20]) &&
        marked(card[24])
    );
}

function getServerWinningPattern(card, calledBalls){

    if(
        !Array.isArray(card) ||
        card.length !== 25
    ){
        return null;
    }


    const called =
        new Set(
            calledBalls.map(Number)
        );


    function marked(value){

        if(value === "FREE"){
            return true;
        }

        return called.has(
            Number(value)
        );

    }


    // ==========================================
    // ROWS
    // ==========================================

    for(let row = 0; row < 5; row++){

        const indexes = [
            row * 5,
            row * 5 + 1,
            row * 5 + 2,
            row * 5 + 3,
            row * 5 + 4
        ];


        if(
            indexes.every(
                index =>
                    marked(card[index])
            )
        ){

            return {
                type: "ROW",
                index: row,
                cells: indexes
            };

        }

    }


    // ==========================================
    // COLUMNS
    // ==========================================

    for(let column = 0; column < 5; column++){

        const indexes = [
            column,
            column + 5,
            column + 10,
            column + 15,
            column + 20
        ];


        if(
            indexes.every(
                index =>
                    marked(card[index])
            )
        ){

            return {
                type: "COLUMN",
                index: column,
                cells: indexes
            };

        }

    }


    // ==========================================
    // DIAGONAL: TOP LEFT → BOTTOM RIGHT
    // ==========================================

    const diagonal1 = [
        0,
        6,
        12,
        18,
        24
    ];


    if(
        diagonal1.every(
            index =>
                marked(card[index])
        )
    ){

        return {
            type: "DIAGONAL",
            direction: "TOP_LEFT_BOTTOM_RIGHT",
            cells: diagonal1
        };

    }


    // ==========================================
    // DIAGONAL: TOP RIGHT → BOTTOM LEFT
    // ==========================================

    const diagonal2 = [
        4,
        8,
        12,
        16,
        20
    ];


    if(
        diagonal2.every(
            index =>
                marked(card[index])
        )
    ){

        return {
            type: "DIAGONAL",
            direction: "TOP_RIGHT_BOTTOM_LEFT",
            cells: diagonal2
        };

    }


    // ==========================================
    // FOUR CORNERS
    // ==========================================

    const corners = [
        0,
        4,
        20,
        24
    ];


    if(
        corners.every(
            index =>
                marked(card[index])
        )
    ){

        return {
            type: "CORNERS",
            cells: corners
        };

    }


    return null;

}




app.post("/api/game/finish", auth, (req, res) => {

    try {

        const matchId =
            integer(
                req.body.matchId ||
                req.body.gameId
            );

        let result =
            String(
                req.body.result ||
                "LOSE"
            ).toUpperCase();

        const cardNumber =
            integer(
                req.body.cardNumber
            );


        // ========================================================
        // BASIC VALIDATION
        // ========================================================

        if (!matchId) {

            return res.status(400).json({

                success: false,

                error:
                    "matchId is required"

            });

        }


        if (
            result !== "WIN" &&
            result !== "LOSE"
        ) {

            result = "LOSE";

        }


        // ========================================================
        // GET PLAYER GAME
        // ========================================================

        const game =
            db.prepare(`
                SELECT *
                FROM games
                WHERE match_id = ?
                  AND user_id = ?
                ORDER BY id DESC
                LIMIT 1
            `).get(
                matchId,
                req.user.id
            );


        console.log(
            "🎫 FINISH GAME DEBUG:",
            {
                matchId,
                userId: req.user.id,
                gameId: game?.id,
                gameStatus: game?.status,
                gameCards: game?.cards,
                gameCardNumbers: game?.card_numbers
            }
        );


        // ========================================================
        // PLAYER GAME MUST EXIST
        // ========================================================

        if (!game) {

            return res.status(404).json({

                success: false,

                error:
                    "Player game not found"

            });

        }

        // A returning player may still claim while the match is unpaid.
        // The server revalidates the card against all called balls below.


        // ========================================================
        // GET MATCH
        // ========================================================

        const match =
            db.prepare(`
                SELECT *
                FROM matches
                WHERE id = ?
            `).get(
                matchId
            );


        if (!match) {

            return res.status(404).json({

                success: false,

                error:
                    "Match not found"

            });

        }


        // ========================================================
        // ALREADY FINISHED / PAID
        // ========================================================

        if (
            match.status === "FINISHED" ||
            Number(match.paid) === 1
        ) {

            const user =
                db.prepare(`
                    SELECT
                        balance,
                        play_balance
                    FROM users
                    WHERE id = ?
                `).get(
                    req.user.id
                );


            return res.json({

                success: true,

                alreadyFinished: true,

                gameId:
                    matchId,

                matchId,

                sharedGameId:
                    matchId,

                result:
                    game.result,

                prize:
                    num(game.prize),

                mainBalance:
                    num(
                        user.balance
                    ),

                playBalance:
                    num(
                        user.play_balance
                    ),

                matchStatus:
                    match.status,

                payoutComplete:
                    Boolean(
                        match.paid
                    )

            });

        }


        // ========================================================
        // WINNER VALIDATION
        // ========================================================

        if (result === "WIN") {


            // ----------------------------------------------------
            // 1. VALID CARD NUMBER
            // ----------------------------------------------------

            if (
                !Number.isInteger(cardNumber) ||
                cardNumber < 1 ||
                cardNumber > 200
            ) {

                return res.status(400).json({

                    success: false,

                    error:
                        "Invalid winner card number"

                });

            }


            // ----------------------------------------------------
            // 2. GET PLAYER CARD NUMBERS
            // ----------------------------------------------------

            let playerCards = [];

            try {

                playerCards =
                    game.card_numbers
                        ? JSON.parse(
                            game.card_numbers
                        )
                        : [];

            } catch (error) {

                console.error(
                    "❌ PLAYER CARD PARSE ERROR:",
                    error
                );

                playerCards = [];

            }


            if (!Array.isArray(playerCards)) {

                playerCards = [];

            }


            playerCards =
                playerCards.map(
                    Number
                );


            // ----------------------------------------------------
            // 3. CARD MUST BELONG TO PLAYER
            // ----------------------------------------------------

            if (
                !playerCards.includes(
                    Number(cardNumber)
                )
            ) {

                return res.status(400).json({

                    success: false,

                    error:
                        "Winner card does not belong to this player"

                });

            }


            // ----------------------------------------------------
            // 4. SERVER CALLED BALLS
            // ----------------------------------------------------

            let calledBalls = [];

            try {

                calledBalls =
                    match.called_balls
                        ? JSON.parse(
                            match.called_balls
                        )
                        : [];

            } catch (error) {

                console.error(
                    "❌ CALLED BALLS PARSE ERROR:",
                    error
                );

                calledBalls = [];

            }


            if (!Array.isArray(calledBalls)) {

                calledBalls = [];

            }


            calledBalls =
                calledBalls
                    .map(Number)
                    .filter(
                        number =>
                            Number.isInteger(number) &&
                            number >= 1 &&
                            number <= 75
                    );


            // ----------------------------------------------------
            // 5. GENERATE SERVER CARD
            // ----------------------------------------------------

           winningCard =
    generateServerBingoNumbers(
        Number(cardNumber)
    );

            // ----------------------------------------------------
            // 6. SERVER BINGO CHECK
            // ----------------------------------------------------

            const actuallyWon =
                isServerWinningCard(
                    winningCard,
                    calledBalls
                );
          winningPattern =
    getServerWinningPattern(
        winningCard,
        calledBalls
    );

            console.log(
                "🔎 SERVER WIN CHECK:",
                {
                    matchId,
                    userId: req.user.id,
                    cardNumber,
                    winningCard,
                    calledBalls,
                    calledCount:
                        calledBalls.length,
                    matchStatus:
                        match.status
                }
            );


            // ----------------------------------------------------
            // 7. REJECT INVALID CLAIM
            // ----------------------------------------------------

           if(
    !actuallyWon ||
    !winningPattern
){

    return res.status(400).json({

        success: false,

        error:
            "Invalid Bingo claim"

    });

}

        }


        // ========================================================
        // PREVENT SAME PLAYER CLAIMING AGAIN
        // ========================================================

        if (
            result === "WIN" &&
            game.status === "WIN"
        ) {

            const calculatedPrizePool = Math.floor(
                getSelectedStakeTotal(matchId) * WIN_RATE
            );

            const claimedWinnerCount = db.prepare(`
                SELECT COUNT(DISTINCT user_id) AS count
                FROM games
                WHERE match_id = ?
                  AND result = 'WIN'
                  AND status IN ('WIN', 'PAID')
            `).get(matchId).count;
            const estimatedPrize = Number(match.paid) === 1
                ? num(game.prize)
                : Math.floor(
                    calculatedPrizePool /
                    Math.max(1, claimedWinnerCount)
                );

            return res.json({

                success: true,

                alreadyClaimed: true,

                gameId:
                    matchId,

                matchId,

                sharedGameId:
                    matchId,

                result: "WIN",

                prize:
                    estimatedPrize,

                totalPrize:
                    calculatedPrizePool,

                winnerCount:
                    Number(match.paid) === 1
                        ? Number(match.winner_count || claimedWinnerCount)
                        : claimedWinnerCount,

                matchStatus:
                    match.status,

                payoutComplete:
                    Boolean(
                        match.paid
                    )

            });

        }


        // ========================================================
        // SAVE RESULT
        // ========================================================

        if (result === "WIN") {


            // ----------------------------------------------------
            // IMPORTANT:
            //
            // DO NOT SET FINISHED HERE.
            //
            // Keep status = WIN until payout.
            // This allows finalizeMatchPayout() to find
            // ALL winners.
            // ----------------------------------------------------

            db.prepare(`
                UPDATE games
                SET
                    result = 'WIN',
                    winner_card_number = ?,
                    status = 'WIN',
                    finished_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND user_id = ?
            `).run(
                Number(cardNumber),
                game.id,
                req.user.id
            );


            console.log(
                "🏆 WINNER CLAIM SAVED:",
                {
                    matchId,
                    userId: req.user.id,
                    cardNumber:
                        Number(cardNumber),
                    gameId:
                        game.id
                }
            );


            // ====================================================
            // CHECK WHETHER THIS IS FIRST WINNER
            // ====================================================

            const claimWindow =
                db.prepare(`
                    UPDATE matches

                    SET status = 'CLAIM_WINDOW',
                        winner_claim_started_at = COALESCE(
                            winner_claim_started_at,
                            strftime('%Y-%m-%d %H:%M:%f','now')
                        )

                    WHERE id = ?

                      AND status IN ('PLAYING', 'CLAIM_WINDOW')

                      AND paid = 0
                `).run(
                    matchId
                );


            const firstWinner =
                claimWindow.changes > 0;


            console.log(
                "🏆 WINNER CLAIM STATUS:",
                {
                    matchId,
                    userId: req.user.id,
                    firstWinner,
                    matchStatus:
                        firstWinner
                            ? "CLAIM_WINDOW"
                            : "CLAIM_WINDOW_ALREADY_ACTIVE"
                }
            );


            // ====================================================
            // FIRST WINNER STARTS 3 SECOND TIMER
            // ====================================================

            if (
                firstWinner &&
                !winnerClaimTimers.has(
                    matchId
                )
            ) {


                console.log(
                    "⏳ STARTING 3 SECOND WINNER WINDOW:",
                    matchId
                );


                const timer =
                    setTimeout(
                        () => {

                            try {

                                console.log(
                                    "⏰ 3 SECOND CLAIM WINDOW FINISHED:",
                                    matchId
                                );


                                winnerClaimTimers.delete(
                                    matchId
                                );


                                // --------------------------------
                                // FINALIZE ALL WINNERS
                                // --------------------------------
// --------------------------------
// FINALIZE ALL WINNERS
// --------------------------------

console.log(
    "🔎 BEFORE FINALIZE — CHECKING MATCH GAMES:",
    matchId
);

const gamesBeforePayout =
    db.prepare(`
        SELECT
            id,
            user_id,
            match_id,
            status,
            result,
            play_spent,
            main_spent,
            prize,
            winner_card_number,
            card_numbers
        FROM games
        WHERE match_id = ?
    `).all(matchId);

console.log(
    "🎮 GAMES BEFORE PAYOUT:",
    gamesBeforePayout.map(game => ({
        id: game.id,
        userId: game.user_id,
        matchId: game.match_id,
        status: game.status,
        result: game.result,
        playSpent:
            Number(game.play_spent || 0),
        mainSpent:
            Number(game.main_spent || 0),
        prize:
            Number(game.prize || 0),
        winnerCardNumber:
            game.winner_card_number,
        cardNumbers:
            game.card_numbers
    }))
);

const payout =
    finalizeMatchPayout(
        matchId
    );

                                console.log(
                                    "💰 FINAL PAYOUT COMPLETE:",
                                    {
                                        matchId,
                                        payout
                                    }
                                );


                            } catch (error) {

                                console.error(
                                    "❌ DELAYED PAYOUT ERROR:",
                                    error
                                );

                            }

                        },
                        WINNER_CLAIM_WINDOW_MS
                    );


                winnerClaimTimers.set(
                    matchId,
                    timer
                );

            }

        }


        // ========================================================
        // LOSE
        // ========================================================

        else {

            db.prepare(`
                UPDATE games
                SET
                    result = 'LOSE',
                    status = 'FINISHED',
                    finished_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND user_id = ?
                  AND status NOT IN ('WIN', 'PAID')
            `).run(
                game.id,
                req.user.id
            );

        }


        // ========================================================
        // GET UPDATED GAME
        // ========================================================

        const updatedGame =
            db.prepare(`
                SELECT *
                FROM games
                WHERE id = ?
            `).get(
                game.id
            );


        // ========================================================
        // GET UPDATED MATCH
        // ========================================================

        const updatedMatch =
            db.prepare(`
                SELECT *
                FROM matches
                WHERE id = ?
            `).get(
                matchId
            );


        // ========================================================
        // GET USER BALANCE
        // ========================================================

        const user =
            db.prepare(`
                SELECT
                    balance,
                    play_balance
                FROM users
                WHERE id = ?
            `).get(
                req.user.id
            );


        // ========================================================
        // TOTAL GAME COST
        // ========================================================

        const claimedWinnerCount = db.prepare(`
            SELECT COUNT(DISTINCT user_id) AS count
            FROM games
            WHERE match_id = ?
              AND result = 'WIN'
              AND status IN ('WIN', 'PAID')
        `).get(matchId).count;
        const calculatedPrizePool = Math.floor(
                getSelectedStakeTotal(matchId) * WIN_RATE
            );
        const displayedPrize = Number(updatedMatch.paid) === 1
            ? num(updatedGame.prize)
            : num(
                calculatedPrizePool /
                Math.max(1, claimedWinnerCount)
            );

        const totalCost = getSelectedStakeTotal(matchId);


        // ========================================================
        // RESPONSE
        // ========================================================

        return res.json({

            success: true,

            gameId:
                matchId,

            matchId,

            sharedGameId:
                matchId,

            result:
                updatedGame.result,
            winningCard:
    result === "WIN"
        ? generateServerBingoNumbers(
            Number(cardNumber)
        )
        : null,

winningCells:
    result === "WIN" &&
    winningPattern
        ? winningPattern.cells
        : [],

winningPattern:
    result === "WIN"
        ? winningPattern || null
        : null,
            prize:
                displayedPrize,

            totalPlayerCost:
                totalCost,

            totalPrize:
                calculatedPrizePool,

            winnerCount:
                Number(updatedMatch.paid) === 1
                    ? Number(updatedMatch.winner_count || claimedWinnerCount)
                    : claimedWinnerCount,

            playerCount:
                db.prepare(`
                    SELECT COUNT(DISTINCT user_id) AS count
                    FROM games
                    WHERE match_id = ?
                      AND COALESCE(cards, 0) > 0
                      AND card_numbers IS NOT NULL
                      AND TRIM(card_numbers) != ''
                      AND TRIM(card_numbers) != '[]'
                `).get(
                    matchId
                ).count,

            matchStatus:
                updatedMatch.status,

            payoutComplete:
                Boolean(
                    updatedMatch.paid
                ),

            mainBalance:
                num(
                    user.balance
                ),

            playBalance:
                num(
                    user.play_balance
                )

        });


    } catch (error) {

        console.error(
            "GAME FINISH ERROR:",
            error
        );


        return res.status(500).json({

            success: false,

            error:
                error.message ||
                "Could not finish game"

        });

    }

});
// Reject a submitted Telebirr reference if it already exists in any deposit
// state (pending, approved, or rejected). Reference matching is case-insensitive.
function findExistingDepositByTelebirrReference(reference) {
    const normalized = String(reference || "").trim().toUpperCase();
    if (!normalized) return null;
    return db.prepare(`
        SELECT id, status
        FROM deposits
        WHERE UPPER(COALESCE(extracted_reference, '')) = ?
           OR UPPER(COALESCE(verified_transaction_ref, '')) = ?
        ORDER BY id ASC
        LIMIT 1
    `).get(normalized, normalized) || null;
}

// ======================================================
// CREATE DEPOSIT
// ======================================================
//
// Deposit starts as PENDING.
// It does NOT increase Play Wallet
// until admin approves it.
// ======================================================

app.post(
"/api/deposit",
auth,
async (req, res) => {

try {  

        const rawAmount = Number(req.body.amount);
        if (!Number.isFinite(rawAmount) || rawAmount < MIN_DEPOSIT || rawAmount > MAX_DEPOSIT || Math.round(rawAmount * 100) !== rawAmount * 100) {
            return res.status(400).json({
                success: false,
                error: `Deposit must be between ${MIN_DEPOSIT} and ${MAX_DEPOSIT} ETB with no more than 2 decimal places.`
            });
        }
        const amount = num(rawAmount);

        const reference = String(req.body.reference || "").trim();
        const parsedSms = parseTelebirrTransaction(reference);  

        if (  
            amount <  
            MIN_DEPOSIT  
        ) {  

            return res.status(400).json({  

                success: false,  

                error:  
                    `Minimum deposit is ${MIN_DEPOSIT} ETB`  

            });  
        }  

        if (!reference) {  

            return res.status(400).json({  

                success: false,  

                error:  
                    "Payment reference is required"  

            });  
        }  

        // The player submits their own successful outgoing Send Money confirmation.
        const smsAmountMatches = Number.isFinite(parsedSms.amount) && Math.abs(parsedSms.amount - amount) < 0.005;
        const smsIsOutgoing = parsedSms.direction === "outgoing";
        if (!parsedSms.valid || !parsedSms.reference || !smsAmountMatches || !smsIsOutgoing) {
            return res.status(400).json({
                success: false,
                status: "MISMATCH",
                mismatch: true,
                error: playerText(req.telegramUser.id, "depositMismatch")
            });
        }

        const existingReference = findExistingDepositByTelebirrReference(parsedSms.reference);
        if (existingReference) {
            return res.status(409).json({
                success: false,
                status: "REJECTED",
                duplicate: true,
                error: playerText(req.telegramUser.id, "depositDuplicate", { requestId: existingReference.id })
            });
        }

        const result =  
            db.prepare(`  
                INSERT INTO deposits (  
                    user_id,  
                    amount,  
                    reference,
                    status,
                    extracted_date,
                    extracted_time,
                    extracted_amount,
                    extracted_reference,
                    extracted_status,
                    extracted_from,
                    extracted_to
                )
                VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)  
            `).run(  
                req.user.id,
                amount,
                reference,
                parsedSms.date || null,
                parsedSms.time || null,
                Number.isFinite(parsedSms.amount) ? parsedSms.amount : null,
                parsedSms.reference || null,
                parsedSms.status || null,
                parsedSms.from || null,
                parsedSms.to || null
            );  

        const depositId =  
            Number(  
                result.lastInsertRowid  
            );  

        

        // Receiving-side SMS may already exist, or may arrive later.
        const autoMatch = completeTwoSidedTelebirrDeposit(depositId);
        if (autoMatch) {
            const user = db.prepare("SELECT play_balance FROM users WHERE id = ?").get(autoMatch.userId);
            await sendBotMessage(req.telegramUser.id,
                `✅ Telebirr deposit verified automatically!\n\nAmount: ${autoMatch.amount.toFixed(2)} ETB\nReference: ${autoMatch.reference}\nAdded to Play Wallet: ${autoMatch.totalCredit.toFixed(2)} ETB\n\nPlay Wallet balance: ${num(user?.play_balance || 0).toFixed(2)} ETB`);
            return res.json({
                success: true, status: "APPROVED", automaticallyVerified: true,
                depositId, amount, reference: parsedSms.reference,
                creditedToPlayWallet: autoMatch.totalCredit
            });
        }

        return res.json({
            success: true, depositId, amount, reference: parsedSms.reference,
            status: "WAITING_FOR_RECEIVER_SMS", automaticallyVerified: false,
            message: "Sender SMS received. Waiting for the receiving Telebirr SMS to match."
        });

    } catch (error) {  

        console.error(  
            "DEPOSIT ERROR:",  
            error  
        );  

        res.status(500).json({  

            success: false,  

            error:  
                "Could not submit deposit"  

        });  
    }  
}

);

// ======================================================
// DEPOSIT HISTORY
// ======================================================

app.get(
"/api/deposits",
auth,
(req, res) => {

const deposits =  
        db.prepare(`  
            SELECT  
                id,  
                amount,  
                reference,  
                status,  
                created_at,  
                approved_at  
            FROM deposits  
            WHERE user_id = ?  
            ORDER BY id DESC  
            LIMIT 100  
        `).all(  
            req.user.id  
        );  

    res.json({  

        success: true,  

        deposits  

    });  

}

);

async function notifyAdmins(message, options = {}) {
    const results = await Promise.all(ADMIN_IDS.map(adminId => sendBotMessage(adminId, message, options)));
    const delivered = results.filter(Boolean).length;
    console.log("ADMIN NOTIFICATION DELIVERY:", delivered + "/" + ADMIN_IDS.length);
    return { delivered, total: ADMIN_IDS.length, success: delivered > 0 };
}

// Send deposit alerts with the official Telebirr logo. If Telegram cannot
// send the image, fall back to the original text notification so no request is lost.
async function notifyAdminsWithTelebirrLogo(message, options = {}) {
    const logoPath = path.join(__dirname, "public", "telebirr-logo.webp");
    const results = await Promise.all(ADMIN_IDS.map(async adminId => {
        if (!bot) return false;
        try {
            if (message.length <= 950) {
                await bot.sendPhoto(adminId, logoPath, {
                    caption: message,
                    ...options
                });
            } else {
                await bot.sendPhoto(adminId, logoPath, {
                    caption: "💙 TELEBIRR DEPOSIT NOTIFICATION"
                });
                await bot.sendMessage(adminId, message, options);
            }
            return true;
        } catch (error) {
            console.error("TELEBIRR DEPOSIT PHOTO NOTIFICATION ERROR for", adminId, ":", error.message);
            return sendBotMessage(adminId, message, options);
        }
    }));
    const delivered = results.filter(Boolean).length;
    console.log("TELEBIRR DEPOSIT NOTIFICATION DELIVERY:", delivered + "/" + ADMIN_IDS.length);
    return { delivered, total: ADMIN_IDS.length, success: delivered > 0 };
}

// ======================================================
// ADMIN CHECK
// ======================================================

function isAdmin(chatId) {
    return ADMIN_IDS.includes(String(chatId));
}

// ======================================================
// ADMIN APPROVE DEPOSIT
// ======================================================
//
// approve_deposit:ID
//
// Adds money to PLAY WALLET.
// ======================================================

function approveDeposit(depositId, adminId = "admin") {
    const transaction = db.transaction(() => {
        const deposit = db.prepare("SELECT * FROM deposits WHERE id = ?").get(depositId);
        if (!deposit) throw new Error("Deposit not found");
        if (String(deposit.status).toLowerCase() !== "pending") {
            throw new Error(`Deposit is already ${deposit.status}`);
        }
        const amount = Number(deposit.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Invalid deposit amount: ${deposit.amount}`);

        // Admin manually checks the genuine Telebirr receipt before pressing Approve.
        // Extract a transaction number only for duplicate protection; do not auto-validate payment direction or amount.
        const parsedDepositSms = parseTelebirrTransaction(deposit.reference || "");
        const transactionReference = parsedDepositSms.reference || null;
        if (transactionReference) {
            const used = db.prepare("SELECT id FROM deposits WHERE verified_transaction_ref = ? LIMIT 1")
                .get(transactionReference);
            if (used) throw new Error("This Telebirr transaction reference has already been credited.");
        }

        // 20% promotional bonus applies only when the manually approved deposit is strictly above 200 ETB.
        const bonusAmount = amount >= 200 ? Math.round(amount * 0.20 * 100) / 100 : 0;
        const totalCredit = amount + bonusAmount;
        db.prepare("UPDATE deposits SET status = 'approved', approved_at = CURRENT_TIMESTAMP, reviewed_by = ?, review_note = 'Manually approved by admin', verified_transaction_ref = ?, bonus_amount = ? WHERE id = ?")
            .run(String(adminId), transactionReference, bonusAmount, depositId);
        const wallet = db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?")
            .run(totalCredit, deposit.user_id);
        if (wallet.changes !== 1) throw new Error("User wallet was not updated");

        db.prepare(`INSERT INTO deposit_verification_logs
            (deposit_id, action, transaction_ref, player_amount, admin_id, details)
            VALUES (?, 'MANUAL_APPROVED', ?, ?, ?, ?)`)
            .run(depositId, transactionReference, null, String(adminId),
                `Admin manually approved deposit. Base credit: ${amount} ETB; 20% bonus: ${bonusAmount} ETB; total Play Wallet credit: ${totalCredit} ETB.`);
        return { ...deposit, bonus_amount: bonusAmount, total_credit: totalCredit };
    });
    return transaction();
}

// ======================================================
// ADMIN REJECT DEPOSIT
// ======================================================
//
// reject_deposit:ID
//
// IMPORTANT:
// Money is NOT added to Play Wallet.
// ======================================================

function rejectDeposit(depositId, adminId = "admin") {
    const deposit = db.prepare("SELECT * FROM deposits WHERE id = ?").get(depositId);
    if (!deposit) throw new Error("Deposit not found");
    if (String(deposit.status).toLowerCase() !== "pending") {
        throw new Error(`Deposit is already ${deposit.status}`);
    }
    const playerTransaction = parseTelebirrTransaction(deposit.reference);
    const transaction = db.transaction(() => {
        db.prepare("UPDATE deposits SET status = 'rejected', reviewed_by = ?, review_note = 'Rejected by admin' WHERE id = ? AND LOWER(status) = 'pending'")
            .run(String(adminId), depositId);
        db.prepare(`INSERT INTO deposit_verification_logs
            (deposit_id, action, transaction_ref, player_amount, admin_id, details)
            VALUES (?, 'MANUAL_REJECTED', ?, ?, ?, ?)`)
            .run(depositId, playerTransaction.reference || null,
                Number.isFinite(playerTransaction.amount) ? playerTransaction.amount : null,
                String(adminId), "Admin rejected the deposit.");
    });
    transaction();
    return deposit;
}


// ======================================================
// TELEBIRR REFERENCE EXTRACTION
// Used only to prevent the same submitted transaction reference being credited twice.
// Admin approval itself is always manual.
// ======================================================

function parseTelebirrTransaction(record) {
    const value = String(record || "");
    const refMatch =
        value.match(/Transaction\s*No\.?\s*[:#-]?\s*([A-Z0-9]{6,30})/i) ||
        value.match(/transaction\s+number\s+is\s+([A-Z0-9]{6,30})/i) ||
        value.match(/የሂሳብ\s*እንቅስቃሴ\s*ቁጥርዎ?\s*([A-Z0-9]{6,30})/i) ||
        value.match(/\b(DLV[A-Z0-9?]{6,30})\b/i);
    const amountMatch =
        value.match(/Transaction\s*Amount\s*[:：]?\s*([+-]?)\s*([0-9,]+(?:\.[0-9]{1,2})?)\s*ETB/i) ||
        value.match(/(?:received\s+ETB\s*|ETB\s*)([0-9,]+(?:\.[0-9]{1,2})?)/i) ||
        value.match(/([+-]?[0-9,]+(?:\.[0-9]{1,2})?)\s*ETB/i) ||
        value.match(/([0-9,]+(?:\.[0-9]{1,2})?)\s*ብር/);
    const signed = value.match(/Transaction\s*Amount\s*[:：]?\s*([+-])\s*[0-9,]+(?:\.[0-9]{1,2})?\s*ETB/i);
    const timeMatch = value.match(/\b\d{1,2}:\d{2}:?\d{0,2}\b/);
    const dateMatch = value.match(/\b(?:20\d{2}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]20\d{2})\b/);
    const statusMatch = value.match(/Transaction\s*Status\s*[:：]?\s*([^\r\n]+)/i) ||
        value.match(/^\s*(Completed|Received)\s*$/im);
    const typeMatch = value.match(/Transaction\s*Type\s*[:：]?\s*([^\r\n]+)/i) ||
        value.match(/^\s*(Send\s*Money)\s*$/im);
    const fromMatch = value.match(/Transaction\s*From\s*[:：]?\s*([^\r\n]+)/i);
    const toMatch = value.match(/Transaction\s*To\s*[:：]?\s*([^\r\n]+)/i) ||
        (typeMatch ? value.match(/^\s*(Firaol(?:\s+Kifle)?)\s*$/im) : null);
    const amharicFrom = value.match(/ውድ\s*([^\r\n]+?)(?=\s+ወደ\s+)/);
    const amharicTo = value.match(/ወደ\s*([^(፣\r\n]+(?:\([^)]*\))?)/);
    const receivedFrom = value.match(/received\s+ETB\s*[0-9,.]+\s+from\s+(.+?)\s+on\s+/i);
    const clean = m => m ? m[1].trim().replace(/[;,።]+$/, "") : "";
    const amountText = amountMatch ? (amountMatch[2] || amountMatch[1]) : "";
    const amount = amountText ? Number(amountText.replace(/,/g, "")) : NaN;
    const isTransactionDetail = Boolean(refMatch && typeMatch && toMatch && statusMatch && amountMatch && /send\s*money/i.test(clean(typeMatch)) && /completed/i.test(clean(statusMatch)));
    const isOutgoing = /ልከዋል|Send\s*Money/i.test(value);
    const isIncoming = /you\s+have\s+received|received\s+ETB/i.test(value);
    const status = clean(statusMatch).toLowerCase() || (isOutgoing ? "completed" : (isIncoming ? "received" : ""));
    const transactionType = clean(typeMatch).toLowerCase();
    return {
        format: isTransactionDetail ? "transaction_detail" : (amharicFrom ? "amharic_sender_sms" : (isIncoming ? "receiver_sms" : "unknown")),
        reference: refMatch ? refMatch[1].toUpperCase() : "",
        amount: Number.isFinite(amount) ? Math.abs(amount) : NaN,
        direction: signed ? (signed[1] === "+" ? "incoming" : "outgoing") : (isOutgoing ? "outgoing" : (isIncoming ? "incoming" : "unknown")),
        from: clean(fromMatch) || (amharicFrom ? amharicFrom[1].trim() : (receivedFrom ? receivedFrom[1].replace(/\([^)]*\)/g, "").trim() : "")),
        to: clean(toMatch) || (amharicTo ? amharicTo[1].trim() : ""),
        transactionType,
        status,
        date: dateMatch ? dateMatch[0] : "",
        time: timeMatch ? timeMatch[0] : "",
        valid: Boolean(refMatch && amountMatch && ((isTransactionDetail && transactionType === "send money" && status === "completed") || status === "received" || /ልከዋል/i.test(value) || isIncoming))
    };
}


// Match the player's outgoing confirmation against the receiving SIM's incoming SMS.
// Wallet credit and the unique transaction-reference lock are committed atomically.
function completeTwoSidedTelebirrDeposit(depositId) {
    const deposit = db.prepare("SELECT * FROM deposits WHERE id = ?").get(depositId);
    if (!deposit || String(deposit.status).toLowerCase() !== "pending") return null;
    const playerSms = parseTelebirrTransaction(deposit.reference || "");
    if (!playerSms.valid || playerSms.direction !== "outgoing") return null;
    // OCR can confuse one reference character with "?". Use the receiving
    // SIM's actual transaction reference to resolve exactly one unknown OCR
    // character; never guess a character without an exact incoming-SMS match.
    const receiverCandidates = db.prepare(
        "SELECT * FROM telebirr_sms_inbox WHERE direction = 'incoming' ORDER BY id DESC LIMIT 200"
    ).all();
    const receiverSms = receiverCandidates.find(row => {
        const actual = String(row.transaction_ref || "").toUpperCase();
        const ocrRef = String(playerSms.reference || "").toUpperCase();
        if (actual === ocrRef) return true;
        if ((ocrRef.match(/\?/g) || []).length !== 1 || actual.length !== ocrRef.length) return false;
        return [...ocrRef].every((ch, index) => ch === "?" || ch === actual[index]);
    });
    if (!receiverSms || receiverSms.direction !== "incoming") return null;
    const verifiedReference = String(receiverSms.transaction_ref || "").toUpperCase();
    const receiverParsed = parseTelebirrTransaction(receiverSms.message_body || "");
    const amountMatches = Math.abs(Number(deposit.amount) - playerSms.amount) < 0.005 &&
        Math.abs(Number(deposit.amount) - Number(receiverSms.amount)) < 0.005;
    const normalizeTelebirrDate = raw => {
        const value = String(raw || "").replace(/-/g, "/");
        let match = value.match(new RegExp("^([0-9]{4})/([0-9]{1,2})/([0-9]{1,2})$"));
        if (match) {
            const year = match[1], first = Number(match[2]), second = Number(match[3]);
            // Sender SMS may use YYYY/DD/MM; receiver SMS uses DD/MM/YYYY.
            return first > 12
                ? String(first).padStart(2, "0") + "/" + String(second).padStart(2, "0") + "/" + year
                : String(second).padStart(2, "0") + "/" + String(first).padStart(2, "0") + "/" + year;
        }
        match = value.match(new RegExp("^([0-9]{1,2})/([0-9]{1,2})/(20[0-9]{2})$"));
        if (match) return String(Number(match[1])).padStart(2, "0") + "/" +
            String(Number(match[2])).padStart(2, "0") + "/" + match[3];
        return "";
    };
    const dateMatches = Boolean(normalizeTelebirrDate(playerSms.date) &&
        normalizeTelebirrDate(playerSms.date) === normalizeTelebirrDate(receiverParsed.date));
    const timeToSeconds = raw => {
        const parts = String(raw || "").split(":").map(Number);
        if (parts.length < 2 || parts.length > 3 || parts.some(part => !Number.isFinite(part))) return null;
        const [hours, minutes, seconds = 0] = parts;
        if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) return null;
        return hours * 3600 + minutes * 60 + seconds;
    };
    const playerTimeSeconds = timeToSeconds(playerSms.time);
    const receiverTimeSeconds = timeToSeconds(receiverParsed.time);
    const timeMatches = playerTimeSeconds !== null && receiverTimeSeconds !== null &&
        Math.abs(playerTimeSeconds - receiverTimeSeconds) <= 5 * 60;
    const senderName = String(playerSms.from || "").trim().toLowerCase().replace(/[^a-z]/g, "");
    const receiverName = String(receiverParsed.from || "").trim().toLowerCase().replace(/[^a-z]/g, "");
    // Sender SMS text includes the sender name, while the Telebirr
    // transaction-detail screenshot may show only "Transaction To: Firaol".
    // For that screenshot format, verify the displayed recipient is our
    // configured receiving account name instead of requiring sender-name OCR.
    const screenshotRecipientMatches = playerSms.format === "transaction_detail" &&
        /^firaol(?:\s+kifle)?$/i.test(String(playerSms.to || "").trim());
    const nameMatches = Boolean(
        (senderName && receiverName &&
            (receiverName.startsWith(senderName) || senderName.startsWith(receiverName))) ||
        screenshotRecipientMatches
    );
    if (!amountMatches ||
        !dateMatches || !timeMatches || !nameMatches ||
        !/^(completed|received)$/.test(String(receiverSms.transaction_status || "").toLowerCase())) {
        db.prepare("UPDATE telebirr_sms_inbox SET processing_status = 'MISMATCH' WHERE id = ?")
            .run(receiverSms.id);
        return null;
    }
    const transaction = db.transaction(() => {
        const fresh = db.prepare("SELECT * FROM deposits WHERE id = ?").get(depositId);
        if (!fresh || String(fresh.status).toLowerCase() !== "pending") return null;
        const used = db.prepare("SELECT id FROM deposits WHERE verified_transaction_ref = ? LIMIT 1")
            .get(playerSms.reference);
        if (used) return null;
        const amount = Number(fresh.amount);
        const bonusAmount = amount >= 200 ? Math.round(amount * 0.20 * 100) / 100 : 0;
        const totalCredit = amount + bonusAmount;
        const updated = db.prepare(`UPDATE deposits
            SET status = 'approved', approved_at = CURRENT_TIMESTAMP,
                reviewed_by = 'telebirr_sms_auto_match',
                review_note = 'Automatically approved after two-sided Telebirr SMS match',
                verified_transaction_ref = ?, bonus_amount = ?
            WHERE id = ? AND LOWER(status) = 'pending'`)
            .run(verifiedReference, bonusAmount, depositId);
        if (updated.changes !== 1) return null;
        const wallet = db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?")
            .run(totalCredit, fresh.user_id);
        if (wallet.changes !== 1) throw new Error("Could not credit Play Wallet");
        db.prepare("UPDATE telebirr_sms_inbox SET matched_deposit_id = ?, processing_status = 'AUTO_CREDITED' WHERE id = ?")
            .run(depositId, receiverSms.id);
        db.prepare(`INSERT INTO deposit_verification_logs
            (deposit_id, action, transaction_ref, player_amount, admin_id, details)
            VALUES (?, 'AUTO_APPROVED_TWO_SIDED_SMS', ?, ?, 'system', ?)`)
            .run(depositId, playerSms.reference, amount,
                `Both sender and receiver SMS matched. Base credit: ${amount}; bonus: ${bonusAmount}; total: ${totalCredit} ETB.`);
        return { userId: fresh.user_id, amount, bonusAmount, totalCredit, reference: playerSms.reference };
    });
    return transaction();
}

// ======================================================
// TELEBIRR SMS WEBHOOK
// SMS is compared with the player's sender-side confirmation before any wallet credit.
// ======================================================

app.post("/api/webhooks/telebirr-sms", async (req, res) => {
    try {
        if (!TELEBIRR_SMS_WEBHOOK_TOKEN) {
            console.error("Telebirr SMS webhook disabled: token is not configured");
            return res.status(503).json({ success: false, error: "Webhook is not configured" });
        }

        const authorization = String(req.headers.authorization || "");
        const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
        const expectedBuffer = Buffer.from(TELEBIRR_SMS_WEBHOOK_TOKEN);
        const suppliedBuffer = Buffer.from(supplied);
        if (!supplied || suppliedBuffer.length !== expectedBuffer.length ||
            !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) {
            return res.status(401).json({ success: false, error: "Unauthorized" });
        }

        // Accept ordinary JSON, JSON containing unescaped SMS line breaks, and
        // URL-encoded payloads. This keeps the SMS Forwarder template unchanged.
        let payload = req.body;
        if (typeof payload === "string") {
            try {
                payload = JSON.parse(payload);
            } catch (_) {
                // Escape literal CR/LF only while inside JSON strings, then parse.
                let repaired = "";
                let inString = false;
                let escaped = false;
                for (const ch of payload) {
                    if (inString && (ch === "\n" || ch === "\r")) {
                        repaired += ch === "\n" ? "\\n" : "\\r";
                        escaped = false;
                        continue;
                    }
                    repaired += ch;
                    if (inString) {
                        if (escaped) escaped = false;
                        else if (ch === "\\") escaped = true;
                        else if (ch === '"') inString = false;
                    } else if (ch === '"') {
                        inString = true;
                    }
                }
                try {
                    payload = JSON.parse(repaired);
                } catch (_) {
                    const form = new URLSearchParams(payload);
                    payload = Object.fromEntries(form.entries());
                }
            }
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            return res.status(400).json({ success: false, error: "Invalid SMS payload" });
        }

        const nested = payload.payload && typeof payload.payload === "object" ? payload.payload : payload;
        const sender = String(nested.sender || nested.from || payload.sender || "").trim();
        const body = String(nested.body || nested.message || nested.content || payload.body || "").trim();
        const receivedDate = String(nested.date || nested.receivedAt || nested.time || payload.date || "").trim();

        // Only accept real receiving-SIM metadata supplied by the forwarder.
        // Do not trust a static SIM number typed into a custom JSON template.
        const simCandidates = [
            nested.recipient, nested.simPhoneNumber, nested.sim_phone_number,
            nested.phoneNumber, nested.sim, nested.simNumberPhone,
            payload.recipient, payload.simPhoneNumber, payload.sim_phone_number,
            payload.phoneNumber, payload.sim
        ].filter(value => value !== undefined && value !== null && String(value).trim() !== "");
        const normalizePhone = value => {
            let digits = String(value || "").replace(/[^0-9]/g, "");
            if (digits.startsWith("251")) digits = "0" + digits.slice(3);
            else if (digits.length === 9 && digits.startsWith("9")) digits = "0" + digits;
            return digits;
        };
        const allowedSim = normalizePhone(TELEBIRR_ALLOWED_SIM_NUMBER);
        const receivedSim = simCandidates.map(normalizePhone).find(value => value && value === allowedSim);
        if (!allowedSim || !receivedSim) {
            console.warn("Rejected Telebirr SMS: missing or disallowed receiving SIM metadata", {
                sender, receivedSimFields: simCandidates.length
            });
            return res.status(403).json({
                success: false,
                error: "SMS rejected: receiving SIM is not verified. Only the registered Telebirr SIM is accepted."
            });
        }

        if (sender !== "127" || !body || body.length > 5000) {
            return res.status(400).json({ success: false, error: "Invalid SMS payload" });
        }

        const parsed = parseTelebirrTransaction(body);
        if (!parsed.reference || !Number.isFinite(parsed.amount) || parsed.amount <= 0) {
            return res.status(202).json({ success: true, status: "RECEIVED_UNPARSED" });
        }

        const existingInbox = db.prepare(
            "SELECT id FROM telebirr_sms_inbox WHERE transaction_ref = ?"
        ).get(parsed.reference);

        if (existingInbox) {
            const linkedDeposit = db.prepare(`
                SELECT id FROM deposits WHERE status = 'pending'
                  AND UPPER(COALESCE(extracted_reference, '')) = ?
                ORDER BY id ASC LIMIT 1
            `).get(parsed.reference);
            const autoMatch = linkedDeposit ? completeTwoSidedTelebirrDeposit(linkedDeposit.id) : null;
            if (autoMatch) {
                const user = db.prepare("SELECT play_balance, telegram_id FROM users WHERE id = ?").get(autoMatch.userId);
                await sendBotMessage(user.telegram_id,
                    `✅ Telebirr deposit verified automatically!\n\nAmount: ${autoMatch.amount.toFixed(2)} ETB\nReference: ${autoMatch.reference}\nAdded to Play Wallet: ${autoMatch.totalCredit.toFixed(2)} ETB\n\nPlay Wallet balance: ${num(user.play_balance).toFixed(2)} ETB`);
            }
            return res.status(200).json({
                success: true, status: autoMatch ? "AUTO_CREDITED" : "DUPLICATE_SMS",
                inboxId: existingInbox.id, walletCredited: Boolean(autoMatch)
            });
        }

        const pending = db.prepare(`
            SELECT id, amount FROM deposits
            WHERE status = 'pending'
              AND UPPER(COALESCE(extracted_reference, '')) = ?
            ORDER BY id ASC LIMIT 1
        `).get(parsed.reference);

        const inserted = db.prepare(`
            INSERT INTO telebirr_sms_inbox
            (sender, message_body, received_date, transaction_ref, amount, direction,
             transaction_status, matched_deposit_id, processing_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            sender, body, receivedDate, parsed.reference, parsed.amount,
            parsed.direction, parsed.status, pending ? pending.id : null,
            pending && Math.abs(Number(pending.amount) - parsed.amount) < 0.005
                ? "MATCHED_AWAITING_TRUSTED_VERIFICATION" : "RECEIVED_FOR_REVIEW"
        );

        const autoMatch = pending ? completeTwoSidedTelebirrDeposit(pending.id) : null;
        if (autoMatch) {
            const user = db.prepare("SELECT play_balance, telegram_id FROM users WHERE id = ?").get(autoMatch.userId);
            await sendBotMessage(user.telegram_id,
                `✅ Telebirr deposit verified automatically!\n\nAmount: ${autoMatch.amount.toFixed(2)} ETB\nReference: ${autoMatch.reference}\nAdded to Play Wallet: ${autoMatch.totalCredit.toFixed(2)} ETB\n\nPlay Wallet balance: ${num(user.play_balance).toFixed(2)} ETB`);
        }
        return res.status(200).json({
            success: true,
            status: autoMatch ? "AUTO_CREDITED" : (pending ? "WAITING_FOR_FULL_MATCH" : "RECEIVED_FOR_REVIEW"),
            inboxId: Number(inserted.lastInsertRowid),
            matchedDepositId: pending ? Number(pending.id) : null,
            walletCredited: Boolean(autoMatch)
        });
    } catch (error) {
        console.error("TELEBIRR SMS WEBHOOK ERROR:", error);
        return res.status(500).json({ success: false, error: "Could not process SMS" });
    }
});

// ======================================================
// CREATE WITHDRAWAL
// ======================================================
//
// Withdrawal uses MAIN WALLET only.
//
// When submitted:
//     Main Wallet -> reserved/deducted
//
// Admin APPROVE:
//     money remains deducted
//
// Admin REJECT:
//     money is returned to Main Wallet
// ======================================================

app.post(
"/api/withdraw",
auth,
async (req, res) => {

try {  

        const amount =  
            num(  
                req.body.amount  
            );  

        const accountDetails =  
            String(  
                req.body.accountDetails ||  
                req.body.account_details ||  
                ""  
            ).trim();  

        if (  
            amount <  
            MIN_WITHDRAW  
        ) {  

            return res.status(400).json({  

                success: false,  

                error:  
                    `Minimum withdrawal is ${MIN_WITHDRAW} ETB`  

            });  
        }  

        if (!accountDetails) {  

            return res.status(400).json({  

                success: false,  

                error:  
                    "Account details are required"  

            });  
        }  

        // ------------------------------------------------  
        // TRANSACTION  
        // ------------------------------------------------  

        const approvedDepositTotal = getApprovedDepositTotal(req.user.id);
        if (approvedDepositTotal < MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL) {
            const remaining = num(MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL - approvedDepositTotal);
            return res.status(403).json({
                success: false,
                error: `Withdrawal requires at least 50 ETB in approved deposit history. Your approved deposits: ${approvedDepositTotal} ETB. You need ${remaining} ETB more.`,
                approvedDepositTotal,
                requiredApprovedDeposits: MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL,
                remainingApprovedDeposits: remaining
            });
        }

        const transaction =  
            db.transaction(() => {  

                const user =  
                    db.prepare(`  
                        SELECT  
                            balance  
                        FROM users  
                        WHERE id = ?  
                    `).get(  
                        req.user.id  
                    );  

                if (!user) {  

                    throw new Error(  
                        "User not found"  
                    );  

                }  

                const balance =  
                    num(  
                        user.balance  
                    );  

                if (  
                    balance <  
                    amount  
                ) {  

                    throw new Error(  
                        "Insufficient Main Wallet balance"  
                    );  

                }  

                // ----------------------------------------  
                // RESERVE MONEY  
                // ----------------------------------------  

                const debit = db.prepare(`
                    UPDATE users
                    SET balance = ROUND(balance - ?, 2)
                    WHERE id = ? AND balance >= ?
                `).run(amount, req.user.id, amount);

                if (debit.changes !== 1) {
                    throw new Error("Insufficient Main Wallet balance");
                }  

                // ----------------------------------------  
                // CREATE WITHDRAWAL  
                // ----------------------------------------  

                const result =  
                    db.prepare(`  
                        INSERT INTO withdrawals (  
                            user_id,  
                            telegram_id,  
                            amount,  
                            account_details,  
                            status  
                        )  
                        VALUES (  
                            ?,  
                            ?,  
                            ?,  
                            ?,  
                            'pending'  
                        )  
                    `).run(  
                        req.user.id,  
                        String(  
                            req.telegramUser.id  
                        ),  
                        amount,  
                        accountDetails  
                    );  

                return Number(  
                    result.lastInsertRowid  
                );  
            });  

        const withdrawalId =  
            transaction();  

        const updatedUser =  
            db.prepare(`  
                SELECT  
                    balance,  
                    play_balance  
                FROM users  
                WHERE id = ?  
            `).get(  
                req.user.id  
            );  

        

        const telegramUser = req.telegramUser || {};
        const adminName = req.user.first_name || telegramUser.first_name || "Player";
        const adminUsername = telegramUser.username ? "@" + telegramUser.username : "No username";
        let adminDelivery = { delivered: 0, total: ADMIN_IDS.length, success: false };
        try {
            adminDelivery = await notifyAdmins(`🔴🟥━━━━━━━━━━━━━━━━━━
❤️ NEW WITHDRAWAL REQUEST
🔴 WITHDRAWAL • MINI APP
━━━━━━━━━━━━━━━━━━

🆔 Request ID: ${withdrawalId}
👤 Name: ${adminName}
📛 Username: ${adminUsername}
🆔 የTelegram መለያ፦ ${telegramUser.id || req.user.telegram_id}

🏦 Payment account: ${accountDetails}
💵 መጠን፦ ${amount} ETB
📌 Status: PENDING

⚠️ Amount already deducted from Main Wallet.`,
                {
                    reply_markup: {
                        inline_keyboard: [[
                            { text: "✅ Approve", callback_data: `approve_withdrawal:${withdrawalId}` },
                            { text: "❌ Reject", callback_data: `reject_withdrawal:${withdrawalId}` }
                        ]]
                    }
                }
            );
        } catch (notifyError) {
            console.error("MINI APP WITHDRAWAL ADMIN NOTIFICATION ERROR:", notifyError);
        }

        res.json({  

            success: true,  

            withdrawalId,  

            amount,  

            accountDetails,  

            status:  
                "PENDING",  

            mainBalance:  
                num(  
                    updatedUser.balance  
                ),  

            playBalance:  
                num(  
                    updatedUser.play_balance  
                ),  

            adminNotified: adminDelivery.success,
            message: adminDelivery.success
                ? "Withdrawal submitted and admin notified."
                : "Withdrawal saved, but Telegram admin notification failed. Please contact support."  

        });  

    } catch (error) {  

        console.error(  
            "WITHDRAW ERROR:",  
            error  
        );  

        res.status(400).json({  

            success: false,  

            error:  
                error.message ||  
                "Could not submit withdrawal"  

        });  
    }  
}

);

// ======================================================
// WITHDRAWAL HISTORY
// ======================================================

app.get(
"/api/withdrawals",
auth,
(req, res) => {

const withdrawals =  
        db.prepare(`  
            SELECT  
                id,  
                amount,  
                account_details,  
                status,  
                created_at,  
                approved_at  
            FROM withdrawals  

            WHERE user_id = ?  

            ORDER BY id DESC  

            LIMIT 100  
        `).all(  
            req.user.id  
        );  

    res.json({  

        success: true,  

        withdrawals  

    });  

}

);

// ======================================================
// APPROVE WITHDRAWAL
// ======================================================
//
// Money was already reserved when the
// user submitted the withdrawal.
//
// Therefore APPROVAL does NOT subtract
// the money again.
// ======================================================

function approveWithdrawal(
withdrawalId
) {

const transaction =  
    db.transaction(() => {  

        const withdrawal =  
            db.prepare(`  
                SELECT *  
                FROM withdrawals  
                WHERE id = ?  
            `).get(  
                withdrawalId  
            );  

        if (!withdrawal) {  

            throw new Error(  
                "Withdrawal not found"  
            );  

        }  

        if (  
            withdrawal.status !==  
            "pending"  
        ) {  

            throw new Error(  
                `Withdrawal is already ${withdrawal.status}`  
            );  

        }  

        db.prepare(`  
            UPDATE withdrawals  

            SET  
                status = 'approved',  
                approved_at =  
                    CURRENT_TIMESTAMP  

            WHERE id = ?  
        `).run(  
            withdrawalId  
        );  

        return withdrawal;  
    });  

return transaction();

}

// ======================================================
// REJECT WITHDRAWAL
// ======================================================
//
// The amount was reserved from Main Wallet.
//
// When rejected, refund it.
// ======================================================

function rejectWithdrawal(
withdrawalId
) {

const transaction =  
    db.transaction(() => {  

        const withdrawal =  
            db.prepare(`  
                SELECT *  
                FROM withdrawals  
                WHERE id = ?  
            `).get(  
                withdrawalId  
            );  

        if (!withdrawal) {  

            throw new Error(  
                "Withdrawal not found"  
            );  

        }  

        if (  
            withdrawal.status !==  
            "pending"  
        ) {  

            throw new Error(  
                `Withdrawal is already ${withdrawal.status}`  
            );  

        }  

        // ----------------------------------------------  
        // REFUND MAIN WALLET  
        // ----------------------------------------------  

        db.prepare(`  
            UPDATE users  

            SET  
                balance =  
                    balance + ?  

            WHERE id = ?  
        `).run(  
            num(  
                withdrawal.amount  
            ),  
            withdrawal.user_id  
        );  

        // ----------------------------------------------  
        // MARK REJECTED  
        // ----------------------------------------------  

        db.prepare(`  
            UPDATE withdrawals  

            SET  
                status = 'rejected'  

            WHERE id = ?  
        `).run(  
            withdrawalId  
        );  

        return withdrawal;  
    });  

return transaction();

}

// ======================================================
// TELEGRAM BOT
// ======================================================

let bot = null;
const userState = {};
const depositSessions = new Map();
if (BOT_TOKEN) {

bot =  
    new TelegramBot(  
        BOT_TOKEN,  
        {  
            polling: true  
        }  
    );  

console.log(  
    "✅ Telegram bot polling started"  
);

// JOIN & EARN reminders: only message players who have not joined BOTH spaces.
// Each player receives the reminder in their currently selected language.
// Membership is rechecked before every reminder; confirmed members are permanently excluded.
const JOIN_EARN_LANGUAGE_WAVES = [
    {
        key: "en",
        text: "🎁 <b>FRICK BINGO — JOIN & EARN 10 ETB!</b>\\n\\n🔥 Ready for a bonus? Join our official Telegram channel AND chat group to unlock <b>10 ETB</b>!\\n\\n📢 Join the channel — earn 5 ETB\\n👥 Join the chat group — earn 5 ETB\\n\\n✅ Once you have joined BOTH, tap <b>CLAIM 10 ETB</b> below. We will verify your membership automatically. Your reward goes straight to your <b>Play Wallet</b>!"
    },
    {
        key: "am",
        text: "🎁 <b>FRICK BINGO — ይቀላቀሉና 10 ETB ያግኙ!</b>\\n\\n🔥 ልዩ ጉርሻ ይፈልጋሉ? የFrick Bingo ኦፊሴላዊ ቻናልን እና የውይይት ቡድኑን ሁለቱንም ይቀላቀሉና <b>10 ETB</b> ያግኙ!\\n\\n📢 ቻናሉን ይቀላቀሉ — 5 ETB\\n👥 የውይይት ቡድኑን ይቀላቀሉ — 5 ETB\\n\\n✅ ሁለቱንም ከተቀላቀሉ በኋላ <b>10 ETB ይቀበሉ</b> የሚለውን ይጫኑ። አባልነትዎን በራስ-ሰር እናረጋግጣለን። ሽልማቱ ወደ <b>Play Wallet</b> ይገባል!"
    },
    {
        key: "om",
        text: "🎁 <b>FRICK BINGO — MAKAMAA, 10 ETB ARGADHAA!</b>\\n\\n🔥 Badhaasa addaa barbaadduu? Chaanaalii Telegramii fi garee marii Frick Bingo lamaan isaanii iyyuu makamaa; <b>10 ETB</b> argadhaa!\\n\\n📢 Chaanaalii makamaa — 5 ETB\\n👥 Garee marii makamaa — 5 ETB\\n\\n✅ Lamaan isaanii erga makamtaan booda, <b>10 ETB FUDHADHU</b> tuqaa. Miseensummaa keessan ofumaan mirkaneessina. Badhaasni gara <b>Play Wallet</b> keessaniitti dabalama!"
    },
    {
        key: "ti",
        text: "🎁 <b>FRICK BINGO — ተጸንበሩን 10 ETB ርኸቡን!</b>\\n\\n🔥 ፍሉይ ሽልማት ትደልዩ ዶ? ናብ ወግዓዊ ቻናል Frick Bingoን ጉጅለ ዘተኡን ክልቲኦም ተጸንበሩ፤ <b>10 ETB</b> ርኸቡ!\\n\\n📢 ቻናል ተጸንበሩ — 5 ETB\\n👥 ጉጅለ ዘተ ተጸንበሩ — 5 ETB\\n\\n✅ ክልቲኦም ምስ ተጸንበርኩም፡ <b>10 ETB ተቐበሉ</b> ዝብል ጠውቑ። ኣባልነትኩም ብኣውቶማቲክ ክንረጋግጽ ኢና። ሽልማትኩም ናብ <b>Play Wallet</b> ይኣቱ!"
    }
];
const JOIN_EARN_REMINDER_INTERVAL_MS = 30 * 60 * 1000;
const JOIN_EARN_TEXT_BY_LANGUAGE = Object.fromEntries(JOIN_EARN_LANGUAGE_WAVES.map(item => [item.key, item.text]));
const JOIN_EARN_KEYBOARDS = {
    en: { inline_keyboard: [
        [{ text: "📢 Join Channel", url: "https://t.me/frickbingo" }],
        [{ text: "👥 Join Chat Group", url: "https://t.me/Frickbingochat" }],
        [{ text: "🎁 CLAIM 10 ETB", callback_data: "claim_join_earn_10" }]
    ]},
    am: { inline_keyboard: [
        [{ text: "📢 ቻናሉን ይቀላቀሉ", url: "https://t.me/frickbingo" }],
        [{ text: "👥 የውይይት ቡድኑን ይቀላቀሉ", url: "https://t.me/Frickbingochat" }],
        [{ text: "🎁 10 ETB ይቀበሉ", callback_data: "claim_join_earn_10" }]
    ]},
    om: { inline_keyboard: [
        [{ text: "📢 Chaanaalii makamaa", url: "https://t.me/frickbingo" }],
        [{ text: "👥 Garee marii makamaa", url: "https://t.me/Frickbingochat" }],
        [{ text: "🎁 10 ETB FUDHADHU", callback_data: "claim_join_earn_10" }]
    ]},
    ti: { inline_keyboard: [
        [{ text: "📢 ቻናል ተጸንበሩ", url: "https://t.me/frickbingo" }],
        [{ text: "👥 ጉጅለ ዘተ ተጸንበሩ", url: "https://t.me/Frickbingochat" }],
        [{ text: "🎁 10 ETB ተቐበሉ", callback_data: "claim_join_earn_10" }]
    ]}
};

// Preserve the existing one-time public posts to the channel and group.
// These posts are separate from the targeted private reminders sent to players.
async function runJoinEarnPublicLanguageWaves() {
    const stateKey = "join_earn_language_wave_index_v1";
    const nextAtKey = "join_earn_language_wave_next_at_v1";
    const state = db.prepare("SELECT setting_value FROM bot_settings WHERE setting_key = ?").get(stateKey);
    let index = Number(state?.setting_value || 0);
    if (!Number.isInteger(index) || index < 0 || index >= JOIN_EARN_LANGUAGE_WAVES.length) return;
    const nextAt = Number(db.prepare("SELECT setting_value FROM bot_settings WHERE setting_key = ?").get(nextAtKey)?.setting_value || 0);
    if (nextAt > Date.now()) {
        setTimeout(runJoinEarnPublicLanguageWaves, Math.min(nextAt - Date.now(), 60 * 60 * 1000));
        return;
    }
    const wave = JOIN_EARN_LANGUAGE_WAVES[index];
    for (const destination of ["@frickbingo", "@Frickbingochat"]) {
        try {
            await bot.sendMessage(destination, wave.text, {
                parse_mode: "HTML",
                disable_web_page_preview: true,
                reply_markup: JOIN_EARN_KEYBOARDS[wave.key]
            });
        } catch (error) {
            console.error("JOIN & EARN CHANNEL/GROUP MESSAGE ERROR:", destination, error.message);
        }
    }
    index += 1;
    db.prepare("INSERT OR REPLACE INTO bot_settings (setting_key, setting_value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)")
        .run(stateKey, String(index));
    if (index < JOIN_EARN_LANGUAGE_WAVES.length) {
        const gapMs = 30 * 60 * 1000;
        db.prepare("INSERT OR REPLACE INTO bot_settings (setting_key, setting_value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)")
            .run(nextAtKey, String(Date.now() + gapMs));
        setTimeout(runJoinEarnPublicLanguageWaves, gapMs);
    } else {
        db.prepare("INSERT OR REPLACE INTO bot_settings (setting_key, setting_value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)")
            .run(nextAtKey, "0");
        console.log("All four public JOIN & EARN language posts have been sent.");
    }
}

// A failed Telegram membership lookup is treated as unknown, never as "not joined".
// This prevents reminders being sent just because Telegram temporarily failed to verify.
async function checkJoinEarnMembershipForReminder(telegramId) {
    const results = await Promise.all(Object.entries(JOIN_REWARD_TARGETS).map(async ([type, target]) => {
        try {
            const member = await bot.getChatMember(target.chat, String(telegramId));
            const joined = ["creator", "administrator", "member"].includes(member.status) ||
                (member.status === "restricted" && member.is_member === true);
            return [type, joined];
        } catch (error) {
            console.error("JOIN & EARN REMINDER MEMBERSHIP CHECK ERROR:", type, telegramId, error.message);
            return [type, null];
        }
    }));
    const membership = Object.fromEntries(results);
    if (membership.channel === null || membership.group === null) return null;
    return membership;
}

let joinEarnReminderSchedulerRunning = false;
async function runJoinEarnPlayerReminders() {
    if (!bot || joinEarnReminderSchedulerRunning) return;
    joinEarnReminderSchedulerRunning = true;
    try {
        const now = Date.now();
        const duePlayers = db.prepare(`
            SELECT u.id, u.telegram_id, u.language, s.last_sent_at
            FROM users u
            LEFT JOIN join_reward_reminder_state s ON s.user_id = u.id
            WHERE u.telegram_id IS NOT NULL
              AND u.telegram_id != ''
              AND s.completed_at IS NULL
              AND (s.last_sent_at IS NULL OR s.last_sent_at <= ?)
            ORDER BY u.id ASC
        `).all(now - JOIN_EARN_REMINDER_INTERVAL_MS);

        for (const player of duePlayers) {
            const membership = await checkJoinEarnMembershipForReminder(player.telegram_id);
            if (!membership) continue;

            if (membership.channel && membership.group) {
                db.prepare(`
                    INSERT INTO join_reward_reminder_state (user_id, completed_at)
                    VALUES (?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET completed_at = COALESCE(join_reward_reminder_state.completed_at, excluded.completed_at)
                `).run(player.id, now);
                console.log("JOIN & EARN reminders stopped: both memberships confirmed for", player.telegram_id);
                continue;
            }

            const language = normalizeLanguage(player.language);
            const reminderText = JOIN_EARN_TEXT_BY_LANGUAGE[language] || JOIN_EARN_TEXT_BY_LANGUAGE.en;
            const keyboard = JOIN_EARN_KEYBOARDS[language] || JOIN_EARN_KEYBOARDS.en;

            // Record the attempt first so a blocked/unreachable bot chat is not retried every minute.
            db.prepare(`
                INSERT INTO join_reward_reminder_state (user_id, last_sent_at)
                VALUES (?, ?)
                ON CONFLICT(user_id) DO UPDATE SET last_sent_at = excluded.last_sent_at
            `).run(player.id, now);

            try {
                await bot.sendMessage(player.telegram_id, reminderText, {
                    parse_mode: "HTML",
                    disable_web_page_preview: true,
                    reply_markup: keyboard
                });
            } catch (error) {
                console.error("JOIN & EARN PLAYER REMINDER ERROR:", player.telegram_id, error.message);
            }
        }
    } catch (error) {
        console.error("JOIN & EARN PLAYER REMINDER SCHEDULER ERROR:", error);
    } finally {
        joinEarnReminderSchedulerRunning = false;
    }
}

setTimeout(runJoinEarnPublicLanguageWaves, 30000);
setTimeout(runJoinEarnPlayerReminders, 30000);
setInterval(runJoinEarnPlayerReminders, 60 * 1000);

bot.setMyCommands([
    { command: "start", description: "🚀 Start Frick Bingo" },
    { command: "play", description: "🎮 Play Bingo" },
    { command: "balance", description: "💰 Check Wallet Balance" },
    { command: "deposit", description: "📥 Deposit Money" },
    { command: "withdraw", description: "📤 Withdraw Money" },
    { command: "spin", description: "🍀 Lucky Spin" },
    { command: "history", description: "📜 Game History" },
    { command: "top", description: "🏆 Top Players" },
    { command: "help", description: "❓ Help and Support" },
    { command: "language", description: "🌍 Change language" }
]).then(() => {
    console.log("✅ All 9 Frick Bingo Telegram commands registered");
}).catch(error => {
    console.error("❌ Could not register Telegram commands:", error.message);
});

const localizedCommandSets = {
    am: [
        ["start","🚀 Frick Bingo ጀምር"],["play","🎮 ቢንጎ ተጫወት"],["balance","💰 ዋሌት ቀሪ ሂሳብ"],["deposit","📥 ገንዘብ አስገባ"],["withdraw","📤 ገንዘብ አውጣ"],["spin","🍀 የዕድል ጎማ"],["history","📜 የጨዋታ ታሪክ"],["top","🏆 ከፍተኛ ተጫዋቾች"],["help","❓ እገዛ እና ድጋፍ"],["language","🌍 ቋንቋ ቀይር"]
    ],
    om: [
        ["start","🚀 Frick Bingo jalqabi"],["play","🎮 Bingo taphadhu"],["balance","💰 Baalansii wallettii"],["deposit","📥 Maallaqa galchi"],["withdraw","📤 Maallaqa baasi"],["spin","🍀 Marsaa carraa"],["history","📜 Seenaa taphaa"],["top","🏆 Taphattoota olaanoo"],["help","❓ Gargaarsa"],["language","🌍 Afaan jijjiiri"]
    ],
    ti: [
        ["start","🚀 Frick Bingo ጀምር"],["play","🎮 ቢንጎ ተጻወት"],["balance","💰 ቀሪ ሕሳብ ዋሌት"],["deposit","📥 ገንዘብ ኣእቱ"],["withdraw","📤 ገንዘብ ኣውጽእ"],["spin","🍀 ዙር ዕድል"],["history","📜 ታሪኽ ጸወታ"],["top","🏆 ቀዳሞት ተጻወትቲ"],["help","❓ ሓገዝን ደገፍን"],["language","🌍 ቋንቋ ቀይር"]
    ]
};
// Apply the player's chosen language to Telegram's native command menu
// for this individual chat (independent of the Telegram app's UI language).
async function setPlayerTelegramCommandMenu(chatId, language) {
    if (!bot || !chatId) return;
    const code = normalizeLanguage(language);
    const commands = code === "en"
        ? [
            ["start","🚀 Start Frick Bingo"],["play","🎮 Play Bingo"],
            ["balance","💰 Check Wallet Balance"],["deposit","📥 Deposit Money"],
            ["withdraw","📤 Withdraw Money"],["spin","🍀 Lucky Spin"],
            ["history","📜 Game History"],["top","🏆 Top Players"],
            ["help","❓ Help and Support"],["language","🌍 Change language"]
        ]
        : localizedCommandSets[code];
    if (!commands) return;
    await bot.setMyCommands(
        commands.map(([command, description]) => ({command, description})),
        {scope:{type:"chat",chat_id:Number(chatId)}}
    );
}

for (const [languageCode, commands] of Object.entries(localizedCommandSets)) {
    bot.setMyCommands(
        commands.map(([command, description]) => ({ command, description })),
        { language_code: languageCode }
    ).catch(error => console.error("Could not set localized Telegram commands:", languageCode, error.message));
}

bot.setChatMenuButton({
    menu_button: WEB_APP_URL
        ? {
            type: "web_app",
            text: "🎮 Play Bingo",
            web_app: { url: WEB_APP_URL }
        }
        : { type: "commands" }
}).then(() => {
    console.log(
        WEB_APP_URL
            ? "✅ Telegram menu button opens Frick Bingo Mini App"
            : "⚠️ Telegram menu button opens bot commands (WEB_APP_URL missing)"
    );
}).catch(error => {
    console.error("❌ Could not configure Telegram Mini App menu button:", error.message);
});

} else {

console.warn(  
    "⚠️ BOT_TOKEN is not configured"  
);

}

// ======================================================
// BOT SEND MESSAGE HELPER
// ======================================================

async function sendBotMessage(
chatId,
text,
options = {}
) {
    if (!bot) {
        console.error("BOT MESSAGE ERROR: Telegram bot is not initialized.");
        return false;
    }

    try {
        await bot.sendMessage(chatId, text, options);
        return true;
    } catch (error) {
        console.error("BOT MESSAGE ERROR for", chatId, ":", error.message);
        return false;
    }
}

// ======================================================
// AUTOMATIC 12-HOUR FINANCIAL REPORTS — ETHIOPIA TIME
// Sends at 07:00 and 19:00 (UTC+3). Only approved
// deposits and approved withdrawals are included.
// ======================================================
const FINANCIAL_REPORT_TIMEZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
const FINANCIAL_REPORT_INTERVAL_MS = 60 * 1000;
let financialReportSchedulerBusy = false;

function formatFinancialReportDate(epochMs) {
    const local = new Date(epochMs + FINANCIAL_REPORT_TIMEZONE_OFFSET_MS);
    const pad = value => String(value).padStart(2, "0");
    return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
}

function getFinancialReportWindow(nowMs = Date.now()) {
    const localNow = new Date(nowMs + FINANCIAL_REPORT_TIMEZONE_OFFSET_MS);
    const year = localNow.getUTCFullYear();
    const month = localNow.getUTCMonth();
    const day = localNow.getUTCDate();
    const hour = localNow.getUTCHours();

    let boundaryHour;
    let boundaryDate = new Date(Date.UTC(year, month, day));

    if (hour >= 19) {
        boundaryHour = 19;
    } else if (hour >= 7) {
        boundaryHour = 7;
    } else {
        boundaryHour = 19;
        boundaryDate = new Date(Date.UTC(year, month, day - 1));
    }

    const boundaryLocalMs = Date.UTC(
        boundaryDate.getUTCFullYear(),
        boundaryDate.getUTCMonth(),
        boundaryDate.getUTCDate(),
        boundaryHour
    );
    const endMs = boundaryLocalMs - FINANCIAL_REPORT_TIMEZONE_OFFSET_MS;
    const startMs = endMs - 12 * 60 * 60 * 1000;
    const key = formatFinancialReportDate(endMs).replace(/[ :]/g, "-");

    return { startMs, endMs, key };
}

function toFinancialReportSqlUtc(epochMs) {
    return new Date(epochMs).toISOString().slice(0, 19).replace("T", " ");
}

async function sendScheduledFinancialReport() {
    if (!bot || financialReportSchedulerBusy) return;
    financialReportSchedulerBusy = true;

    try {
        const window = getFinancialReportWindow();
        const settingKey = "financial_report_last_sent_slot";
        const lastSent = db.prepare(
            "SELECT setting_value FROM bot_settings WHERE setting_key = ?"
        ).get(settingKey);

        if (lastSent && lastSent.setting_value === window.key) return;

        const startUtc = toFinancialReportSqlUtc(window.startMs);
        const endUtc = toFinancialReportSqlUtc(window.endMs);

        const deposits = db.prepare(`
            SELECT COUNT(*) AS transaction_count,
                   COALESCE(SUM(amount), 0) AS total_amount
            FROM deposits
            WHERE LOWER(status) = 'approved'
              AND approved_at IS NOT NULL
              AND approved_at >= ?
              AND approved_at < ?
        `).get(startUtc, endUtc);

        const withdrawals = db.prepare(`
            SELECT COUNT(*) AS transaction_count,
                   COALESCE(SUM(amount), 0) AS total_amount
            FROM withdrawals
            WHERE LOWER(status) = 'approved'
              AND approved_at IS NOT NULL
              AND approved_at >= ?
              AND approved_at < ?
        `).get(startUtc, endUtc);

        const depositTotal = num(deposits.total_amount);
        const withdrawalTotal = num(withdrawals.total_amount);
        const netFlow = num(depositTotal - withdrawalTotal);
        const startLabel = formatFinancialReportDate(window.startMs);
        const endLabel = formatFinancialReportDate(window.endMs);
        const reportType = endLabel.endsWith("07:00") ? "MORNING" : "EVENING";
        const netLabel = netFlow >= 0
            ? `+${netFlow.toFixed(2)} ETB`
            : `-${Math.abs(netFlow).toFixed(2)} ETB`;

        const message = [
            `📊 FRICK BINGO — ${reportType} FINANCIAL REPORT`,
            "",
            `🕒 Period: ${startLabel} – ${endLabel} (Ethiopia time)`,
            "",
            "🟢 APPROVED DEPOSITS",
            `Total: ${depositTotal.toFixed(2)} ETB`,
            `Transactions: ${Number(deposits.transaction_count || 0)}`,
            "",
            "🔴 APPROVED WITHDRAWALS",
            `Total: ${withdrawalTotal.toFixed(2)} ETB`,
            `Transactions: ${Number(withdrawals.transaction_count || 0)}`,
            "",
            `💰 NET FLOW: ${netLabel}`,
            "",
            "Only approved transactions are included."
        ].join("\n");

        const sent = await sendBotMessage(ADMIN_CHAT_ID, message);
        if (!sent) {
            console.error("FINANCIAL REPORT NOT SENT; it will retry on the next scheduler check.");
            return;
        }

        db.prepare(`
            INSERT INTO bot_settings (setting_key, setting_value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(setting_key) DO UPDATE SET
                setting_value = excluded.setting_value,
                updated_at = CURRENT_TIMESTAMP
        `).run(settingKey, window.key);

        console.log("✅ AUTOMATIC FINANCIAL REPORT SENT:", {
            slot: window.key,
            adminChatId: ADMIN_CHAT_ID,
            depositTotal,
            withdrawalTotal
        });
    } catch (error) {
        console.error("AUTOMATIC FINANCIAL REPORT ERROR:", error);
    } finally {
        financialReportSchedulerBusy = false;
    }
}

setInterval(
    sendScheduledFinancialReport,
    FINANCIAL_REPORT_INTERVAL_MS
);

let cachedTelegramBotUsername = "";

const BINGO_CHANNEL_TARGET = String(
    process.env.BINGO_CHANNEL_ID ||
    process.env.BINGO_CHANNEL_USERNAME ||
    "@frickbingo"
).trim();

// =====================================================
// LUCKY SPIN SCHEDULER — 8h cycles, 3m announcement
// =====================================================
const LUCKY_SPIN_CYCLE_MS = 8 * 60 * 60 * 1000;
const LUCKY_SPIN_ANNOUNCE_MS = 3 * 60 * 1000;
let luckySpinSchedulerBusy = false;

async function broadcastLuckySpinStart(event){
    const message = "🎡 <b>FRICK BINGO — የዕድል ጎማ!</b>\n\n🔥 የዕድል ጎማው በ3 ደቂቃ ውስጥ ይጀምራል!\n\n🎁 10 እድለኛ ተጫዋቾች ከ <b>5 ETB to 20 ETB</b> እያንዳንዳቸው ሊያሸንፉ ይችላሉ።\n\n👉 Frick Bingoን ይክፈቱና <b>የዕድል ጎማውን ይቀላቀሉ</b> ቆጠራው ከማለቁ በፊት።\n\n🍀 መልካም ዕድል!";
    if(bot){
        try{ await bot.sendMessage(BINGO_CHANNEL_TARGET,message,{parse_mode:"HTML"}); }
        catch(error){ console.error("LUCKY SPIN CHANNEL ANNOUNCEMENT ERROR:",error.message); }
        const users = db.prepare("SELECT telegram_id FROM users").all();
        for(const user of users){
            try{ await bot.sendMessage(user.telegram_id,message,{parse_mode:"HTML"}); }
            catch(error){ console.error("LUCKY SPIN PLAYER ANNOUNCEMENT ERROR:",error.message); }
        }
    }
    db.prepare("UPDATE lucky_spin_events SET announced=1 WHERE id=? AND status='OPEN'").run(event.id);
}

async function completeLuckySpin(event){
    const closed=db.transaction(()=>{
        const current=db.prepare("SELECT status FROM lucky_spin_events WHERE id=?").get(event.id);
        if(!current||current.status!=="OPEN") return false;
        db.prepare("UPDATE lucky_spin_events SET status='COMPLETED',completed_at=? WHERE id=? AND status='OPEN'").run(Date.now(),event.id);
        const now=Date.now();
        db.prepare("INSERT INTO lucky_spin_events (starts_at,ends_at) VALUES (?,?)").run(now,now+LUCKY_SPIN_CYCLE_MS);
        return true;
    })();
    if(!closed) return;
    const winners=db.prepare(`SELECT u.first_name,u.username,w.reward FROM lucky_spin_winners w JOIN users u ON u.id=w.user_id WHERE w.event_id=? ORDER BY w.id ASC`).all(event.id);
    let resultText="🏆 <b>FRICK BINGO — የዕድል ጎማ ውጤቶች</b>\\n\\n";
    resultText+=winners.length?winners.map((w,i)=>`${i+1}. ${escapeHtml(w.first_name||w.username||"Player")} — <b>${num(w.reward)} ETB</b>`).join("\\n")+"\\n\\n🎁 ሽልማቶች ወደ የጨዋታ ዋሌት ተጨምረዋል!":"በዚህ ዙር አሸናፊ አልተገኘም። የቀጣዩ የዕድል ጎማ ቆጠራ ተጀምሯል።";
    if(bot){try{await bot.sendMessage(BINGO_CHANNEL_TARGET,resultText,{parse_mode:"HTML"});}catch(error){console.error("LUCKY SPIN RESULT CHANNEL ERROR:",error.message);}}
}
async function processLuckySpin(){
    if(luckySpinSchedulerBusy) return;
    luckySpinSchedulerBusy = true;
    try{
        const event = getOpenLuckySpin();
        const remaining = event.ends_at - Date.now();
        if(remaining <= LUCKY_SPIN_ANNOUNCE_MS && remaining > 0 && !event.announced){
            await broadcastLuckySpinStart(event);
        }
        if(remaining <= 0){
            const entrants=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id=?").get(event.id).count;
            const spun=db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_spins WHERE event_id=?").get(event.id).count;
            if(entrants===0||spun>=entrants) await completeLuckySpin(event);
        }
    }catch(error){ console.error("LUCKY SPIN SCHEDULER ERROR:",error); }
    finally{ luckySpinSchedulerBusy=false; }
}
setTimeout(()=>processLuckySpin(),5000);
setInterval(()=>processLuckySpin(),10000);

function escapeHtml(value){
    return String(value).replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
}

const WEEKLY_REWARD_CHECK_INTERVAL_MS = 60 * 1000;
setTimeout(() => announceWeeklyCompetition().catch(error => console.error("WEEKLY COMPETITION ERROR:", error)), 10000);
setInterval(() => announceWeeklyCompetition().catch(error => console.error("WEEKLY COMPETITION ERROR:", error)), WEEKLY_REWARD_CHECK_INTERVAL_MS);

const CHANNEL_BROADCAST_INTERVAL_MS = 3 * 60 * 60 * 1000;
const PLAYER_BROADCAST_INTERVAL_MS = 12 * 60 * 60 * 1000;
const DEPOSIT_PROMO_BROADCAST_INTERVAL_MS = 2 * 60 * 60 * 1000;
const AMHARIC_DEPOSIT_PROMO_MESSAGES = [
    "🎁 <b>የFrick Bingo ልዩ የተቀማጭ ጉርሻ!</b>\n\n<b>200 ብር እና ከዚያ በላይ</b> በTelebirr ያስገቡ፤ ከተቀማጭዎ <b>20% ተጨማሪ ጉርሻ</b> ያግኙ!\n\nምሳሌ፦ 250 ብር ሲያስገቡ 50 ብር ጉርሻ ያገኛሉ። ጉርሻው ወደ Play Wallet ይጨመራል።\n\n✅ ክፍያው በአስተዳዳሪ ከተረጋገጠ በኋላ ይጨመራል።",
    "💰 <b>ተጨማሪ 20% ጉርሻ ያግኙ!</b>\n\n200 ብር እና ከዚያ በላይ ያስገቡና 20% ተጨማሪ ያግኙ። የተጨመረው ጉርሻ በቀጥታ ወደ Play Wallet ይገባል።\n\n🎮 ለምሳሌ 500 ብር ተቀማጭ = 100 ብር ጉርሻ!\n\n📌 ጉርሻው የሚሰጠው አስተዳዳሪው ክፍያውን ካጸደቀ በኋላ ብቻ ነው።",
    "🔥 <b>የተቀማጭ ጉርሻ እድሉን አያምልጥዎ!</b>\n\n200 ETB እና ከዚያ በላይ በTelebirr ሲያስገቡ <b>20% ቦነስ</b> ያገኛሉ። ይህ ጉርሻ ከተቀማጭዎ ጋር ተደምሮ ወደ Play Wallet ይገባል።\n\n🎁 300 ብር ያስገቡ = 60 ብር ተጨማሪ!\n\nክፍያው በአስተዳዳሪ ከተፈቀደ በኋላ ጉርሻው ይጨመራል።",
    "🎱 <b>Frick Bingo የ20% ጉርሻ ያቀርብልዎታል!</b>\n\n200 ብር እና ከዚያ በላይ ተቀማጭ ያድርጉና 20% ተጨማሪ ብር ያግኙ።\n\nምሳሌ፦ 1,000 ብር ተቀማጭ ሲያደርጉ 200 ብር ጉርሻ ያገኛሉ።\n\n💳 ጉርሻው ወደ Play Wallet ይጨመራል፤ ክፍያው በአስተዳዳሪ መጽደቅ አለበት።"
];
const BROADCAST_CHECK_INTERVAL_MS = 60 * 1000;
// Keep separate player-facing broadcast texts 30–60 minutes apart.
// The timestamp is stored in SQLite so a Railway restart does not reset the gap.
const PLAYER_TEXT_GAP_MIN_MS = 30 * 60 * 1000;
const PLAYER_TEXT_GAP_MAX_MS = 60 * 60 * 1000;
let broadcastSchedulerRunning = false;

function getNextPlayerTextAt() {
    const row = db.prepare("SELECT setting_value FROM bot_settings WHERE setting_key = 'next_player_text_at'").get();
    return Number(row?.setting_value || 0);
}

function scheduleNextPlayerTextGap() {
    const gapMs = PLAYER_TEXT_GAP_MIN_MS + Math.floor(Math.random() * (PLAYER_TEXT_GAP_MAX_MS - PLAYER_TEXT_GAP_MIN_MS + 1));
    const nextAt = Date.now() + gapMs;
    db.prepare(`
        INSERT INTO bot_settings (setting_key, setting_value, updated_at)
        VALUES ('next_player_text_at', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(setting_key) DO UPDATE SET
            setting_value = excluded.setting_value,
            updated_at = CURRENT_TIMESTAMP
    `).run(String(nextAt));
    console.log("📨 Next player broadcast allowed after", new Date(nextAt).toISOString());
}

const AMHARIC_CHANNEL_INVITATIONS = [
    "🎮 <b>Frick Bingo</b> — አዲሱ እና አጓጊው የቢንጎ ጨዋታ በቴሌግራምዎ!\n\nዘና ይበሉ፣ ቁጥሮችን ያዛምዱ፣ እና ከጓደኞችዎ ጋር በመወዳደር እድልዎን ይሞክሩ። በቀላሉ ከስልክዎ ሆነው ያለምንም ተጨማሪ አፕሊኬሽን መጫወት ይጀምሩ!\n\n✨ ዛሬውኑ ይቀላቀሉን እና ዕድልዎን ይፈትሹ!",
    "<b>ወደ Frick Bingo እንኳን በደህና መጡ!</b> 🚀\n\nFrick Bingo በዘመናዊ መልኩ የተዘጋጀ፣ ፈጣን እና እጅግ አዝናኝ የሆነ የቢንጎ ጨዋታ ተሞክሮ ነው። በቴሌግራም ሚኒ አፕ (Mini App) መልክ የተሰራ በመሆኑ በማንኛውም ሰዓት እና ቦታ በቀላሉ መጫወት ይችላሉ።\n\n- <b>ፈጣን እና ቀላል አጨዋወት:</b> ምንም ውስብስብ ሂደት የለውም፤ ገብተው ወዲያው ይጀምሩ።\n- <b>ከፍተኛ መዝናኛ:</b> ለብቻም ሆነ ከጓደኞች ጋር በመሆን የሚጫወቱት አጓጊ ጨዋታ።\n- <b>ምቹ ተሞክሮ:</b> በቀጥታ ከቴሌግራም ቦታችን ጋር የተገናኘ።\n\nጨዋታውን አሁኑኑ ጀምረው የቢንጎ አሸናፊ ይሁኑ! 🎯"
];

const AMHARIC_PLAYER_INVITATIONS = [
    "🎉 ፍሪክ ቢንጎ ይጫወቱ! 🎱\n\nካርድዎን ይምረጡ፣ የቢንጎ ቁጥሮችን ይከታተሉ እና ዕድልዎን ይሞክሩ!\n\n👇 ጨዋታውን ለመክፈት ከታች ይጫኑ።",
    "✨ የቢንጎ ደስታ ይጠብቅዎታል! ✨\n\nከFrick Bingo ጋር ይቀላቀሉ፣ ካርድ ይምረጡ እና ይጫወቱ።\n\n🎮 አሁን ለመጀመር ከታች ይጫኑ።",
    "🔥 የቢንጎ ጊዜ ነው! 🔥\n\nጓደኞችዎን ይጋብዙ፣ ቁጥሮቹን ይከታተሉ እና ይደሰቱ።\n\n👇 Frick Bingoን ለመጫወት ከታች ይጫኑ።",
    "🎱 ዕድልዎን በFrick Bingo ይሞክሩ! 🎱\n\nካርድ ይምረጡ፣ በጨዋታው ይሳተፉ እና ቢንጎ ይጥሩ!\n\n🎮 ለመጫወት ከታች ይጫኑ።"
];

function currentBroadcastSlot(intervalMs) {
    return String(Math.floor(Date.now() / intervalMs));
}

function wasBroadcastAttempted(audience, slotKey, recipientId) {
    return Boolean(db.prepare(`
        SELECT 1
        FROM telegram_broadcast_deliveries
        WHERE audience = ? AND slot_key = ? AND recipient_id = ?
    `).get(audience, slotKey, String(recipientId)));
}

function recordBroadcastAttempt(audience, slotKey, recipientId, delivered) {
    db.prepare(`
        INSERT OR IGNORE INTO telegram_broadcast_deliveries
            (audience, slot_key, recipient_id, delivered)
        VALUES (?, ?, ?, ?)
    `).run(audience, slotKey, String(recipientId), delivered ? 1 : 0);
}

async function getBotUsername() {
    if (!bot) return "";
    if (!cachedTelegramBotUsername) {
        const botInfo = await bot.getMe();
        cachedTelegramBotUsername = String(botInfo.username || "").replace(/^@/, "");
    }
    return cachedTelegramBotUsername;
}

function buildBroadcastMarkup(audience, botUsername) {
    if (audience === "players") {
        return {
            inline_keyboard: [[{
                text: "🎮 አሁን ይጫወቱ",
                web_app: { url: WEB_APP_URL }
            }]]
        };
    }

    return {
        inline_keyboard: [[{
            text: "🎮 ቢንጎ ይጫወቱ",
            url: `https://t.me/${botUsername}?start=play`
        }]]
    };
}

function getScheduledPosterFileId(settingKey) {
    const row = db.prepare("SELECT setting_value FROM bot_settings WHERE setting_key = ?").get(settingKey);
    return String(row?.setting_value || "").trim();
}

async function sendScheduledPhotoOrText(recipientId, text, markup, posterSettingKey) {
    const poster = posterSettingKey ? getScheduledPosterFileId(posterSettingKey) : "";
    if (poster) {
        try {
            await bot.sendPhoto(recipientId, poster, {
                caption: text, parse_mode: "HTML",
                ...(markup ? { reply_markup: markup } : {})
            });
            return true;
        } catch (photoError) {
            console.error("SCHEDULED PHOTO SEND FAILED; USING TEXT:", photoError.message);
        }
    }
    await bot.sendMessage(recipientId, text, {
        parse_mode: "HTML", ...(markup ? { reply_markup: markup } : {})
    });
    return true;
}

async function deliverScheduledBroadcast(audience, slotKey, recipientId, text, markup, posterSettingKey = null) {
    if (wasBroadcastAttempted(audience, slotKey, recipientId)) return;
    let delivered = false;
    try {
        await sendScheduledPhotoOrText(recipientId, text, markup, posterSettingKey);
        delivered = true;
    } catch (error) {
        console.error(`TELEGRAM ${audience.toUpperCase()} BROADCAST FAILED:`, {
            recipient: String(recipientId),
            message: error.message
        });
    } finally {
        recordBroadcastAttempt(audience, slotKey, recipientId, delivered);
    }
}

function getEightHourBonusAnnouncementText(stage, remainingHours = 0) {
    if (stage === "open") return "🎁 <b>የ8 ሰዓት ቦነስ አሁን ተከፍቷል!</b>\n\nየመጀመሪያዎቹ 10 ተጫዋቾች <b>10 ETB</b> አሁኑኑ መቀበል ይችላሉ። ከታች ያለውን ቁልፍ በ5 ደቂቃ ውስጥ ይጫኑ። ቀድመው የጠየቁ ያሸንፋሉ! 🏆";
    if (stage === "final5") return "⏰ <b>5 ደቂቃ ብቻ ቀርቷል!</b>\n\nየ10 ETB ቦነስ መቀበያ ቁልፍ በ5 ደቂቃ ውስጥ በFrick Bingo ቦት ላይ ይታያል። የመጀመሪያዎቹ 10 ተጫዋቾች ብቻ ይሸለማሉ። ይዘጋጁ! 🎁";
    return `🎁 <b>FRICK BINGO — ቦነስ</b>\n\nቀጣዩ 10 ብር ሽልማ ከ8 ሰአት በዃላ ይከፈታል። ፈጥነዉ የተጫኑ 10  ተጫዋቾች ብቻ ይሸለማሉ።እንዳይረሱ  ይዘጋጁ! 🏆\n                  FRICK BINGO ሁሌም ይለያል!!`;
}

async function announceEightHourBonusStage(round, stage, remainingHours = 0) {
    if (db.prepare("SELECT 1 FROM eight_hour_bonus_announcements WHERE round_key = ? AND stage = ?").get(round.round_key, stage)) return;
    const isOpen = stage === "open";
    const message = getEightHourBonusAnnouncementText(stage, remainingHours);
    const markup = isOpen ? { inline_keyboard: [[{
        text: "🎁 10 ETB ይቀበሉ — የመጀመሪያ 10",
        callback_data: `claim_8h_bonus:${round.round_key}`
    }]] } : undefined;
    let attempted = false;
    if (BINGO_CHANNEL_TARGET) {
        try {
            await sendScheduledPhotoOrText(BINGO_CHANNEL_TARGET, message, markup, "lucky_bonus_poster_file_id");
            attempted = true;
        } catch (error) { console.error("8-HOUR BONUS CHANNEL ANNOUNCEMENT ERROR:", error.message); }
    }
    const players = db.prepare("SELECT telegram_id FROM users WHERE telegram_id IS NOT NULL AND TRIM(telegram_id) != '' ORDER BY id ASC").all();
    for (const player of players) {
        try {
            await sendScheduledPhotoOrText(player.telegram_id, message, markup, "lucky_bonus_poster_file_id");
            attempted = true;
        } catch (error) {
            console.error("8-HOUR BONUS PLAYER ANNOUNCEMENT ERROR:", String(player.telegram_id), error.message);
        }
        await new Promise(resolve => setTimeout(resolve, 35));
    }
    if (attempted) db.prepare("INSERT OR IGNORE INTO eight_hour_bonus_announcements (round_key, stage) VALUES (?, ?)").run(round.round_key, stage);
}

async function processEightHourBonusAnnouncements(now = Date.now()) {
    const round = getEightHourBonusRound(now);
    if (now >= round.opens_at && now < round.expires_at) {
        db.prepare("UPDATE eight_hour_bonus_rounds SET status = 'OPEN' WHERE round_key = ?").run(round.round_key);
        await announceEightHourBonusStage(round, "open");
        return;
    }
    if (now >= round.expires_at) {
        db.prepare("UPDATE eight_hour_bonus_rounds SET status = 'EXPIRED' WHERE round_key = ?").run(round.round_key);
        return;
    }
    const remaining = round.opens_at - now;
    if (remaining <= 5 * 60 * 1000) {
        await announceEightHourBonusStage(round, "final5");
        return;
    }
    const hours = Math.ceil(remaining / (60 * 60 * 1000));
    const hourFloor = (hours - 1) * 60 * 60 * 1000;
    if (remaining <= hours * 60 * 60 * 1000 && remaining > hourFloor) {
        await announceEightHourBonusStage(round, `hour_${hours}`, hours);
    }
}

async function runScheduledTelegramBroadcasts() {
    if (!bot || !WEB_APP_URL || broadcastSchedulerRunning) return;
    broadcastSchedulerRunning = true;
    try {
        const now = Date.now();
        const channelSlot = currentBroadcastSlot(CHANNEL_BROADCAST_INTERVAL_MS);
        const playerSlot = currentBroadcastSlot(PLAYER_BROADCAST_INTERVAL_MS);
        const depositPromoSlot = currentBroadcastSlot(DEPOSIT_PROMO_BROADCAST_INTERVAL_MS);
        const depositPromoText = AMHARIC_DEPOSIT_PROMO_MESSAGES[Number(depositPromoSlot) % AMHARIC_DEPOSIT_PROMO_MESSAGES.length];
        const channelVariants = AMHARIC_CHANNEL_INVITATIONS;
        const playerVariants = AMHARIC_PLAYER_INVITATIONS;
        const channelText = channelVariants[Number(channelSlot) % channelVariants.length];
        const playerText = playerVariants[Number(playerSlot) % playerVariants.length];
        const username = await getBotUsername();

        await processEightHourBonusAnnouncements(now);

        if (!wasBroadcastAttempted("channel", channelSlot, BINGO_CHANNEL_TARGET)) {
            await deliverScheduledBroadcast(
                "channel",
                channelSlot,
                BINGO_CHANNEL_TARGET,
                channelText,
                buildBroadcastMarkup("channel", username)
            );
            console.log("📣 Channel bingo invitation scheduled", {
                channel: BINGO_CHANNEL_TARGET,
                slot: channelSlot,
                at: new Date(now).toISOString()
            });
        }

        const registeredPlayers = db.prepare(`
            SELECT u.telegram_id
            FROM users u
            WHERE u.telegram_id IS NOT NULL
              AND TRIM(u.telegram_id) != ''
              AND NOT EXISTS (
                  SELECT 1
                  FROM telegram_broadcast_deliveries d
                  WHERE d.audience = 'players'
                    AND d.slot_key = ?
                    AND d.recipient_id = u.telegram_id
              )
            ORDER BY u.id ASC
        `).all(playerSlot);

        // Deliver one complete text to the player audience, then wait 30–60 minutes
        // before another player-facing text is allowed to start.
        if (now >= getNextPlayerTextAt()) {
            for (const player of registeredPlayers) {
                await deliverScheduledBroadcast(
                    "players",
                    playerSlot,
                    player.telegram_id,
                    playerText,
                    buildBroadcastMarkup("players", username)
                );
                await new Promise(resolve => setTimeout(resolve, 45));
            }
            if (registeredPlayers.length) {
                scheduleNextPlayerTextGap();
                console.log("📨 Registered-player bingo invitations processed", {
                    count: registeredPlayers.length,
                    slot: playerSlot,
                    at: new Date(now).toISOString()
                });
            }
        }

        // Deposit-promo text is a separate player broadcast and must respect the same 30–60 minute gap.
        if (Date.now() >= getNextPlayerTextAt()) {
            const promoPlayers = db.prepare(`
                SELECT u.telegram_id
                FROM users u
                WHERE u.telegram_id IS NOT NULL
                  AND TRIM(u.telegram_id) != ''
                  AND NOT EXISTS (
                      SELECT 1 FROM telegram_broadcast_deliveries d
                      WHERE d.audience = 'deposit_promo'
                        AND d.slot_key = ?
                        AND d.recipient_id = u.telegram_id
                  )
                ORDER BY u.id ASC
            `).all(depositPromoSlot);
            for (const player of promoPlayers) {
                await deliverScheduledBroadcast(
                    "deposit_promo",
                    depositPromoSlot,
                    player.telegram_id,
                    depositPromoText,
                    buildBroadcastMarkup("players", username),
                    "deposit_promo_poster_file_id"
                );
                await new Promise(resolve => setTimeout(resolve, 45));
            }
            if (promoPlayers.length) {
                scheduleNextPlayerTextGap();
                console.log("🎁 Amharic deposit bonus reminders processed", {
                    count: promoPlayers.length,
                    slot: depositPromoSlot,
                    at: new Date(now).toISOString()
                });
            }
        }
    } catch (error) {
        console.error("TELEGRAM BROADCAST SCHEDULER ERROR:", error.message);
    } finally {
        broadcastSchedulerRunning = false;
    }
}

setInterval(runScheduledTelegramBroadcasts, BROADCAST_CHECK_INTERVAL_MS);

async function createReferralLink(telegramId) {
    if (!bot) return null;

    try {
        if (!cachedTelegramBotUsername) {
            const botInfo = await bot.getMe();
            cachedTelegramBotUsername = String(botInfo.username || "").replace(/^@/, "");
        }

        if (!cachedTelegramBotUsername) return null;

        return `https://t.me/${cachedTelegramBotUsername}?start=ref_${encodeURIComponent(String(telegramId))}`;
    } catch (error) {
        console.error("Could not create referral link:", error.message);
        return null;
    }
}

// ======================================================
function buildPlayerReplyKeyboard(telegramId = null) {
    const language = normalizeLanguage(
        telegramId ? getUserByTelegramId(telegramId)?.language : "en"
    );
    const labels = {
        en: {
            play: "🎮 Play", register: "📝 Register", balance: "💰 Balance",
            deposit: "➕ Deposit", withdraw: "💸 Withdraw", history: "📜 Game History",
            invite: "👥 Invite Friends", language: "🌍 Language",
            placeholder: "Choose an option to continue…"
        },
        am: {
            play: "🎮 ተጫወት", register: "📝 ተመዝገብ", balance: "💰 ቀሪ ሂሳብ",
            deposit: "➕ ገንዘብ አስገባ", withdraw: "💸 ገንዘብ አውጣ", history: "📜 የጨዋታ ታሪክ",
            invite: "👥 ጓደኞችን ጋብዝ", language: "🌍 ቋንቋ",
            placeholder: "ለመቀጠል አንዱን ይምረጡ…"
        },
        om: {
            play: "🎮 Taphadhu", register: "📝 Galmaa'i", balance: "💰 Baalansii",
            deposit: "➕ Maallaqa galchi", withdraw: "💸 Maallaqa baasi", history: "📜 Seenaa taphaa",
            invite: "👥 Hiriyoota affeeri", language: "🌍 Afaan",
            placeholder: "Itti fufuuf filannoo tokko filadhaa…"
        },
        ti: {
            play: "🎮 ተጻወት", register: "📝 ተመዝገብ", balance: "💰 ቀሪ ሕሳብ",
            deposit: "➕ ገንዘብ ኣእቱ", withdraw: "💸 ገንዘብ ኣውጽእ", history: "📜 ታሪኽ ጸወታ",
            invite: "👥 ኣዕሩኽ ዓድም", language: "🌍 ቋንቋ",
            placeholder: "ንምቕጻል ሓደ ምረጹ…"
        }
    }[language];
    const keyboard = [
        [
            { text: labels.play },
            { text: labels.register }
        ],
        [{ text: labels.balance }],
        [
            { text: labels.deposit },
            { text: labels.withdraw }
        ],
        [
            { text: labels.history },
            { text: labels.invite }
        ],
        [{ text: labels.language }]
    ];
    return {
        keyboard,
        resize_keyboard: true,
        is_persistent: true,
        one_time_keyboard: false,
        input_field_placeholder: labels.placeholder
    };
}

// USER TELEGRAM ID -> DATABASE USER
// ======================================================

function getUserByTelegramId(
telegramId
) {

return db.prepare(`  
    SELECT *  
    FROM users  
    WHERE telegram_id = ?  
`).get(  
    String(telegramId)  
);

}

// Keep referral attribution until a first-time player completes registration.
const pendingRegistrationReferrals = new Map();

// ======================================================
// /START
// ======================================================

if (bot) {

bot.onText(/^\/language(?:@\w+)?$|^🌍 Language$|^🌍 ቋንቋ$|^🌍 Afaan$|^🌍 ቋንቋ$/, async msg => {
    const user = getUserByTelegramId(msg.from.id);
    if (!user) {
        await sendBotMessage(msg.chat.id, "እባክዎ መጀመሪያ /start በመጫን ይመዝገቡ።");
        return;
    }
    const current = normalizeLanguage(user.language);
    await sendBotMessage(msg.chat.id, "🌍 ቋንቋ ይምረጡ፦", {
        reply_markup: { inline_keyboard: [
            [
                { text: "English" + (current === "en" ? " ✓" : ""), callback_data: "language:en" },
                { text: "አማርኛ" + (current === "am" ? " ✓" : ""), callback_data: "language:am" }
            ],
            [
                { text: "Afaan Oromoo" + (current === "om" ? " ✓" : ""), callback_data: "language:om" },
                { text: "ትግርኛ" + (current === "ti" ? " ✓" : ""), callback_data: "language:ti" }
            ]
        ] }
    });
});

bot.onText(  
    /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]+))?$|^⭐ Start$/,
    async (msg, match) => {  

        const chatId =  
            msg.chat.id;  

        const telegramUser =  
            msg.from;  

        try {  

            const startPayload = String(match?.[1] || "");
            const referralMatch = /^ref_(\d+)$/.exec(startPayload);
            if (referralMatch) {
                pendingRegistrationReferrals.set(
                    String(telegramUser.id),
                    referralMatch[1]
                );
            }
            const user = getUserByTelegramId(telegramUser.id);

            if (!user) {
                await sendBotMessage(
                    chatId,
                    `🎉 ወደ Frick Bingo እንኳን በደህና መጡ!

ሰላም ${telegramUser.first_name || "ተጫዋች"}!

ወደ ጨዋታው ከመግባትዎ በፊት እባክዎ የተጫዋች መረጃዎን ይመዝግቡ።

የTelegram መለያዎን ለመመዝገብ ከታች ያለውን 📝 ይመዝገቡ ይጫኑ።`,
                    {
                        reply_markup: {
                            keyboard: [[{ text: "📝 Register" }]],
                            resize_keyboard: true,
                            is_persistent: true,
                            one_time_keyboard: false
                        }
                    }
                );
                return;
            }

            await sendBotMessage(
                chatId,
                `🎉 ወደ Frick Bingo እንኳን በደህና ተመለሱ!

ተጫዋች፦ ${user.first_name || "ተጫዋች"}

💰 ዋና ዋሌት፦ ${num(user.balance)} ETB
🎮 የጨዋታ ዋሌት፦ ${num(user.play_balance)} ETB

መለያዎ ተመዝግቧል። ከታች ያለውን አማራጭ ይምረጡ።`,
                { reply_markup: buildPlayerReplyKeyboard(telegramUser.id) }
            );

            if (startPayload === "bonus") {
                const now = Date.now();
                const bonusRound = getEightHourBonusRound(now);
                const bonusCount = db.prepare("SELECT COUNT(*) AS total FROM eight_hour_bonus_claims WHERE round_key = ?")
                    .get(bonusRound.round_key).total;
                const alreadyClaimed = db.prepare("SELECT 1 FROM eight_hour_bonus_claims WHERE round_key = ? AND user_id = ?")
                    .get(bonusRound.round_key, user.id);
                if (alreadyClaimed) {
                    await sendBotMessage(chatId, "🍀 የዚህን ዙር የዕድል ቦነስ አስቀድመው ተቀብለዋል።");
                } else if (now >= bonusRound.opens_at && now < bonusRound.expires_at && bonusCount < EIGHT_HOUR_BONUS_MAX_WINNERS) {
                    await sendBotMessage(chatId,
                        "🎁 <b>የዕድለኛ ተጫዋች ቦነስ ተከፍቷል!</b>\n\nየመጀመሪያዎቹ 10 ተጫዋቾች <b>10 ETB</b>. አሁኑኑ ይቀበሉ። የ5 ደቂቃ ጊዜው ሲያበቃ ይህ ቁልፍ ይዘጋል።",
                        { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{
                            text: "🎁 10 ETB ይቀበሉ — የመጀመሪያ 10",
                            callback_data: `claim_8h_bonus:${bonusRound.round_key}`
                        }]] } }
                    );
                } else if (bonusCount >= EIGHT_HOUR_BONUS_MAX_WINNERS) {
                    await sendBotMessage(chatId, "🍀 ይቅርታ፣ የዚህ ዙር 10 የዕድል ሽልማቶች በሙሉ ተወስደዋል። እባክዎ ቀጣዩን የ8 ሰዓት ዙር ይጠብቁ።");
                } else {
                    await sendBotMessage(chatId, "⏳ የቦነስ መቀበያ ቁልፉ ገና አልተከፈተም ወይም የ5 ደቂቃ ጊዜው አልፏል። እባክዎ ቀጣዩን የ8 ሰዓት ዙር ይጠብቁ።");
                }
            }

            if (startPayload === "play" && WEB_APP_URL) {
                await sendBotMessage(
                    chatId,
                    "🎮 Frick Bingoን ለመክፈት ከታች ይጫኑ።",
                    {
                        reply_markup: {
                            inline_keyboard: [[{
                                text: "🎮 FRICK BINGO ይጫወቱ",
                                web_app: { url: WEB_APP_URL }
                            }]]
                        }
                    }
                );
            }

        } catch (error) {  

            console.error(  
                "/start ERROR:",  
                error  
            );  

            await sendBotMessage(  
                chatId,  
                "❌ ችግር ተፈጥሯል። እባክዎ እንደገና ይሞክሩ።"  
            );  
        }  

    }  
);

// ======================================================
// /REGISTER
// ======================================================

bot.onText(  
    /^(\/register|📝 Register|📝 ተመዝገብ|📝 Galmaa\x27i)$/,
    async msg => {  

        try {  

            const user =  

                getOrCreateUser(
                    msg.from,
                    pendingRegistrationReferrals.get(String(msg.from.id)) || null
                );

            pendingRegistrationReferrals.delete(String(msg.from.id));  

            await sendBotMessage(  

                msg.chat.id,  

                `✅ ምዝገባው ተሳክቷል!

Player:
${
user.first_name ||
"Player"
}

የTelegram መለያ፦
${user.telegram_id}

💰 ዋና ዋሌት፦
${num(user.balance)} ETB

🎮 የጨዋታ ዋሌት፦
${num(user.play_balance)} ETB`,
                { reply_markup: buildPlayerReplyKeyboard(msg.from.id) }
            );  

        } catch (error) {  

            console.error(  
                "/register ERROR:",  
                error  
            );  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ ምዝገባው አልተሳካም። እባክዎ እንደገና ይሞክሩ።"  
            );  
        }  

    }  
);

// ======================================================
// /BALANCE
// ======================================================

bot.onText(  
    /^(\/balance|💰 Balance|💰 ቀሪ ሂሳብ|💰 Baalansii|💰 ቀሪ ሕሳብ)$/,  
    async msg => {  

        try {  

            const user =  
                getUserByTelegramId(  
                    msg.from.id  
                );  

            if (!user) {  

                await sendBotMessage(  
                    msg.chat.id,  
                    "❌ እባክዎ መጀመሪያ /start ይጫኑ።"  
                );  

                return;  
            }  

            await sendBotMessage(  

                msg.chat.id,  

                `💰 ቀሪ ሂሳብዎ

ዋና ዋሌት፦
${num(user.balance)} ETB

የጨዋታ ዋሌት፦
${num(user.play_balance)} ETB

Total:
${num(
user.balance +
user.play_balance
)} ETB`

);  

        } catch (error) {  

            console.error(  
                "/balance ERROR:",  
                error  
            );  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ ቀሪ ሂሳብዎን ማሳየት አልተቻለም። እባክዎ ቆይተው ይሞክሩ።"  
            );  
        }  

    }  
);

// ======================================================
// /PLAY
// ======================================================

bot.onText(  
    /^(\/play|🎮 Play|🎮 ተጫወት|🎮 Taphadhu|🎮 ተጻወት)$/,  
    async msg => {  

        if (!getUserByTelegramId(msg.from.id)) {
            await sendBotMessage(
                msg.chat.id,
                "📝 ወደ ጨዋታው ከመግባትዎ በፊት እባክዎ መጀመሪያ ይመዝገቡ።",
                {
                    reply_markup: {
                        keyboard: [[{ text: "📝 Register" }]],
                        resize_keyboard: true,
                        is_persistent: true
                    }
                }
            );
            return;
        }

        if (!WEB_APP_URL) {
            await sendBotMessage(
                msg.chat.id,
                "❌ የጨዋታው አድራሻ አልተዘጋጀም። እባክዎ ድጋፍን ያነጋግሩ።"
            );
            return;
        }  

        await sendBotMessage(  

            msg.chat.id,  

            "🎮 Frick Bingoን ለመክፈት ከታች ይጫኑ።",  

            {  
                reply_markup: {  
                    inline_keyboard: [  
                        [  
                            {  
                                text:  
                                    "🎮 FRICK BINGO ይጫወቱ",  
                                web_app: {  
                                    url: WEB_APP_URL  
                                }  
                            }  
                        ]  
                    ]  
                }  
            }  

        );  

    }  
);

// ======================================================
// /GAMES
// ======================================================

bot.onText(  
    /^(?:\/games|\/history|📜 Game History|📜 የጨዋታ ታሪክ|📜 Seenaa taphaa|📜 ታሪኽ ጸወታ)$/,  
    async msg => {  

        try {  

            const user =  
                getUserByTelegramId(  
                    msg.from.id  
                );  

            if (!user) {  

                await sendBotMessage(  
                    msg.chat.id,  
                    "❌ እባክዎ መጀመሪያ /start ይጫኑ።"  
                );  

                return;  
            }  

            const games =  
                db.prepare(`  
                    SELECT  
                        id,  
                        match_id,  
                        stake,  
                        cards,  
                        result,  
                        prize,  
                        status,  
                        created_at  
                    FROM games  

                    WHERE user_id = ?  

                    ORDER BY id DESC  

                    LIMIT 10  
                `).all(  
                    user.id  
                );  

            if (  
                games.length === 0  
            ) {  

                await sendBotMessage(  
                    msg.chat.id,  
                    "📋 እስካሁን ምንም ጨዋታ አልተጫወቱም።"  
                );  

                return;  
            }  

            let text =  
                "🎮 የቅርብ ጊዜ ጨዋታዎችዎ\n\n";  

            games.forEach(  
                (game, index) => {  

                    text +=  
                        `${index + 1}. ` +  
                        `Game #${game.match_id || game.id}\n`;  

                    text +=  
                        `Stake: ${num(game.stake)} ETB\n`;  

                    text +=  
                        `Cards: ${game.cards}\n`;  

                    text +=  
                        `Result: ${game.result}\n`;  

                    text +=  
                        `ሽልማት፦ ${num(game.prize)} ETB\n`;  

                    text +=  
                        `Status: ${game.status}\n\n`;  
                }  
            );  

            await sendBotMessage(  
                msg.chat.id,  
                text  
            );  

        } catch (error) {  

            console.error(  
                "/games ERROR:",  
                error  
            );  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ የጨዋታ ታሪክዎን ማሳየት አልተቻለም።"  
            );  
        }  

    }  
);

// ======================================================
// ======================================================
// /SPIN — LUCKY SPIN STATUS AND MINI APP SHORTCUT
// ======================================================
bot.onText(/^\/spin(?:@\w+)?$/, async msg => {
    try {
        const user = getUserByTelegramId(msg.from.id);
        if (!user) {
            await sendBotMessage(msg.chat.id, "📝 የዕድል ጎማውን ለመጠቀም እባክዎ መጀመሪያ /start በመጫን ይመዝገቡ።");
            return;
        }
        const event = getOpenLuckySpin();
        const entries = db.prepare("SELECT COUNT(*) AS count FROM lucky_spin_entries WHERE event_id = ?").get(event.id).count;
        const joined = !!db.prepare("SELECT 1 FROM lucky_spin_entries WHERE event_id = ? AND user_id = ?").get(event.id, user.id);
        const mySpin = db.prepare("SELECT result, reward FROM lucky_spin_spins WHERE event_id = ? AND user_id = ?").get(event.id, user.id);
        const remaining = Math.max(0, event.ends_at - Date.now());
        const hours = Math.floor(remaining / 3600000);
        const minutes = Math.floor((remaining % 3600000) / 60000);
        const seconds = Math.floor((remaining % 60000) / 1000);
        const state = mySpin
            ? (mySpin.result === "WIN" ? `🎉 በዚህ ዙር ${num(mySpin.reward)} ETB አሸንፈዋል!` : "🙂 በዚህ ዙር የዕድል ጎማውን አስቀድመው አዙረዋል። በሚቀጥለው ዙር መልካም ዕድል!")
            : joined
                ? (remaining > 0 ? "✅ ተቀላቅለዋል። ቆጠራው ሲያበቃ የዕድል ጎማውን ማዞር ይችላሉ።" : "🎡 ዙሩ ተዘጋጅቷል። አሁኑኑ ለማዞር ጨዋታውን ይክፈቱ።")
                : (remaining > 0 ? "ቆጠራው ከማለቁ በፊት በMini App ውስጥ ዙሩን ይቀላቀሉ።" : "ይህ ዙር ለመቀላቀል ተዘግቷል። ለቀጣዩ ዙር Mini Appን ይመልከቱ።");
        await sendBotMessage(msg.chat.id,
            `🍀 FRICK BINGO — የዕድል ጎማ

⏳ ${remaining > 0 ? `${hours} ሰዓት ${minutes} ደቂቃ ${seconds} ሰከንድ ቀርቷል` : "ዙሩ ለማዞር ተዘጋጅቷል"}
👥 የተቀላቀሉ ተጫዋቾች፦ ${entries}
🎁 ሽልማት፦ 5–20 ETB
🏆 ከፍተኛ የአሸናፊዎች ብዛት፦ 10

${state}

በየ8 ሰዓቱ አንድ ነፃ የዕድል ጎማ ማዞር ይችላሉ። ሽልማቶች ወደ የጨዋታ ዋሌትዎ ይገባሉ።`,
            WEB_APP_URL ? { reply_markup: { inline_keyboard: [[{ text: "🍀 የዕድል ጎማውን ክፈት", web_app: { url: WEB_APP_URL } }]] } } : {}
        );
    } catch (error) {
        console.error("/spin ERROR:", error);
        await sendBotMessage(msg.chat.id, "❌ የዕድል ጎማውን አሁን ማሳየት አልተቻለም። እባክዎ እንደገና ይሞክሩ።");
    }
});

// ======================================================
// /TOP — ALL-TIME LEADERBOARD
// ======================================================
bot.onText(/^\/top(?:@\w+)?$/, async msg => {
    try {
        const leaders = db.prepare(`
            SELECT
                COALESCE(NULLIF(TRIM(u.first_name), ''), NULLIF(TRIM(u.username), ''), 'Player ' || u.id) AS player_name,
                COUNT(DISTINCT g.match_id) AS games_played,
                COALESCE(SUM(CASE WHEN g.result = 'WIN' THEN g.prize ELSE 0 END), 0) AS prizes
            FROM games g
            JOIN matches m ON m.id = g.match_id
            JOIN users u ON u.id = g.user_id
            WHERE m.status = 'FINISHED'
              AND m.paid = 1
              AND g.cards > 0
            GROUP BY u.id
            HAVING COUNT(DISTINCT g.match_id) > 0
            ORDER BY games_played DESC, prizes DESC, player_name ASC
            LIMIT 10
        `).all();

        if (!leaders.length) {
            await sendBotMessage(msg.chat.id, "🏆 የደረጃ ሰንጠረዡ የመጀመሪያ ጨዋታዎችን ይጠብቃል። የመጀመሪያው አሸናፊ ይሁኑ!");
            return;
        }
        const lines = leaders.map((p, i) =>
            `${["🥇", "🥈", "🥉"][i] || `${i + 1}.`} ${p.player_name}\n   🎮 ${p.games_played} የተጠናቀቁ ጨዋታዎች  •  💰 ${num(p.prizes)} ETB ሽልማቶች`
        ).join("\n\n");
        await sendBotMessage(msg.chat.id, `🏆 FRICK BINGO — 10 ምርጥ ተጫዋቾች\n\n${lines}\n\nመጫወትዎን ይቀጥሉና በደረጃ ሰንጠረዡ ላይ ከፍ ይበሉ! 🚀`);
    } catch (error) {
        console.error("/top ERROR:", error);
        await sendBotMessage(msg.chat.id, "❌ የደረጃ ሰንጠረዡን ማሳየት አልተቻለም። እባክዎ እንደገና ይሞክሩ።");
    }
});

bot.onText(
    /^(?:\/invite|👥 Invite Friends|👥 ጓደኞችን ጋብዝ|👥 Hiriyoota affeeri|👥 ኣዕሩኽ ዓድም)$/,
    async msg => {
        const referralLink = await createReferralLink(msg.from.id);
        if (!referralLink) {
            await sendBotMessage(msg.chat.id, "❌ የግብዣ ሊንክዎን አሁን መፍጠር አልተቻለም።");
            return;
        }

        const shareUrl =
            "https://t.me/share/url?url=" +
            encodeURIComponent(referralLink) +
            "&text=" +
            encodeURIComponent("ከእኔ ጋር Frick Bingoን ይቀላቀሉ!");

        const inviteCaption =
            `🎁 ጓደኞችዎን Frick Bingo ላይ ይጋብዙ!\n\n` +
            `👥 በእርስዎ ሊንክ የተመዘገበ እያንዳንዱ ጓደኛ 5 ETB የPlay Wallet ቦነስ ያስገኝልዎታል።\n\n` +
            `💰 በየቀኑ 10 ETB ቦነስ ይጠይቁ።\n` +
            `🏆 በሳምንታዊ Top 5 ውድድር 200፣ 150፣ 100፣ 50 ወይም 30 ETB ያሸንፉ!\n\n` +
            `🎮 አሁኑኑ ይቀላቀሉ እና ከጓደኞችዎ ጋር ይጫወቱ!\n\n` +
            `🔗 የእርስዎ የግብዣ ሊንክ:\n${referralLink}`;

        const inviteMarkup = {
            reply_markup: {
                inline_keyboard: [[{ text: "📤 Share invite", url: shareUrl }]]
            }
        };
        const poster = db.prepare("SELECT setting_value FROM bot_settings WHERE setting_key = ?").get("invite_poster_file_id");
        if (poster?.setting_value) {
            try {
                await bot.sendPhoto(msg.chat.id, poster.setting_value, {
                    caption: inviteCaption,
                    ...inviteMarkup
                });
            } catch (photoError) {
                console.error("INVITE POSTER SEND ERROR:", photoError.message);
                await sendBotMessage(msg.chat.id, inviteCaption, inviteMarkup);
            }
        } else {
            await sendBotMessage(msg.chat.id, inviteCaption + "\n\nℹ️ የማስታወቂያ ምስሉ ገና አልተጫነም።", inviteMarkup);
        }
    }
);

// /HELP
// ======================================================

// Admin uploads notification posters by sending a photo with its command as caption.
bot.on("photo", async msg => {
    const chatId = msg.chat.id;
    const state = userState[chatId];
    // Player deposit screenshots are accepted only while the bot is waiting
    // for Telebirr proof. Admin poster commands below remain unchanged.
    if (state?.step === "deposit_sms" && !String(msg.caption || "").trim().startsWith("/set")) {
        try {
            const photos = Array.isArray(msg.photo) ? msg.photo : [];
            const bestPhoto = photos[photos.length - 1];
            if (!bestPhoto?.file_id) {
                await sendBotMessage(chatId, playerText(chatId, "depositSmsInvalid"));
                return;
            }
            await sendBotMessage(chatId, "📷 የTelebirr ስክሪንሾትዎን እያነበብኩ ነው። እባክዎ ይጠብቁ...");
            const fileUrl = await bot.getFileLink(bestPhoto.file_id);
            const ocr = await Tesseract.recognize(fileUrl, "eng+amh");
            const extracted = String(ocr?.data?.text || "").trim();
            if (extracted.length < 5) {
                await sendBotMessage(chatId, playerText(chatId, "depositSmsInvalid"));
                return;
            }
            const parsed = parseTelebirrTransaction(extracted);
            const amountMatches = Number.isFinite(parsed.amount) &&
                Math.abs(parsed.amount - Number(state.amount)) < 0.005;
            const acceptedDirection = parsed.direction === "outgoing" || parsed.direction === "incoming";
            if (!parsed.valid || !parsed.reference || !amountMatches || !acceptedDirection) {
                await sendBotMessage(chatId,
                    playerText(chatId, "depositMismatch") +
                    "\n\nOCR: " + extracted.slice(0, 1200) +
                    "\n\nእባክዎ የተነበበውን መረጃ ያረጋግጡ፤ ካልተሟላ ሙሉ SMS በጽሑፍ ይላኩ።");
                return;
            }
            const existing = findExistingDepositByTelebirrReference(parsed.reference);
            if (existing) {
                delete userState[chatId];
                await sendBotMessage(chatId, playerText(chatId, "depositDuplicate", { requestId: existing.id }));
                return;
            }
            const user = getUserByTelegramId(chatId);
            if (!user) {
                delete userState[chatId];
                await sendBotMessage(chatId, playerText(chatId, "depositMissingUser"));
                return;
            }
            const result = db.prepare(`
                INSERT INTO deposits (
                    user_id, amount, reference, status,
                    extracted_date, extracted_time, extracted_amount,
                    extracted_reference, extracted_status, extracted_from, extracted_to
                ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
            `).run(
                user.id, state.amount, `[${state.paymentMethod || "Telebirr"}] [Screenshot OCR] ${extracted}`,
                parsed.date || null, parsed.time || null, parsed.amount,
                parsed.reference, parsed.status || null, parsed.from || null, parsed.to || null
            );
            const depositId = Number(result.lastInsertRowid);
            delete userState[chatId];
            await sendBotMessage(chatId, playerText(chatId, "depositReceived", { amount: state.amount }));
            await notifyAdminsWithTelebirrLogo(`🟢 NEW FRICK BINGO DEPOSIT
━━━━━━━━━━━━━━━━━━━━
🆔 Request: ${depositId}
👤 Player: ${user.first_name || "Unknown"}
📛 Username: ${user.username ? "@" + user.username : "No username"}
🆔 Telegram ID: ${user.telegram_id}

📊 TELEBIRR SCREENSHOT OCR
━━━━━━━━━━━━━━━━━━━━
Date: ${parsed.date || "NOT FOUND"}
Time: ${parsed.time || "NOT FOUND"}
Player amount: ${Number(state.amount).toFixed(2)} ETB
Screenshot amount: ${parsed.amount.toFixed(2)} ETB
Reference: ${parsed.reference}
From: ${parsed.from || "NOT FOUND"}
To: ${parsed.to || "NOT FOUND"}
Type: ${parsed.transactionType || "NOT FOUND"}
Status: ${parsed.status || "NOT FOUND"}

📌 Request status: PENDING
⚠️ Verify against the official receiving Telebirr SMS before approving.`, {
                reply_markup: { inline_keyboard: [[
                    { text: "✅ Approve", callback_data: `approve_deposit:${depositId}` },
                    { text: "❌ Reject", callback_data: `reject_deposit:${depositId}` }
                ]] }
            });
        } catch (error) {
            console.error("Player Telebirr screenshot OCR error:", error);
            await sendBotMessage(chatId, "❌ ምስሉን ማንበብ አልተቻለም። ግልጽ ስክሪንሾት ይላኩ ወይም SMS በጽሑፍ ይላኩ።");
        }
        return;
    }

    const caption = String(msg.caption || "").trim().split(/\s+/)[0];
    const posterCommands = {
        "/setinviteposter": ["invite_poster_file_id", "✅ የግብዣ ምስሉ ተቀምጧል!"],
        "/setdepositpromoposter": ["deposit_promo_poster_file_id", "✅ የ20% ተቀማጭ ቦነስ ምስል ተቀምጧል!"],
        "/setluckybonusposter": ["lucky_bonus_poster_file_id", "✅ የLucky Bonus ምስል ተቀምጧል!"],
        "/setweeklytop5poster": ["weekly_top5_poster_file_id", "✅ የWeekly Top 5 ምስል ተቀምጧል!"]
    };
    const config = posterCommands[caption];
    if (!config) return;
    if (!isAdmin(msg.from?.id)) {
        await sendBotMessage(msg.chat.id, "❌ ይህን ምስል ማስቀመጥ የሚችለው የቦቱ አስተዳዳሪ ብቻ ነው።");
        return;
    }
    const photos = Array.isArray(msg.photo) ? msg.photo : [];
    const bestPhoto = photos[photos.length - 1];
    if (!bestPhoto?.file_id) {
        await sendBotMessage(msg.chat.id, "❌ እባክዎ ፎቶውን ከትክክለኛው ትእዛዝ ጋር ይላኩ።");
        return;
    }
    db.prepare(`
        INSERT INTO bot_settings (setting_key, setting_value, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(setting_key) DO UPDATE SET
            setting_value = excluded.setting_value,
            updated_at = CURRENT_TIMESTAMP
    `).run(config[0], bestPhoto.file_id);
    await sendBotMessage(msg.chat.id, config[1] + "\n\nምስሉ በቀጣይ ተዛማጅ ማስታወቂያ ላይ ከጽሑፉ በላይ ይታያል።");
});

bot.onText(/^\/help(?:@\w+)?$/, async msg => {
    const language = "am";
    const help = {
        en: `❓ FRICK BINGO — HELP & SUPPORT

🚀 /start — Start or open your player account.
🎮 /play — Open the Bingo game.
💰 /balance — Check Main and Play Wallet.
📥 /deposit — Deposit using Telebirr.
📤 /withdraw — Request a withdrawal.
🍀 /spin — Check the Lucky Spin round.
📜 /history — View your previous games.
🏆 /top — View the top players.
🌍 /language — Change your language.
❓ /help — Show this help guide.

🎮 HOW TO PLAY
1. Press /play to enter the game.
2. Choose your stake and Bingo card(s).
3. Join the game and follow the called numbers.
4. When your card completes a winning pattern, press BINGO.

💰 WALLET RULES
• Approved deposits are credited to Play Wallet.
• Game winnings and prizes are credited to Main Wallet.
• Minimum withdrawal is 50 ETB.
• You must have at least 50 ETB in approved deposit history to withdraw.
• Withdrawals are paid from Main Wallet only.

🍀 LUCKY SPIN
• One free spin every 8 hours.
• Possible rewards: 5–20 ETB.
• Up to 10 winners in each round.

🤝 For support, contact the Frick Bingo support team.`,
        am: `❓ FRICK BINGO — እገዛ እና ድጋፍ

🚀 /start — የተጫዋች አካውንትዎን ይጀምሩ ወይም ይክፈቱ።
🎮 /play — የቢንጎ ጨዋታን ይክፈቱ።
💰 /balance — የMain እና Play Wallet ቀሪ ሂሳብ ይመልከቱ።
📥 /deposit — በTelebirr ገንዘብ ያስገቡ።
📤 /withdraw — የገንዘብ ማውጣት ጥያቄ ያቅርቡ።
🍀 /spin — የዕድል ጎማውን ይመልከቱ።
📜 /history — ያለፉትን ጨዋታዎች ይመልከቱ።
🏆 /top — ከፍተኛ ተጫዋቾችን ይመልከቱ።
🌍 /language — ቋንቋ ይቀይሩ።
❓ /help — ይህንን የእገዛ መመሪያ ያሳያል።

🎮 እንዴት መጫወት ይቻላል?
1. /play በመጫን ወደ ጨዋታው ይግቡ።
2. የውርርድ መጠን እና የቢንጎ ካርድ(ዶች) ይምረጡ።
3. ጨዋታውን ተቀላቅለው የሚጠሩትን ቁጥሮች ይከታተሉ።
4. ካርድዎ የማሸነፊያ ቅርጽ ሲያሟላ BINGO ይጫኑ።

💰 የዋሌት ህጎች
• የተፈቀዱ ተቀማጮች ወደ Play Wallet ይገባሉ።
• የጨዋታ አሸናፊነት እና ሽልማቶች ወደ Main Wallet ይገባሉ።
• አነስተኛው የማውጣት መጠን 50 ETB ነው።
• ለማውጣት ቢያንስ 50 ETB የተፈቀደ የተቀማጭ ታሪክ ሊኖርዎት ይገባል።
• ማውጣት የሚቻለው ከMain Wallet ብቻ ነው።

🍀 የዕድል ጎማ
• በየ8 ሰዓቱ አንድ ነፃ ዙር።
• የሚያሸንፉት ሽልማት ከ5 እስከ 20 ETB ነው።
• በእያንዳንዱ ዙር እስከ10 አሸናፊዎች ይኖራሉ።

🤝 እገዛ ካስፈለገዎት የFrick Bingo ድጋፍ ቡድንን ያነጋግሩ፣`,
        om: `❓ FRICK BINGO — GARGAARSA FI DEEGGARSA

🚀 /start — Herrega taphataa keessanii jalqabaa ykn banuu.
🎮 /play — Tapha Bingo banuu.
💰 /balance — Baalansii Main fi Play Wallet ilaalaa.
📥 /deposit — Telebirr fayyadamuun maallaqa galchaa.
📤 /withdraw — Maallaqa baasuuf gaaffii dhiyeessaa.
🍀 /spin — Marsaa Lucky Spin ilaalaa.
📜 /history — Taphoota darban ilaalaa.
🏆 /top — Taphattoota sadarkaa olaanaa ilaalaa.
🌍 /language — Afaan jijjiiraa.
❓ /help — Qajeelfama gargaarsaa kana agarsiisa.

🎮 AKKAMITTI TAPHA?
1. Tapha seenuuf /play tuqaa.
2. Gatii taphaa fi kaardii Bingo filadhaa.
3. Tapha keessa seenuun lakkoofsota waamaman hordofaa.
4. Kaardiin keessan mallattoo injifannoo guutee yoo xumure BINGO tuqaa.

💰 SEEROTA WALLETTII
• Maallaqni galchitan erga mirkanaa’ee booda Play Wallet keessa seena.
• Badhaasni taphaa Main Wallet keessa seena.
• Maallaqa baasuuf xiqqaan 50 ETB dha.
• Maallaqa baasuuf seenaa kuusaa mirkanaa’e yoo xiqqaate 50 ETB qabaachuu qabdu.
• Maallaqni kan baafamu Main Wallet qofa irraa.

🍀 LUCKY SPIN
• Sa’aatii 8 keessatti yeroo tokko bilisaan taphachuu dandeessu.
• Badhaasni 5 hanga 20 ETB dha.
• Marsaa tokko keessatti injifattoonni hanga 10 ta’u.

🤝 Gargaarsaaf garee deeggarsa Frick Bingo qunnamaa.`,
        ti: `❓ FRICK BINGO — ሓገዝን ደገፍን

🚀 /start — ኣካውንት ተጻዋታይኩም ጀምሩ ወይ ክፈቱ።
🎮 /play — ጸወታ ቢንጎ ክፈቱ።
💰 /balance — ቀሪ ሕሳብ Main ከምኡውን Play Wallet ርአዩ።
📥 /deposit — ብTelebirr ገንዘብ ኣእትዉ።
📤 /withdraw — ገንዘብ ንምውጻእ ሕቶ ኣቕርቡ።
🍀 /spin — ዙር Lucky Spin ርአዩ።
📜 /history — ዝሓለፉ ጸወታታት ርአዩ።
🏆 /top — ቀዳሞት ተጻወትቲ ርአዩ።
🌍 /language — ቋንቋ ቀይሩ።
❓ /help — እዚ መምርሒ ሓገዝ የርኢ።

🎮 ብኸመይ ይጻወቱ?
1. ናብ ጸወታ ንምእታው /play ጠውቑ።
2. መጠን ውርርድን ካርድ(ታት) ቢንጎን ምረጹ።
3. ኣብ ጸወታ ተጸንቢርኩም ዝጽውዑ ቁጽርታት ተኸታተሉ።
4. ካርድኹም ዝስዕር ቅርጺ ምስ መልአ BINGO ጠውቑ።

💰 ሕግታት ዋሌት
• ዝተፈቕዱ ተቐማጦ ናብ Play Wallet ይኣትዉ።
• ካብ ጸወታ ዝርከቡ ሽልማታት ናብ Main Wallet ይኣትዉ።
• ዝተሓተ መጠን ምውጻእ 50 ETB እዩ።
• ንምውጻእ ብውሑዱ 50 ETB ዝተፈቕደ ታሪኽ ተቐማጢ ክህልወኩም ኣለዎ።
• ገንዘብ ካብ Main Wallet ጥራይ ይወጽእ።

🍀 LUCKY SPIN
• ኣብ ነፍሲ ወከፍ 8 ሰዓት ሓደ ናጻ ዙር።
• ካብ 5 ክሳብ 20 ETB ክትዕወቱ ትኽእሉ።
• ኣብ ሓደ ዙር ክሳብ 10 ኣሸነፍቲ ይህልዉ።

🤝 ንሓገዝ ንጉጅለ ደገፍ Frick Bingo ተወከሱ።`
    };
    await sendBotMessage(msg.chat.id, help[language]);
});

// ======================================================
// DEPOSIT
// ======================================================

bot.onText(
    /^(\/deposit|➕ Deposit|➕ ገንዘብ አስገባ|➕ Maallaqa galchi|➕ ገንዘብ ኣእቱ)$/,
    async msg => {

        const chatId = msg.chat.id;

        userState[chatId] = { step: "deposit_method" };
        await sendBotMessage(chatId, playerText(msg.from.id, "depositChoose"), {
            reply_markup: { inline_keyboard: [[
                { text: "Telebirr", callback_data: "deposit_method:telebirr" }
            ]] }
        });
    }
);

// ======================================================
// DEPOSIT MESSAGE HANDLER
// ======================================================

bot.on(
    "message",
    async msg => {

        if (!msg.text) return;

        const chatId = msg.chat.id;
        const text = msg.text.trim();

        if (text.startsWith("/")) return;

        const state = userState[chatId];

        if (!state) return;
       
        // ==================================================
        // WITHDRAWAL STEP 1 — TELEBIRR PHONE NUMBER
        // ==================================================

        if (state.step === "withdraw_phone") {
            const phone = text.replace(/[\s-]/g, "");

            if (!/^(09|07)\d{8}$|^\+251[97]\d{8}$/.test(phone)) {
                await sendBotMessage(
                    chatId,
                    `❌ እባክዎ ትክክለኛ የ${state.paymentMethod || "Telebirr"} ስልክ ቁጥር ያስገቡ።`
                );
                return;
            }

            userState[chatId] = {
                step: "withdraw_amount",
                phone: phone,
                paymentMethod: state.paymentMethod || "Telebirr"
            };

            await sendBotMessage(
                chatId,
                `እባኮ ማውጣት የሚፈልጉትን መጠን ያስገቡ።

💰 ትንሹ ${MIN_WITHDRAW} ብር (ETB)`
            );
            return;
        }

        // ==================================================
        // WITHDRAWAL STEP 2 — AMOUNT, DEDUCT AND SAVE
        // ==================================================

        if (state.step === "withdraw_amount") {
            const amount = Number(text.replace(/,/g, ""));

            if (
                !Number.isFinite(amount) ||
                amount < MIN_WITHDRAW ||
                Math.round(amount * 100) !== amount * 100
            ) {
                await sendBotMessage(
                    chatId,
                    `❌ እባክዎ ${MIN_WITHDRAW} ብር ወይም ከዚያ በላይ ያስገቡ።`
                );
                return;
            }

            const user = getUserByTelegramId(chatId);

            if (!user) {
                delete userState[chatId];

                await sendBotMessage(
                    chatId,
                    "❌ መለያዎ አልተገኘም። እባክዎ /start ይጫኑ።"
                );
                return;
            }

            const approvedDepositTotal = getApprovedDepositTotal(user.id);
            if (approvedDepositTotal < MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL) {
                const remaining = num(MIN_APPROVED_DEPOSITS_FOR_WITHDRAWAL - approvedDepositTotal);
                await sendBotMessage(
                    chatId,
                    `❌ ማውጣት ለመቻል ቢያንስ 50 ETB የተፈቀደ የተቀማጭ ታሪክ ሊኖርዎት ይገባል።

የተፈቀደ ተቀማጭ ገንዘብ፦ ${approvedDepositTotal} ETB
ተጨማሪ የሚያስፈልገው፦ ${remaining} ETB

Pending ወይም rejected deposits አይቆጠሩም።`
                );
                delete userState[chatId];
                return;
            }

            try {
                // Deduct balance and create request atomically.
                const createWithdrawal = db.transaction(() => {
                    const currentUser = db.prepare(`
                        SELECT id, balance
                        FROM users
                        WHERE id = ?
                    `).get(user.id);

                    if (!currentUser) {
                        throw new Error("USER_NOT_FOUND");
                    }

                    if (Number(currentUser.balance) < amount) {
                        throw new Error("INSUFFICIENT_BALANCE");
                    }

                    const debit = db.prepare(`
                        UPDATE users
                        SET balance = ROUND(balance - ?, 2)
                        WHERE id = ? AND balance >= ?
                    `).run(amount, user.id, amount);

                    if (debit.changes !== 1) {
                        throw new Error("INSUFFICIENT_BALANCE");
                    }

                    const result = db.prepare(`
                        INSERT INTO withdrawals (
                            user_id,
                            amount,
                            account_details,
                            status
                        )
                        VALUES (?, ?, ?, 'pending')
                    `).run(user.id, amount, `${state.paymentMethod || "Telebirr"} | ${state.phone}`);

                    return Number(result.lastInsertRowid);
                });

                const withdrawalId = createWithdrawal();

                // Prevent the same conversation being submitted twice.
                delete userState[chatId];

                await sendBotMessage(
                    chatId,
                    `✅ የማውጣት ጥያቄዎ ተቀብሏል።

💵 መጠን: ${amount.toFixed(2)} ETB

⏳ እባኮ ከ1-5 ደቂቃ ይጠብቁ።`
                );

                const username = msg.from.username
                    ? `@${msg.from.username}`
                    : "No username";

                await notifyAdmins(`🔴🟥━━━━━━━━━━━━━━━━━━
❤️ NEW WITHDRAWAL REQUEST
🔴 WITHDRAWAL • BOT
━━━━━━━━━━━━━━━━━━

🆔 Request ID: ${withdrawalId}
👤 Name: ${user.first_name || msg.from.first_name || ""}
📛 Username: ${username}
🆔 የTelegram መለያ፦ ${user.telegram_id}

🏦 Payment method: ${state.paymentMethod || "Telebirr"}
📱 Account: ${state.phone}
💵 መጠን፦ ${amount.toFixed(2)} ETB
📌 Status: PENDING

⚠️ Amount already deducted from Main Wallet.`,
                    {
                        reply_markup: {
                            inline_keyboard: [[
                                {
                                    text: "✅ Approve",
                                    callback_data:
                                        `approve_withdrawal:${withdrawalId}`
                                },
                                {
                                    text: "❌ Reject",
                                    callback_data:
                                        `reject_withdrawal:${withdrawalId}`
                                }
                            ]]
                        }
                    }
                );

            } catch (error) {
                console.error("Withdrawal submission error:", error);

                if (error.message === "INSUFFICIENT_BALANCE") {
                    delete userState[chatId];

                    await sendBotMessage(
                        chatId,
                        "❌ በMain Wallet ውስጥ በቂ ቀሪ ሂሳብ የለዎትም።"
                    );
                    return;
                }

                await sendBotMessage(
                    chatId,
                    "❌ ጥያቄዎን ማስኬድ አልተቻለም። እባክዎ አስተዳዳሪውን ያነጋግሩ።"
                );
            }

            return;
        }


        // ==================================================
        // STEP 2 — AMOUNT
        // ==================================================

        if (state.step === "deposit_amount") {

            const amount = Number(
                text.replace(/,/g, "")
            );

            if (
                !Number.isFinite(amount) ||
                amount < MIN_DEPOSIT || amount > MAX_DEPOSIT
            ) {

                await sendBotMessage(
                    chatId,
                    playerText(msg.from.id, "depositAmountInvalid", { min: MIN_DEPOSIT })
                );

                return;
            }

            userState[chatId] = {
                step: "deposit_sms",
                amount: amount,
                paymentMethod: state.paymentMethod || "Telebirr"
            };

            await sendBotMessage(
                chatId,
                playerText(msg.from.id, "depositSmsPrompt", { method: state.paymentMethod || "Telebirr" })
            );

            return;
        }


        // ==================================================
        // STEP 3 — TELEBIRR SMS
        // ==================================================

        if (state.step === "deposit_sms") {

            const sms = text;

            if (sms.length < 5) {

                await sendBotMessage(
                    chatId,
                    playerText(msg.from.id, "depositSmsInvalid")
                );

                return;
            }

            const user =
                getUserByTelegramId(chatId);

            if (!user) {

                await sendBotMessage(
                    chatId,
                    playerText(msg.from.id, "depositMissingUser")
                );

                delete userState[chatId];

                return;
            }


            // Parse the submitted Telebirr SMS once and store structured fields.
            // Keep the original SMS privately in the deposit record for audit/debugging;
            // it is never included in the admin notification.
            const parsedSms = parseTelebirrTransaction(sms);

            // Reject invalid, outgoing, or amount-mismatched SMS before creating a
            // deposit record or sending any notification to administrators.
            const smsAmountMatches = Number.isFinite(parsedSms.amount) &&
                Math.abs(parsedSms.amount - Number(state.amount)) < 0.005;
            const smsHasPaymentDirection = parsedSms.direction === "incoming" || parsedSms.direction === "outgoing";
            if (!parsedSms.valid || !parsedSms.reference || !smsAmountMatches || !smsHasPaymentDirection) {
                await sendBotMessage(
                    chatId,
                    playerText(chatId, "depositMismatch")
                );
                return;
            }

            const existingReference = findExistingDepositByTelebirrReference(parsedSms.reference);
            if (existingReference) {
                delete userState[chatId];
                await sendBotMessage(
                    chatId,
                    playerText(chatId, "depositDuplicate", { requestId: existingReference.id })
                );
                return;
            }
            const result = db.prepare(`
                INSERT INTO deposits (
                    user_id, amount, reference, status,
                    extracted_date, extracted_time, extracted_amount,
                    extracted_reference, extracted_status, extracted_from, extracted_to
                )
                VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
            `).run(
                user.id,
                state.amount,
                `[${state.paymentMethod || "Telebirr"}] ${sms}`,
                parsedSms.date || null,
                parsedSms.time || null,
                Number.isFinite(parsedSms.amount) ? parsedSms.amount : null,
                parsedSms.reference || null,
                parsedSms.status || null,
                parsedSms.from || null,
                parsedSms.to || null
            );


            const depositId =
                Number(result.lastInsertRowid);


            // Clear user's deposit state
            delete userState[chatId];


            // Tell user
            await sendBotMessage(
                chatId,
                playerText(msg.from.id, "depositReceived", { amount: state.amount })
            );


            // Send deposit to admin
            await notifyAdminsWithTelebirrLogo(`🟢 NEW FRICK BINGO DEPOSIT
━━━━━━━━━━━━━━━━━━━━
🆔 Request: ${depositId}
👤 Player: ${user.first_name || "Unknown"}
📛 Username: ${user.username ? "@" + user.username : "No username"}
🆔 Telegram ID: ${user.telegram_id}

📊 TELEBIRR COMPARISON
━━━━━━━━━━━━━━━━━━━━
Date              ${parsedSms.date || "NOT FOUND"}
Time              ${parsedSms.time || "NOT FOUND"}
Player amount     ${Number(state.amount).toFixed(2)} ETB
SMS amount        ${Number.isFinite(parsedSms.amount) ? parsedSms.amount.toFixed(2) + " ETB" : "NOT FOUND"}
Amount result     ${Number.isFinite(parsedSms.amount) ? (Math.abs(parsedSms.amount - Number(state.amount)) < 0.005 ? "MATCH ✅" : "MISMATCH ⚠️") : "NOT FOUND"}
Reference         ${parsedSms.reference || "NOT FOUND"}
━━━━━━━━━━━━━━━━━━━━
📤 From: ${parsedSms.from || "NOT FOUND"}
📥 To: ${parsedSms.to || "NOT FOUND"}
↕️ Direction: ${String(parsedSms.direction || "unknown").toUpperCase()}
📌 SMS Status: ${parsedSms.status || "NOT FOUND"}

📌 Request status: PENDING
⚠️ Verify the transaction in the official Telebirr account history before approving.`,
                {
                    reply_markup: {
                        inline_keyboard: [
                            [
                                {
                                    text: "✅ Approve",
                                    callback_data:
                                        `approve_deposit:${depositId}`
                                },
                                {
                                    text: "❌ Reject",
                                    callback_data:
                                        `reject_deposit:${depositId}`
                                }
                            ]
                        ]
                    }
                }
            );

            return;
        }

    }
);

// ======================================================
// /WITHDRAW
// ======================================================

bot.onText(/^\/withdraw$|^💸 Withdraw$|^💸 ገንዘብ አውጣ$|^💸 Maallaqa baasi$|^💸 ገንዘብ ኣውጽእ$/i, async (msg) => {
    try {
        const chatId = msg.chat.id;

        userState[chatId] = { step: "withdraw_method" };
        await sendBotMessage(chatId, `💸 ገንዘብ ማውጣት\n\nዝቅተኛ መጠን፦ ${MIN_WITHDRAW} ETB\nየክፍያ ዘዴዎን ይምረጡ፦`, {
            reply_markup: { inline_keyboard: [[
                { text: "Telebirr", callback_data: "withdraw_method:telebirr" }
            ]] }
        });
    } catch (error) {
        console.error("Withdraw start error:", error);
        await sendBotMessage(
            msg.chat.id,
            "❌ የማውጣት ጥያቄውን መጀመር አልተቻለም። እባክዎ እንደገና ይሞክሩ።"
        );
    }
});

// ======================================================
// ======================================================
// PLAYER BOT MENU CALLBACKS
// ======================================================

async function handlePlayerMenuCallback(query, data, chatId) {
    if (data.startsWith("language:")) {
        const language = normalizeLanguage(data.split(":")[1]);
        setPlayerLanguage(query.from.id, language);
        try {
            await setPlayerTelegramCommandMenu(chatId, language);
        } catch (error) {
            console.error("Could not update this player's Telegram command menu:", error.message);
        }
        const messages = {
            en: "✅ Language changed to English.",
            am: "✅ ቋንቋው ወደ አማርኛ ተቀይሯል።",
            om: "✅ Afaan Oromoo filatameera.",
            ti: "✅ ቋንቋ ናብ ትግርኛ ተቐይሩ።"
        };
        await bot.answerCallbackQuery(query.id, { text: messages[language] });
        await sendBotMessage(chatId, messages[language], { reply_markup: buildPlayerReplyKeyboard(query.from.id) });
        return true;
    }
    if (data === "deposit_account_ok" || data === "deposit_continue") {
        const state = userState[chatId];
        if (!state || state.step !== "deposit_wait_ok") {
            await bot.answerCallbackQuery(query.id, { text: "እባክዎ አዲስ የተቀማጭ ጥያቄ ይጀምሩ።", show_alert: true });
            return true;
        }
        state.step = "deposit_amount";
        await bot.answerCallbackQuery(query.id, { text: "OK" });
        await sendBotMessage(chatId, playerText(query.from.id, "depositEnterAmount", { min: MIN_DEPOSIT }));
        return true;
    }
    if (data.startsWith("deposit_method:") || data.startsWith("withdraw_method:")) {
        const [flow, methodRaw] = data.split(":");
        const method = "Telebirr";
        if (flow === "deposit_method") {
            userState[chatId] = { step: "deposit_wait_ok", paymentMethod: method };
            const accountInstructions = playerText(query.from.id, "depositAccountInfo", { method });
            const depositKeyboard = { reply_markup: { inline_keyboard: [
                [{ text: playerText(query.from.id, "depositCopyPhone"), copy_text: { text: "0991929790" } }],
                [{ text: playerText(query.from.id, "depositContinue"), callback_data: "deposit_continue" }]
            ] } };
            try {
                await bot.sendPhoto(chatId, path.join(__dirname, "public", "telebirr-logo.webp"), { caption: accountInstructions, reply_markup: depositKeyboard.reply_markup });
            } catch (photoError) {
                console.error("PLAYER TELEBIRR DEPOSIT LOGO ERROR:", photoError.message);
                await sendBotMessage(chatId, accountInstructions, depositKeyboard);
            }
        } else {
            userState[chatId] = { step: "withdraw_phone", paymentMethod: method };
            await sendBotMessage(chatId, `የማውጣት ዘዴ፦ ${method}\n\nገንዘቡን ለመቀበል የሚፈልጉበትን የ${method} ስልክ ቁጥር ያስገቡ።\nዝቅተኛ የማውጣት መጠን፦ ${MIN_WITHDRAW} ETB።`);
        }
        await bot.answerCallbackQuery(query.id, { text: `${method} ተመርጧል` });
        return true;
    }

    const playerMenuActions = new Set([
        "start_menu",
        "register",
        "balance",
        "deposit",
        "withdraw",
        "history"
    ]);

    if (!playerMenuActions.has(data)) return false;

    try {
        const telegramUser = query.from;
        let user = getUserByTelegramId(telegramUser.id);

        if (data === "start_menu") {
            if (!user) {
                await sendBotMessage(
                    chatId,
                    "እባክዎ መጀመሪያ 📝 ይመዝገቡ የሚለውን ይጫኑ።",
                    {
                        reply_markup: {
                            keyboard: [[{ text: "📝 Register" }]],
                            resize_keyboard: true,
                            is_persistent: true
                        }
                    }
                );
                return true;
            }
            await sendBotMessage(
                chatId,
                `🎉 ወደ Frick Bingo እንኳን በደህና ተመለሱ!

💰 ዋና ዋሌት፦ ${num(user.balance)} ETB
🎮 የጨዋታ ዋሌት፦ ${num(user.play_balance)} ETB

Choose an option below.`,
                { reply_markup: buildPlayerReplyKeyboard(telegramUser.id) }
            );
        } else if (data === "register") {
            user = user || getOrCreateUser(telegramUser);
            await sendBotMessage(
                chatId,
                `✅ ምዝገባው ተሳክቷል!

ተጫዋች፦ ${user.first_name || "ተጫዋች"}
የTelegram መለያ፦ ${user.telegram_id}
ዋና ዋሌት፦ ${num(user.balance)} ETB
የጨዋታ ዋሌት፦ ${num(user.play_balance)} ETB`
            );
        } else if (data === "balance") {
            if (!user) {
                await sendBotMessage(chatId, "❌ እባክዎ መጀመሪያ /start ይጫኑ።");
            } else {
                await sendBotMessage(
                    chatId,
                    `💰 ቀሪ ሂሳብዎ

ዋና ዋሌት፦ ${num(user.balance)} ETB
የጨዋታ ዋሌት፦ ${num(user.play_balance)} ETB
ጠቅላላ፦ ${num(Number(user.balance) + Number(user.play_balance))} ETB`
                );
            }
        } else if (data === "deposit") {
            userState[chatId] = { step: "deposit_method" };
            await sendBotMessage(
                chatId,
                playerText(telegramUser.id, "depositChoose"),
                {
                    reply_markup: {
                        inline_keyboard: [[
                            { text: "Telebirr", callback_data: "deposit_method:telebirr" }
                        ]]
                    }
                }
            );
        } else if (data === "withdraw") {
            userState[chatId] = { step: "withdraw_method" };
            await sendBotMessage(chatId, "የማውጣት የክፍያ ዘዴዎን ይምረጡ፦", { reply_markup: { inline_keyboard: [[
                { text: "Telebirr", callback_data: "withdraw_method:telebirr" }
            ]] } });
        } else if (data === "history") {
            if (!user) {
                await sendBotMessage(chatId, "❌ እባክዎ መጀመሪያ /start ይጫኑ።");
            } else {
                const games = db.prepare(`
                    SELECT match_id, stake, cards, result, prize, status
                    FROM games WHERE user_id = ? ORDER BY id DESC LIMIT 10
                `).all(user.id);
                const historyText = games.length
                    ? games.map((game, index) =>
                        `${index + 1}. Game #${game.match_id || "—"}\n` +
                        `Stake: ${num(game.stake)} ETB · Cards: ${game.cards}\n` +
                        `Result: ${game.result || game.status || "PENDING"} · ሽልማት፦ ${num(game.prize)} ETB`
                    ).join("\n\n")
                    : "📋 You have no games yet.";
                await sendBotMessage(chatId, `🎮 የቅርብ ጊዜ ጨዋታዎችዎ\n\n${historyText}`);
            }
        }

        await bot.answerCallbackQuery(query.id);
    } catch (error) {
        console.error("Player menu button error:", error);
        await bot.answerCallbackQuery(query.id, {
            text: "Could not open this menu option.",
            show_alert: true
        });
    }

    return true;
}

// ADMIN APPROVE DEPOSIT
// ======================================================

bot.on(  
    "callback_query",  
    async query => {  

        try {  

            const data =  
                String(  
                    query.data || ""  
                );  

            const chatId =  
                query.message &&  
                query.message.chat  
                    ? query.message.chat.id  
                    : null;  

            if (data === "claim_join_earn_10") {
                const telegramId = query.from?.id ? String(query.from.id) : "";
                const player = telegramId ? getUserByTelegramId(telegramId) : null;
                if (!player) {
                    await bot.answerCallbackQuery(query.id, { text: "Please open the bot and press /start first.", show_alert: true });
                    return;
                }
                const membership = await getJoinRewardMembership(telegramId);
                if (!membership.channel || !membership.group) {
                    await bot.answerCallbackQuery(query.id, {
                        text: "Please join BOTH the Frick Bingo channel and chat group, then tap Claim again.",
                        show_alert: true
                    });
                    return;
                }
                const paid = db.transaction(() => {
                    let amount = 0;
                    for (const type of ["channel", "group"]) {
                        const inserted = db.prepare("INSERT OR IGNORE INTO join_reward_claims (user_id, reward_type, amount) VALUES (?, ?, 5)")
                            .run(player.id, type);
                        if (inserted.changes === 1) amount += 5;
                    }
                    if (amount > 0) db.prepare("UPDATE users SET play_balance = COALESCE(play_balance, 0) + ? WHERE id = ?").run(amount, player.id);
                    return amount;
                })();
                const wallet = db.prepare("SELECT play_balance FROM users WHERE id = ?").get(player.id);
                if (paid > 0) {
                    await bot.answerCallbackQuery(query.id, { text: "🎉 " + paid + " ETB added to your Play Wallet!", show_alert: true });
                    await bot.sendMessage(telegramId, "🎉 <b>Congratulations!</b> You joined both Frick Bingo spaces. Your <b>" + paid + " ETB</b> reward has been added to your <b>Play Wallet</b>.\n\n💳 Play Wallet: <b>" + num(wallet.play_balance) + " ETB</b>", { parse_mode: "HTML" });
                } else {
                    await bot.answerCallbackQuery(query.id, { text: "You have already claimed this reward.", show_alert: true });
                }
                return;
            }

            if (data.startsWith("claim_8h_bonus:")) {
                const roundKey = data.slice("claim_8h_bonus:".length);
                const telegramId = query.from?.id ? String(query.from.id) : "";
                const player = telegramId ? getUserByTelegramId(telegramId) : null;
                if (!player) {
                    await bot.answerCallbackQuery(query.id, { text: "Please /start and register first.", show_alert: true });
                    return;
                }
                const result = claimEightHourBonus(player, roundKey);
                if (result.claimed) {
                    const wallet = db.prepare("SELECT play_balance FROM users WHERE id = ?").get(player.id);
                    const count = db.prepare("SELECT COUNT(*) AS total FROM eight_hour_bonus_claims WHERE round_key = ?").get(roundKey).total;
                    await bot.answerCallbackQuery(query.id, { text: "🎉 You received 10 ETB!", show_alert: true });
                    await bot.sendMessage(telegramId, `🎉 <b>እንኳን ደስ አለዎት!</b> ከመጀመሪያዎቹ 10 እድለኛ ተጫዋቾች አንዱ ሆነዋል!\n\n💰 <b>10 ETB</b> ወደ የጨዋታ ዋሌትዎ ተጨምሯል።\n🏆 አሸናፊዎች፦ ${count}/10\n💳 የጨዋታ ዋሌት፦ ${num(wallet.play_balance)} ETB`, { parse_mode: "HTML" });
                } else {
                    const notice = result.reason === "full" ? "Sorry! All 10 rewards have been claimed." :
                        result.reason === "already" ? "You have already claimed this round." :
                        "This reward round is not open or has expired.";
                    await bot.answerCallbackQuery(query.id, { text: notice, show_alert: true });
                }
                return;
            }

            if (await handlePlayerMenuCallback(query, data, chatId)) {
                return;
            }

            // --------------------------------------------  
            // SECURITY  
            // --------------------------------------------  

            if (  
                !isAdmin(chatId)  
            ) {  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "❌ Not authorized",  
                        show_alert: true  
                    }  
                );  

                return;  
            }  

            // --------------------------------------------  
            // APPROVE DEPOSIT  
            // --------------------------------------------  

            if (  
                data.startsWith(  
                    "approve_deposit:"  
                )  
            ) {  

                const id =  
                    integer(  
                        data.split(":")[1]  
                    );  

                if (!id) {  

                    await bot.answerCallbackQuery(  
                        query.id,  
                        {  
                            text:  
                                "Invalid deposit ID",  
                            show_alert: true  
                        }  
                    );  

                    return;  
                }  

                const deposit =  
                    approveDeposit(id, chatId);  

                // ----------------------------------------  
                // GET USER AFTER APPROVAL  
                // ----------------------------------------  

                const user =  
                    db.prepare(`  
                        SELECT  
                            telegram_id,  
                            balance,  
                            play_balance  
                        FROM users  
                        WHERE id = ?  
                    `).get(  
                        deposit.user_id  
                    );  

                // ----------------------------------------  
                // NOTIFY PLAYER  
                // ----------------------------------------  

                if (user) {  

                    await sendBotMessage(  

                        user.telegram_id,

`✅ ተቀማጭ ገንዘብ ጸድቋል

ተቀማጭ መጠን፦
${num(deposit.amount)} ETB
🎁 20% ቦነስ፦
${num(deposit.bonus_amount || 0)} ETB

🎮 ወደ የጨዋታ ዋሌት የተጨመረው ጠቅላላ፦
${num(deposit.total_credit ?? (Number(deposit.amount) + Number(deposit.bonus_amount || 0)))} ETB

ዋና ዋሌት፦
${num(user.balance)} ETB

የጨዋታ ዋሌት፦
${num(user.play_balance)} ETB`

);  
                }  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "✅ Deposit approved"  
                    }  
                );  

                // ----------------------------------------  
                // UPDATE ADMIN MESSAGE  
                // ----------------------------------------  

                try {  

                    await bot.editMessageReplyMarkup(  

                        {  
                            inline_keyboard: []  
                        },  

                        {  
                            chat_id:  
                                chatId,  

                            message_id:  
                                query.message.message_id  
                        }  

                    );  

                } catch (e) {  
                    // Message may already  
                    // have no keyboard.  
                }  

                return;  
            }  

            // --------------------------------------------  
            // REJECT DEPOSIT  
            // --------------------------------------------  

            if (  
                data.startsWith(  
                    "reject_deposit:"  
                )  
            ) {  

                const id =  
                    integer(  
                        data.split(":")[1]  
                    );  

                if (!id) {  

                    await bot.answerCallbackQuery(  
                        query.id,  
                        {  
                            text:  
                                "Invalid deposit ID",  
                            show_alert: true  
                        }  
                    );  

                    return;  
                }  

                const deposit =  
                    rejectDeposit(id, chatId);  

                // ----------------------------------------  
                // GET USER  
                // ----------------------------------------  

                const user =  
                    db.prepare(`  
                        SELECT  
                            telegram_id,  
                            balance,  
                            play_balance  
                        FROM users  
                        WHERE id = ?  
                    `).get(  
                        deposit.user_id  
                    );  

                // ----------------------------------------  
                // NOTIFY PLAYER  
                // ----------------------------------------  

                if (user) {  

                    await sendBotMessage(  

                        user.telegram_id,

`❌ Deposit Rejected

መጠን፦
${num(deposit.amount)} ETB

የክፍያ ማጣቀሻ፦
${deposit.reference}

ገንዘቡ ወደ የጨዋታ ዋሌትዎ አልተጨመረም።

ውድቅ መደረጉ በስህተት ነው ብለው ካመኑ፣ እባክዎ የድጋፍ ቡድናችንን ያነጋግሩ፦

📩 የድጋፍ አድራሻዎች፦
@Frickb
@Kid_Evan
@Mike12mulat

Telegram፦
https://t.me/Frickb
https://t.me/Kid_Evan
https://t.me/Mike12mulat`

);  
                }  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "❌ Deposit rejected"  
                    }  
                );  

                try {  

                    await bot.editMessageReplyMarkup(  

                        {  
                            inline_keyboard: []  
                        },  

                        {  
                            chat_id:  
                                chatId,  

                            message_id:  
                                query.message.message_id  
                        }  

                    );  

                } catch (e) {  
                    // Ignore  
                }  

                return;  
            }  

            // --------------------------------------------  
            // APPROVE WITHDRAWAL  
            // --------------------------------------------  

            if (  
                data.startsWith("approve_withdraw:") ||  
                data.startsWith("approve_withdrawal:")  
            ) {  

                const id =  
                    integer(  
                        data.split(":")[1]  
                    );  

                if (!id) {  

                    await bot.answerCallbackQuery(  
                        query.id,  
                        {  
                            text:  
                                "Invalid withdrawal ID",  
                            show_alert: true  
                        }  
                    );  

                    return;  
                }  

                const withdrawal =  
                    approveWithdrawal(id);  

                const user =  
                    db.prepare(`  
                        SELECT  
                            telegram_id,  
                            balance,  
                            play_balance  
                        FROM users  
                        WHERE id = ?  
                    `).get(  
                        withdrawal.user_id  
                    );  

                if (user) {  

                    await sendBotMessage(  

                        user.telegram_id,

`✅ የማውጣት ጥያቄ ጸድቋል

መጠን፦
${num(withdrawal.amount)} ETB

የማውጣት ጥያቄዎ ተፈቅዷል።

💰 ዋና ዋሌት፦
${num(user.balance)} ETB

🎮 የጨዋታ ዋሌት፦
${num(user.play_balance)} ETB`

);  
                }  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "✅ Withdrawal approved"  
                    }  
                );  

                try {  

                    await bot.editMessageReplyMarkup(  

                        {  
                            inline_keyboard: []  
                        },  

                        {  
                            chat_id:  
                                chatId,  

                            message_id:  
                                query.message.message_id  
                        }  

                    );  

                } catch (e) {  
                    // Ignore  
                }  

                return;  
            }  

            // --------------------------------------------  
            // REJECT WITHDRAWAL  
            // --------------------------------------------  

            if (  
                data.startsWith("reject_withdraw:") ||  
                data.startsWith("reject_withdrawal:")  
            ) {  

                const id =  
                    integer(  
                        data.split(":")[1]  
                    );  

                if (!id) {  

                    await bot.answerCallbackQuery(  
                        query.id,  
                        {  
                            text:  
                                "Invalid withdrawal ID",  
                            show_alert: true  
                        }  
                    );  

                    return;  
                }  

                const withdrawal =  
                    rejectWithdrawal(id);  

                const user =  
                    db.prepare(`  
                        SELECT  
                            telegram_id,  
                            balance,  
                            play_balance  
                        FROM users  
                        WHERE id = ?  
                    `).get(  
                        withdrawal.user_id  
                    );  

                if (user) {  

                    await sendBotMessage(  

                        user.telegram_id,

`❌ የማውጣት ጥያቄ ውድቅ ተደርጓል

መጠን፦
${num(withdrawal.amount)} ETB

የማውጣት ጥያቄዎ ውድቅ ተደርጓል።

💰 ገንዘቡ ወደ ዋና ዋሌትዎ ተመልሷል።

ዋና ዋሌት፦
${num(user.balance)} ETB

ውድቅ መደረጉ በስህተት ነው ብለው ካመኑ፣ እባክዎ የድጋፍ ቡድናችንን ያነጋግሩ፦

📩 የድጋፍ አድራሻዎች፦
@Frickb
@Kid_Evan
@Mike12mulat

Telegram፦
https://t.me/Frickb
https://t.me/Kid_Evan
https://t.me/Mike12mulat`

);  
                }  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "❌ Withdrawal rejected and refunded"  
                    }  
                );  

                try {  

                    await bot.editMessageReplyMarkup(  

                        {  
                            inline_keyboard: []  
                        },  

                        {  
                            chat_id:  
                                chatId,  

                            message_id:  
                                query.message.message_id  
                        }  

                    );  

                } catch (e) {  
                    // Ignore  
                }  

                return;  
            }  

        } catch (error) {  

            console.error(  
                "CALLBACK ERROR:",  
                error  
            );  

            try {  

                await bot.answerCallbackQuery(  
                    query.id,  
                    {  
                        text:  
                            "❌ An error occurred",  
                        show_alert: true  
                    }  
                );  

            } catch (e) {  
                // Ignore  
            }  
        }  
    }  
);

// ======================================================
// BOT ERROR HANDLER
// ======================================================

bot.on(  
    "polling_error",  
    error => {  

        console.error(  
            "TELEGRAM POLLING ERROR:",  
            error.message  
        );  

    }  
);

}

// ======================================================
// ADMIN PENDING DEPOSITS COMMAND
// ======================================================

if (bot) {

bot.onText(  
    /^\/pendingdeposits$/,  
    async msg => {  

        if (  
            !isAdmin(  
                msg.chat.id  
            )  
        ) {  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ Not authorized."  
            );  

            return;  
        }  

        const deposits =  
            db.prepare(`  
                SELECT  
                    d.id,  
                    d.amount,  
                    d.reference,  
                    d.created_at,  
                    u.username,  
                    u.first_name  

                FROM deposits d  

                JOIN users u  
                    ON u.id = d.user_id  

                WHERE d.status = 'pending'  

                ORDER BY d.id ASC  
            `).all();  

        if (  
            deposits.length === 0  
        ) {  

            await sendBotMessage(  
                msg.chat.id,  
                "✅ No pending deposits."  
            );  

            return;  
        }  

        for (  
            const deposit of deposits  
        ) {  

            const text =

`💳 PENDING DEPOSIT

Deposit ID:
${deposit.id}

Player:
${
deposit.first_name ||
"Unknown"
}

Username:
@${
deposit.username ||
"none"
}

የTelegram መለያ፦
${deposit.telegram_id}

መጠን፦
${num(deposit.amount)} ETB

የክፍያ ማጣቀሻ፦
${deposit.reference}

Time:
${deposit.created_at}`;

await sendBotMessage(  

                msg.chat.id,  

                text,  

                {  
                    reply_markup: {  
                        inline_keyboard: [  

                            [  
                                {  
                                    text:  
                                        "✅ APPROVE",  
                                    callback_data:  
                                        `approve_deposit:${deposit.id}`  
                                },  

                                {  
                                    text:  
                                        "❌ REJECT",  
                                    callback_data:  
                                        `reject_deposit:${deposit.id}`  
                                }  
                            ]  

                        ]  
                    }  
                }  

            );  
        }  

    }  
);

// ======================================================
// ADMIN PENDING WITHDRAWALS COMMAND
// ======================================================

bot.onText(  
    /^\/pendingwithdrawals$/,  
    async msg => {  

        if (  
            !isAdmin(  
                msg.chat.id  
            )  
        ) {  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ Not authorized."  
            );  

            return;  
        }  

        const withdrawals =  
            db.prepare(`  
                SELECT  
                    w.id,  
                    w.amount,  
                    w.account_details,  
                    w.created_at,  
                    u.username,  
                    u.first_name  

                FROM withdrawals w  

                JOIN users u  
                    ON u.id = w.user_id  

                WHERE w.status = 'pending'  

                ORDER BY w.id ASC  
            `).all();  

        if (  
            withdrawals.length === 0  
        ) {  

            await sendBotMessage(  
                msg.chat.id,  
                "✅ No pending withdrawals."  
            );  

            return;  
        }  

        for (  
            const withdrawal of withdrawals  
        ) {  

            const text =

`💸 PENDING WITHDRAWAL

Withdrawal ID:
${withdrawal.id}

Player:
${
withdrawal.first_name ||
"Unknown"
}

Username:
@${
withdrawal.username ||
"none"
}

የTelegram መለያ፦
${withdrawal.telegram_id}

መጠን፦
${num(withdrawal.amount)} ETB

Account Details:
${withdrawal.account_details}

Time:
${withdrawal.created_at}`;

await sendBotMessage(  

                msg.chat.id,  

                text,  

                {  
                    reply_markup: {  
                        inline_keyboard: [  

                            [  
                                {  
                                    text:  
                                        "✅ APPROVE",  
                                    callback_data:  
                                        `approve_withdraw:${withdrawal.id}`  
                                },  

                                {  
                                    text:  
                                        "❌ REJECT + REFUND",  
                                    callback_data:  
                                        `reject_withdraw:${withdrawal.id}`  
                                }  
                            ]  

                        ]  
                    }  
                }  

            );  
        }  

    }  
);

}

// ======================================================
// END OF PART 3
// ======================================================
// ======================================================
// ADMIN DATABASE SUMMARY
// ======================================================

if (bot) {

bot.onText(  
    /^\/admin$/,
    async msg => {  

        if (  
            !isAdmin(  
                msg.chat.id  
            )  
        ) {  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ Not authorized."  
            );  

            return;  
        }  

        try {  

            const users =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM users  
                `).get().count;  

            const pendingDeposits =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM deposits  
                    WHERE status = 'pending'  
                `).get().count;  

            const pendingWithdrawals =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM withdrawals  
                    WHERE status = 'pending'  
                `).get().count;  

            const waitingMatches =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM matches  
                    WHERE status = 'WAITING'  
                `).get().count;  

            const playingMatches =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM matches  
                    WHERE status = 'PLAYING'  
                `).get().count;  

            const finishedMatches =  
                db.prepare(`  
                    SELECT COUNT(*) AS count  
                    FROM matches  
                    WHERE status = 'FINISHED'  
                `).get().count;  

            await sendBotMessage(  

                msg.chat.id,

`🛠 FRICK BINGO ADMIN

👤 Users:
${users}

💳 Pending Deposits:
${pendingDeposits}

💸 Pending Withdrawals:
${pendingWithdrawals}

🎮 Waiting Games:
${waitingMatches}

▶️ Playing Games:
${playingMatches}

🏁 Finished Games:
${finishedMatches}`
);  

        } catch (error) {  

            console.error(  
                "/admin ERROR:",  
                error  
            );  

            await sendBotMessage(  
                msg.chat.id,  
                "❌ Could not load admin information."  
            );  
        }  

    }  
);

// ======================================================
// SERVER ROOT
// ======================================================

app.get(
"/",
(req, res) => {

res.sendFile(  
        path.join(  
            __dirname,  
            "public",  
            "index.html"  
        )  
    );  

}

);

// ======================================================
// 404 API HANDLER
// ======================================================

app.use(
"/api",
(req, res) => {

res.status(404).json({  

        success: false,  

        error:  
            "API endpoint not found",  

        path:  
            req.originalUrl  

    });  

}

);

// ======================================================
// GLOBAL ERROR HANDLER
// ======================================================

app.use(
(error, req, res, next) => {

console.error(  
        "GLOBAL ERROR:",  
        error  
    );  

    if (  
        res.headersSent  
    ) {  

        return next(  
            error  
        );  

    }  

    res.status(500).json({  

        success: false,  

        error:  
            "Internal server error"  

    });  
}

);

// ======================================================
// GRACEFUL SHUTDOWN
// ======================================================

function shutdown(
signal
) {

console.log(  
    `\n⚠️ ${signal} received. Shutting down...`  
);  

try {  

    if (bot) {  

        bot.stopPolling();  

        console.log(  
            "✅ Telegram polling stopped"  
        );  
    }  

} catch (error) {  

    console.error(  
        "Bot shutdown error:",  
        error.message  
    );  

}  

try {  

    db.close();  

    console.log(  
        "✅ Database closed"  
    );  

} catch (error) {  

    console.error(  
        "Database shutdown error:",  
        error.message  
    );  

}  

process.exit(0);

}

process.on(
"SIGINT",
() => shutdown("SIGINT")
);

process.on(
"SIGTERM",
() => shutdown("SIGTERM")
);
// ======================================================
// START SERVER
// ======================================================

app.listen(PORT,"0.0.0.0",() => {
    console.log("");  
    console.log(  
        "======================================"  
    );  

    console.log(  
        "🎮 FRICK BINGO SERVER"  
    );  

    console.log(  
        "======================================"  
    );  

    console.log(  
        `🚀 Server running on port ${PORT}`  
    );  

    console.log(  
        `🌐 Web App: ${  
            WEB_APP_URL ||  
            "Not configured"  
        }  
    `);  

    console.log(  
        `💾 Database: ${  
            DATABASE_FILE  
        }`  
    );  

    console.log(  
        `💰 Stakes: ${  
            GAME_STAKES.join(", ")  
        } ETB`  
    );  

    console.log(  
        `🎟 Max Cards: ${  
            MAX_CARDS  
        }`  
    );  

    console.log(  
        `🏆 Prize Rate: ${  
            WIN_RATE * 100  
        }% of TOTAL MATCH COST`  
    );  

    console.log(  
        "👥 Players: 200+ supported"  
    );  

    console.log(  
        "🆔 Shared Game ID: ENABLED"  
    );  

    console.log(  
        "======================================"  
    );  

    console.log("");
})};
