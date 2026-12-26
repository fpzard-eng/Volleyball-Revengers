require('dotenv').config();
const http = require('http');
const https = require('https');
const { 
    Client, 
    GatewayIntentBits, 
    REST, 
    Routes, 
    SlashCommandBuilder, 
    EmbedBuilder, 
    PermissionFlagsBits, 
    ChannelType,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    RoleSelectMenuBuilder,
    ChannelSelectMenuBuilder,
    StringSelectMenuBuilder,
    MessageFlags
} = require('discord.js');

const PlayFab = require('playfab-sdk');
const PlayFabServer = PlayFab.PlayFabServer;

PlayFab.settings.titleId = process.env.PLAYFAB_TITLE_ID;
PlayFab.settings.developerSecretKey = process.env.PLAYFAB_SECRET_KEY;
PlayFab.settings.productionUrl = `https://${process.env.PLAYFAB_TITLE_ID}.playfabapi.com`;

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages
    ]
});

const xpCooldowns = new Set();
const userMessageCount = new Map();
const guildSettingsCache = new Map();
const userXPCache = new Map();

function getDefaultConfig() {
    return {
        prefix: '!',
        reportsChannelId: null,
        modRoleId: null,
        staffRoleId: null,
        onBreakRoleId: null,
        unverifiedRoleId: null,
        verifiedRoleId: null,
        staffBreaksChannelId: null,
        logsChannelId: null,
        loginsLogoutsChannelId: null,
        verificationChannelId: null,
        welcomeChannelId: null,
        levelsChannelId: null,
        logSettings: {
            memberKicked: true,
            memberBanned: true,
            memberTimedOut: true,
            memberJoined: true,
            memberLeft: true,
            memberRolesAdded: true,
            memberRolesUpdated: true,
            memberRolesRemoved: true,
            playerBanned: true,
            playerKicked: true,
            playerVcBanned: true,
            playerLoggedIn: true,
            playerLoggedOff: true,
            msgDeleted: true,
            msgEdited: true,
            msgBulkDeleted: true,
            commandUsed: true,
            channelNameUpdated: true,
            channelPermsUpdated: true,
            channelCreated: true,
            channelDeleted: true,
            roleAdded: true,
            roleDeleted: true,
            rolePermsUpdated: true,
            roleColorUpdated: true,
            roleNameUpdated: true,
            inviteCreated: true,
            inviteDeleted: true,
            inviteUsed: true,
            emojiCreated: true,
            emojiDeleted: true,
            emojiNameUpdated: true
        }
    };
}

async function getUserXP(guildId, userId) {
    const key = `${guildId}_${userId}`;
    if (userXPCache.has(key)) {
        const cached = userXPCache.get(key);
        return { xp: cached.xp || 0, level: cached.level || 0, claimedMilestones: Array.isArray(cached.claimedMilestones) ? cached.claimedMilestones : [] };
    }

    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({
            Keys: [`LevelData_${key}`]
        }, (error, result) => {
            let data = { xp: 0, level: 0, claimedMilestones: [] };
            if (!error && result?.data?.Data?.[`LevelData_${key}`]) {
                try {
                    const parsed = JSON.parse(result.data.Data[`LevelData_${key}`]);
                    data = {
                        xp: Number(parsed.xp) || 0,
                        level: Number(parsed.level) || 0,
                        claimedMilestones: Array.isArray(parsed.claimedMilestones) ? parsed.claimedMilestones : []
                    };
                } catch (e) {
                    console.error('[XP Parse Error]:', e);
                }
            }
            userXPCache.set(key, data);
            resolve(data);
        });
    });
}

async function applyLevelMilestoneRewards(member, guildId, userId, userData, pfUser) {
    const notes = [];
    const milestoneRoleName = `Level ${userData.level}`;
    
    if (userData.level % 10 === 0 && userData.level <= 100) {
        let existingRole = member.guild.roles.cache.find(r => r.name === milestoneRoleName);
        if (!existingRole) {
            existingRole = await member.guild.roles.create({
                name: milestoneRoleName,
                color: '#00D4FF',
                reason: 'Auto-created VBR milestone level role'
            }).catch(() => null);
        }
        if (existingRole) {
            await member.roles.add(existingRole).catch(() => {});
            notes.push(`🏅 Unlocked **${milestoneRoleName}** role`);
        }
    }
    
    if (!userData.claimedMilestones.includes(userData.level)) {
        if (userData.level === 20) {
            notes.push('🖼️ Unlocked **Image & Reaction** milestone perk');
            userData.claimedMilestones.push(20);
        } else if (userData.level === 30) {
            notes.push('🤝 Eligible for **Support Team** selection');
            userData.claimedMilestones.push(30);
        } else if (userData.level === 40) {
            notes.push('🧪 Eligible for **Testing Squad** selection');
            userData.claimedMilestones.push(40);
        } else if (userData.level === 50) {
            if (pfUser && await rewardAeroCoins(pfUser.PlayFabId, 1000)) {
                notes.push('💰 **+1,000 Aero-Coins** Level 50 Milestone Reward granted!');
            }
            notes.push('🛡️ Eligible for **Moderation Team** selection');
            userData.claimedMilestones.push(50);
        } else if (userData.level % 10 === 0 && userData.level <= 100) {
            userData.claimedMilestones.push(userData.level);
        }
    }

    await saveUserXP(guildId, userId, userData);
    return notes;
}

async function saveUserXP(guildId, userId, data) {
    const key = `${guildId}_${userId}`;
    userXPCache.set(key, data);
    return new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: `LevelData_${key}`,
            Value: JSON.stringify(data)
        }, (error) => {
            if (error) console.error(`[PlayFab XP Save Error]:`, error);
            resolve(!error);
        });
    });
}

function getXPForLevel(level) {
    return (level + 1) * 100;
}

const PORT = process.env.PORT || 10000;
const server = http.createServer(async (req, res) => {
    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (req.method === 'OPTIONS') {
        res.writeHead(204, headers);
        res.end();
        return;
    }
    
    if (req.method === 'POST' && req.url === '/send-dm') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const { discordId, message } = JSON.parse(body || '{}');

                if (!discordId || !message) {
                    res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, error: 'Missing discordId or message parameter.' }));
                }

                const targetUser = await client.users.fetch(discordId).catch(() => null);
                if (!targetUser) {
                    res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, error: 'Discord user not found.' }));
                }

                await targetUser.send(message);
                res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true }));
            } catch (err) {
                console.error('[Send DM Endpoint Error]:', err);
                res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: err.message }));
            }
        });
        return;
    }

    if (req.method === 'GET' && req.url.startsWith('/api/leaderboard')) {
        try {
            const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const stat = (parsedUrl.searchParams.get('stat') || 'Kills').trim();
            const allowedStats = new Set([
                'Kills',
                'PlayerElo',
                'MVP',
                'Wins',
                'Assists',
                'Blocks',
                'AeroCoins_Stat',
                'Aero-Coins'
            ]);

            if (!allowedStats.has(stat)) {
                res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'Unsupported leaderboard stat.' }));
            }

            const entries = await fetchPlayFabLeaderboard(stat);
            res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true, entries }));
        } catch (err) {
            console.error('[API Leaderboard Error]:', err);
            res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Failed to load leaderboard.' }));
        }
    }

    if (req.method === 'GET' && req.url.startsWith('/auth/meta/callback')) {
        const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const params = Object.fromEntries(parsedUrl.searchParams.entries());
        console.log('[Meta Callback Query]:', params);

        const code = parsedUrl.searchParams.get('code') || '';
        const state = parsedUrl.searchParams.get('state') || '';
        const discordId = parsedUrl.searchParams.get('discord_id') || '';
        const oauthError = parsedUrl.searchParams.get('error_description') || parsedUrl.searchParams.get('error');

        if (!code && !oauthError) {
            res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
            return res.end(`<!doctype html>
<html><body style="background:#060709;color:#fff;font-family:sans-serif;padding:24px;">
<p id="msg">Completing Meta sign-in...</p>
<script>
  (async () => {
    const rawHash = window.location.hash ? window.location.hash.slice(1) : '';
    if (!rawHash) {
      document.getElementById('msg').textContent = 'Meta sign-in session expired or is invalid. Run /link again in Discord.';
      return;
    }
    const queryDiscordId = new URLSearchParams(window.location.search).get('discord_id') || '';
    const savedDiscordId = sessionStorage.getItem('vbr_pending_discord_id') || queryDiscordId;
    try {
      const res = await fetch('/auth/meta/callback/fragment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hash: rawHash, discordId: savedDiscordId })
      });
      const data = await res.json();
      if (data.ok && data.redirectUrl) {
        sessionStorage.removeItem('vbr_pending_discord_id');
        window.location.href = data.redirectUrl;
      } else {
        document.getElementById('msg').textContent = data.error || 'Meta linking failed.';
      }
    } catch (e) {
      document.getElementById('msg').textContent = 'Failed to finish Meta linking.';
    }
  })();
</script>
</body></html>`);
        }

        if (oauthError) {
            res.writeHead(400, { ...headers, 'Content-Type': 'text/plain' });
            return res.end(`Meta sign-in failed: ${oauthError}`);
        }

        try {
            const result = await completeMetaCallback({ code, state, discordId });
            if (!result.ok) {
                res.writeHead(result.status, { ...headers, 'Content-Type': 'text/plain' });
                return res.end(result.error);
            }
            res.writeHead(302, { ...headers, Location: result.redirectUrl });
            return res.end();
        } catch (err) {
            res.writeHead(500, { ...headers, 'Content-Type': 'text/plain' });
            return res.end(`Linking error: ${err.message}`);
        }
    }

        if (req.method === 'POST' && req.url === '/api/login-server-custom-id') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const { discordId, customId } = JSON.parse(body || '{}');
                const cleanId = String(discordId || '').replace(/\D/g, '').trim();
                const expectedCustomId = String(customId || `Discord_${cleanId}`).trim();

                if (!cleanId) {
                    res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, error: 'Missing discordId.' }));
                }

                const { user, reason, playFabId } = await getPlayFabUserByDiscordId(cleanId);
                if (!user) {
                    return (() => {
                        res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({
                            success: false,
                            customId: expectedCustomId,
                            error: reason === 'ACCOUNT_NOT_FOUND'
                                ? `PlayFab account ${playFabId} not found for ${expectedCustomId}.`
                                : `No linked PlayFab account found for ${expectedCustomId}.`
                        }));
                    })();
                }

                res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    success: true,
                    discordId: cleanId,
                    playFabId: user.PlayFabId,
                    customId: expectedCustomId,
                    displayName: user.TitleInfo?.DisplayName || null
                }));
            } catch (err) {
                console.error('[API Login Server Custom ID Error]:', err);
                res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: err.message }));
            }
        });
        return;
    }

    if (req.method === 'GET' && req.url.startsWith('/api/user-info')) {
        try {
            const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const discordId = String(parsedUrl.searchParams.get('discordId') || '').replace(/\D/g, '').trim();
            if (!discordId) {
                res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, linked: false, error: 'Missing discordId.' }));
            }

            const { user, reason, playFabId } = await getPlayFabUserByDiscordId(discordId);
            if (!user) {
                res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    success: false,
                    linked: false,
                    reason,
                    playFabId: playFabId || null
                }));
            }

            res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
                success: true,
                linked: true,
                playFabId: user.PlayFabId,
                displayName: user.TitleInfo?.DisplayName || null
            }));
        } catch (err) {
            res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, linked: false, error: err.message }));
        }
    }

    if (req.method === 'POST' && req.url === '/api/game-log') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
        try {
            const { guildId, eventType, playFabId, displayName, reason, duration, moderator } = JSON.parse(body || '{}');
            const allowed = new Set(['login', 'logout', 'ban', 'kick', 'vc_ban']);
            if (!allowed.has(eventType)) {
                res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'Invalid eventType.' }));
            }

            const targetGuilds = guildId
                ? [await client.guilds.fetch(guildId).catch(() => null)].filter(Boolean)
                : [...client.guilds.cache.values()];

            for (const g of targetGuilds) {
                await sendGameLog(g, eventType, { playFabId, displayName, reason, duration, moderator });
            }

            res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true }));
        } catch (err) {
            console.error('[API Game Log Error]:', err);
            res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: err.message }));
        }
    });
    return;
}

        if (req.method === 'POST' && req.url === '/api/client-logs') {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
            if (body.length > 256 * 1024) req.destroy();
        });
        req.on('end', () => {
            try {
                const payload = JSON.parse(body || '{}');
                const entries = Array.isArray(payload.entries) ? payload.entries : [payload];
                const page = String(payload.page || 'home.html').slice(0, 120);
                const sessionId = String(payload.sessionId || 'unknown').slice(0, 64);

                for (const entry of entries.slice(0, 50)) {
                    const level = String(entry?.level || 'log').toLowerCase();
                    const step = String(entry?.step || '').slice(0, 200);
                    const details = entry?.details !== undefined ? JSON.stringify(entry.details).slice(0, 1500) : '';
                    const ts = entry?.timestamp || new Date().toISOString();
                    const line = `[WebLog][${ts}][${page}][${sessionId}] ${step}${details ? ` ${details}` : ''}`;

                    if (level === 'error') console.error(line);
                    else if (level === 'warn') console.warn(line);
                    else console.log(line);
                }

                res.writeHead(204, headers);
                return res.end();
            } catch (err) {
                res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ ok: false, error: err.message }));
            }
        });
        return;
    }

    if (req.method === 'POST' && req.url === '/auth/meta/callback/fragment') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const { hash, discordId } = JSON.parse(body || '{}');
                const decoded = decodeMetaHashPayload(hash);
                console.log('[Meta Fragment Parsed]:', decoded);

                const result = await completeMetaCallback({
                    code: decoded?.code || '',
                    orgScopedId: decoded?.org_scoped_id || '',
                    state: decoded?.state || '',
                    discordId: discordId || ''
                });

                res.writeHead(result.ok ? 200 : result.status, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(result));
            } catch (err) {
                console.error('[Meta Fragment Error]:', err);
                res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ ok: false, error: err.message }));
            }
        });
        return;
    }

    if (req.method === 'POST' && req.url === '/auth/link/meta') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const { discordId, orgScopedId, hash } = JSON.parse(body || '{}');
                let resolvedOrgId = orgScopedId ? String(orgScopedId).trim() : '';

                if (!resolvedOrgId && hash) {
                    const decoded = decodeMetaHashPayload(hash);
                    resolvedOrgId = decoded?.org_scoped_id ? String(decoded.org_scoped_id).trim() : '';
                }

                if (!discordId || !resolvedOrgId) {
                    res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: false, error: 'Missing discordId or orgScopedId.' }));
                }

                const linkRes = await resolvePlayFabIdForMetaLink(resolvedOrgId);
                if (!linkRes.success) {
                    res.writeHead(401, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: false, error: linkRes.error }));
                }

                const cleanId = String(discordId).trim();
                let guild = null;
                let member = null;
                let discordUser = null;

                for (const [, g] of client.guilds.cache) {
                    const m = await g.members.fetch(cleanId).catch(() => null);
                    if (m) {
                        guild = g;
                        member = m;
                        discordUser = m.user;
                        break;
                    }
                }
                if (!discordUser) {
                    discordUser = await client.users.fetch(cleanId).catch(() => null);
                }
                if (!discordUser) {
                    res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: false, error: 'Discord user not found.' }));
                }

                await finalizeDiscordLink(guild, member, discordUser, linkRes.playFabId, `Meta (${linkRes.customId})`);

                res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    ok: true,
                    playFabId: linkRes.playFabId,
                    customId: linkRes.customId,
                    redirectUrl: 'https://fpzard-eng.github.io/Volleyball-Revengers/link-discord?linked=meta'
                }));
            } catch (err) {
                console.error('[Auth Link Meta Error]:', err);
                res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ ok: false, error: err.message }));
            }
        });
        return;
    }

    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' });
    res.end('VBR Assistant Coach Bot is running 24/7!');
}).listen(PORT, () => {
    console.log(`🌐 Webhook server listening on port ${PORT}`);
});

setInterval(() => {
    const renderAppUrl = process.env.RENDER_EXTERNAL_URL;
    if (renderAppUrl) {
        const requester = renderAppUrl.startsWith('https') ? https : http;
        requester.get(renderAppUrl, (res) => {
            console.log(`[Heartbeat] Ping sent - Status: ${res.statusCode}`);
        }).on('error', (err) => console.error(`[Heartbeat Error] ${err.message}`));
    }
}, 300000);

const commands = [
    new SlashCommandBuilder().setName('about').setDescription('Displays information about Volleyball Revengers and development status'),
    new SlashCommandBuilder().setName('info').setDescription('Generates a categorized listing of all slash commands'),
    new SlashCommandBuilder().setName('website').setDescription('Get the official Volleyball Revengers website link'),
    new SlashCommandBuilder().setName('level').setDescription('View your XP, level, rank, and username profile card'),
    new SlashCommandBuilder()
        .setName('leaderboard')
        .setDescription('View the Top 10 players in a specific leaderboard category')
        .addStringOption(opt => 
            opt.setName('type')
               .setDescription('Select the leaderboard category to view')
               .setRequired(true)
               .addChoices(
                   { name: 'Elo', value: 'PlayerElo' },
                   { name: 'Aero-Coins', value: 'Aero-Coins' },
                   { name: 'Kills', value: 'Kills' },
                   { name: 'MVPs', value: 'MVP' },
                   { name: 'Wins', value: 'Wins' },
                   { name: 'Blocks', value: 'Blocks' },
                   { name: 'Assists', value: 'Assists' },
                   { name: 'Level', value: 'Level' }
               )
        ),
    new SlashCommandBuilder().setName('rewards').setDescription('View official Locker Room level rewards and perks'),
        new SlashCommandBuilder()
        .setName('link')
        .setDescription('Link your Discord account using Meta sign-in or an in-game 6-digit code'),
    new SlashCommandBuilder()
        .setName('is-linked')
        .setDescription('Check if a Discord account is linked to PlayFab')
        .addUserOption(opt => opt.setName('target').setDescription('Discord user to check (optional)').setRequired(false)),
    new SlashCommandBuilder()
        .setName('check-status')
        .setDescription('Check a player’s in-game status')
        .addUserOption(opt => opt.setName('target').setDescription('Discord user to check status for').setRequired(true)),
    new SlashCommandBuilder().setName('account').setDescription('View profile, stats, and physical attributes')
        .addUserOption(opt => opt.setName('target').setDescription('Player profile to view (optional)').setRequired(false)),
    new SlashCommandBuilder().setName('club').setDescription('View your current club details, invites, and manage link')
        .addUserOption(opt => opt.setName('target').setDescription('Check another player\'s club (optional)').setRequired(false)),
    new SlashCommandBuilder().setName('party').setDescription('View active party details and pending invites')
        .addUserOption(opt => opt.setName('target').setDescription('Check another player\'s party (optional)').setRequired(false)),
    new SlashCommandBuilder().setName('friends').setDescription('View your friends list and pending requests')
        .addUserOption(opt => opt.setName('target').setDescription('Check another player\'s friends list (optional)').setRequired(false)),
    new SlashCommandBuilder().setName('club-info').setDescription('Learn information about what clubs are in Volleyball Revengers'),
    new SlashCommandBuilder().setName('nt-info').setDescription('Learn about the National Tournament'),
    new SlashCommandBuilder().setName('online-players').setDescription('Show current global online player count'),
    new SlashCommandBuilder()
        .setName('ban')
        .setDescription('Bans a user from the Discord server')
        .addUserOption(opt => opt.setName('user').setDescription('The user to ban').setRequired(true))
        .addStringOption(opt => opt.setName('duration').setDescription('Ban duration (e.g., 7d, 30d, permanent)').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for the ban').setRequired(true)),
    
    new SlashCommandBuilder()
        .setName('ban-player')
        .setDescription('Bans a player in-game via PlayFab')
        .addStringOption(opt => opt.setName('player').setDescription('PlayFab ID, Username, or Discord Mention').setRequired(true))
        .addStringOption(opt => opt.setName('duration').setDescription('Ban duration in hours').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for in-game ban').setRequired(true)),

    new SlashCommandBuilder()
        .setName('timeout')
        .setDescription('Timeout a user in the server')
        .addUserOption(opt => opt.setName('user').setDescription('User to timeout').setRequired(true))
        .addStringOption(opt => opt.setName('duration').setDescription('Timeout duration in minutes').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for timeout').setRequired(true)),

    new SlashCommandBuilder()
        .setName('mute-player')
        .setDescription('Bans a player from in-game Voice Chat')
        .addStringOption(opt => opt.setName('player').setDescription('PlayFab ID, Username, or Discord Mention').setRequired(true))
        .addStringOption(opt => opt.setName('duration').setDescription('Mute duration in hours').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for VC mute').setRequired(true)),

    new SlashCommandBuilder()
        .setName('kick')
        .setDescription('Kicks a user from the server')
        .addUserOption(opt => opt.setName('user').setDescription('User to kick').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for kick').setRequired(true)),

    new SlashCommandBuilder()
        .setName('lookup')
        .setDescription('Looks up a player based on Username, Discord Account, or Game ID')
        .addStringOption(opt => opt.setName('player').setDescription('Username, Discord ID/Mention, or PlayFab ID').setRequired(true)),

    new SlashCommandBuilder()
        .setName('staff-break')
        .setDescription('Puts you on break and notifies the staff breaks channel')
        .addStringOption(opt => opt.setName('duration').setDescription('Duration of break').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason for break').setRequired(true)),
        
   new SlashCommandBuilder()
        .setName('settings')
        .setDescription('Manage server settings, channels, roles, and event logging'),
    
    new SlashCommandBuilder()
        .setName('report')
        .setDescription('Report a community member for Discord server infractions or misconduct')
        .addUserOption(opt => opt.setName('user').setDescription('The Discord member you are reporting').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Select the primary reason').setRequired(true)
            .addChoices(
                { name: 'Harassment / Direct Messages Abuse', value: 'Harassment / Direct Messages Abuse' },
                { name: 'Hate Speech / Discriminatory Language', value: 'Hate Speech / Discriminatory Language' },
                { name: 'Spam / Scam / Phishing Links', value: 'Spam / Scam / Phishing Links' },
                { name: 'Inappropriate Avatar or Profile Text', value: 'Inappropriate Avatar or Profile Text' },
                { name: 'NSFW Content', value: 'NSFW Content' },
                { name: 'Other Community Infraction', value: 'Other Community Infraction' }
            ))
        .addStringOption(opt => opt.setName('details').setDescription('Explain what happened').setRequired(true))
        .addAttachmentOption(opt => opt.setName('proof').setDescription('Attach evidence screenshot').setRequired(false)),

    new SlashCommandBuilder().setName('msg').setDescription('Sends custom message (Admin Only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addChannelOption(opt => opt.setName('channel').setDescription('Target channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
        .addStringOption(opt => opt.setName('message').setDescription('Message text').setRequired(true))
].map(cmd => cmd.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN);

(async () => {
    try {
        console.log('Registering slash commands...');
        await rest.put(
            Routes.applicationCommands(process.env.DISCORD_CLIENT_ID),
            { body: commands }
        );
        console.log('Slash commands registered successfully!');
    } catch (error) {
        console.error('Error registering commands:', error);
    }
})();

function executeCloudScript(functionName, functionParameter = {}, playFabId = null) {
    return new Promise((resolve) => {
        const payload = {
            FunctionName: functionName,
            FunctionParameter: functionParameter,
            GeneratePlayStreamEvent: true
        };
        if (playFabId) payload.PlayFabId = playFabId;

        PlayFabServer.ExecuteCloudScript(payload, (error, result) => {
            if (error || !result?.data?.FunctionResult) {
                console.error(`[CloudScript Error - ${functionName}]:`, error || result?.data?.Error);
                resolve({ success: false, error: error?.errorMessage || 'CloudScript Execution Failed' });
            } else {
                resolve(result.data.FunctionResult);
            }
        });
    });
}

const pendingMetaAuthStates = new Map(); // state -> { discordId, guildId, channelId, expiresAt }
const pendingMetaAuthByDiscord = new Map(); // discordId -> { discordId, guildId, channelId, expiresAt }
const pendingCaptchas = new Map();

function pruneExpiredMetaStates() {
    const now = Date.now();
    let prunedStates = 0;
    let prunedDiscord = 0;

    for (const [k, v] of pendingMetaAuthStates.entries()) {
        if (!v || v.expiresAt < now) {
            pendingMetaAuthStates.delete(k);
            prunedStates++;
        }
    }
    for (const [k, v] of pendingMetaAuthByDiscord.entries()) {
        if (!v || v.expiresAt < now) {
            pendingMetaAuthByDiscord.delete(k);
            prunedDiscord++;
        }
    }
    if (prunedStates || prunedDiscord) {
        console.log(`[MetaDebug] Pruned expired entries: states=${prunedStates}, discord=${prunedDiscord}`);
    }
}

function decodeMetaHashPayload(rawHash) {
    if (!rawHash) {
        console.log('[MetaDebug] decodeMetaHashPayload: empty hash');
        return null;
    }
    const cleaned = String(rawHash).trim().replace(/^#/, '');
    const parsed = cleaned.startsWith('{')
        ? JSON.parse(cleaned)
        : JSON.parse(
            Buffer.from(
                cleaned.replace(/-/g, '+').replace(/_/g, '/') +
                '='.repeat((4 - (cleaned.length % 4)) % 4),
                'base64'
            ).toString('utf8')
        );

    console.log('[MetaDebug] Decoded hash keys:', Object.keys(parsed || {}));
    return parsed;
}

function resolvePendingMetaAuth(state) {
    pruneExpiredMetaStates();
    console.log('[MetaDebug] Resolving pending Meta auth', {
        hasState: Boolean(state),
        statePrefix: state ? String(state).slice(0, 24) : null,
        statesCount: pendingMetaAuthStates.size,
        discordMapCount: pendingMetaAuthByDiscord.size
    });

    if (state && pendingMetaAuthStates.has(state)) {
        const entry = pendingMetaAuthStates.get(state);
        pendingMetaAuthStates.delete(state);
        if (entry?.discordId) pendingMetaAuthByDiscord.delete(entry.discordId);
        console.log('[MetaDebug] Matched pending auth by exact state:', entry?.discordId);
        return entry;
    }

    if (state) {
        const match = state.match(/^(\d{17,20})(?:_|$)/);
        if (match && pendingMetaAuthByDiscord.has(match[1])) {
            const entry = pendingMetaAuthByDiscord.get(match[1]);
            pendingMetaAuthByDiscord.delete(match[1]);
            console.log('[MetaDebug] Matched pending auth by state Discord ID prefix:', match[1]);
            return entry;
        }
    }

    if (pendingMetaAuthByDiscord.size === 1) {
        const [onlyKey, entry] = [...pendingMetaAuthByDiscord.entries()][0];
        pendingMetaAuthByDiscord.delete(onlyKey);
        console.log('[MetaDebug] Matched single pending auth fallback:', onlyKey);
        return entry;
    }

    console.warn('[MetaDebug] No pending Meta auth matched');
    return null;
}

async function completeMetaCallback({ code, orgScopedId, state = '', discordId = '' }) {
    console.log('[MetaDebug] completeMetaCallback start', {
        hasCode: Boolean(code),
        hasOrgScopedId: Boolean(orgScopedId),
        hasState: Boolean(state),
        hasDiscordId: Boolean(discordId)
    });

    let metaOrgId = orgScopedId ? String(orgScopedId).trim() : '';

    if (!metaOrgId && code) {
        console.log('[MetaDebug] Exchanging Meta SSO code for user ID...');
        const exchanged = await exchangeMetaCodeForUser(code);
        metaOrgId = exchanged.metaId;
        console.log('[MetaDebug] Exchanged code -> metaOrgId:', metaOrgId);
    }

    if (!metaOrgId) {
        console.error('[MetaDebug] Login failed: missing org_scoped_id and authorization code from Meta SSO.');
        throw new Error('Login failed: missing org_scoped_id and authorization code from Meta SSO.');
    }

    const linkRes = await resolvePlayFabIdForMetaLink(metaOrgId);
    console.log('[MetaDebug] resolvePlayFabIdForMetaLink result:', linkRes);

    if (!linkRes.success) {
        console.error(`[MetaDebug] Login failed for ${linkRes.customId}: ${linkRes.error}`);
        return {
            ok: false,
            status: 401,
            error: `Login failed for ${linkRes.customId}: ${linkRes.error}`
        };
    }

    const pending = resolvePendingMetaAuth(state);
    const resolvedDiscordId = String(pending?.discordId || discordId || '').trim();

    if (resolvedDiscordId) {
        console.log('[MetaDebug] Finalizing Discord link for:', resolvedDiscordId);
        const guild = pending?.guildId ? await client.guilds.fetch(pending.guildId).catch((e) => {
            console.warn('[MetaDebug] Guild fetch failed:', e.message);
            return null;
        }) : null;
        const member = guild ? await guild.members.fetch(resolvedDiscordId).catch((e) => {
            console.warn('[MetaDebug] Member fetch failed:', e.message);
            return null;
        }) : null;
        const discordUser = member?.user || await client.users.fetch(resolvedDiscordId).catch((e) => {
            console.warn('[MetaDebug] User fetch failed:', e.message);
            return null;
        });

        if (discordUser) {
            await finalizeDiscordLink(
                guild,
                member,
                discordUser,
                linkRes.playFabId,
                `Meta (${linkRes.customId})`
            );
        } else {
            console.warn('[MetaDebug] Could not resolve Discord user for link:', resolvedDiscordId);
        }
    } else {
        console.warn('[MetaDebug] Skipping Discord link: no discordId from state or request');
    }

    return {
        ok: true,
        status: 200,
        playFabId: linkRes.playFabId,
        customId: linkRes.customId,
        discordLinked: Boolean(resolvedDiscordId),
        redirectUrl: 'https://fpzard-eng.github.io/Volleyball-Revengers/link-discord?linked=meta'
    };
}

function httpJsonRequest(method, urlString, bodyObj = null, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const payload = bodyObj ? JSON.stringify(bodyObj) : null;
        console.log(`[MetaDebug] HTTP ${method} ${url.origin}${url.pathname}`);

        const req = https.request({
            method,
            hostname: url.hostname,
            path: url.pathname + url.search,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...extraHeaders
            }
        }, (res) => {
            let raw = '';
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                console.log(`[MetaDebug] HTTP ${res.statusCode} from ${url.pathname}`);
                try {
                    const parsed = raw ? JSON.parse(raw) : {};
                    if (res.statusCode >= 400) {
                        return reject(new Error(parsed.error?.message || parsed.errorMessage || `HTTP ${res.statusCode}`));
                    }
                    resolve(parsed);
                } catch (err) {
                    console.error('[MetaDebug] JSON parse error:', err.message);
                    reject(err);
                }
            });
        });
        req.on('error', (err) => {
            console.error('[MetaDebug] HTTP request error:', err.message);
            reject(err);
        });
        if (payload) req.write(payload);
        req.end();
    });
}

function buildMetaAuthUrl(state) {
    const redirectUri = (process.env.META_REDIRECT_URI || '').trim();
    const params = new URLSearchParams({
        redirect_uri: redirectUri,
        organization_id: process.env.META_ORG_ID || process.env.META_APP_ID || '',
        state
    });
    const url = `https://auth.oculus.com/sso/?${params.toString()}`;
    console.log('[MetaDebug] Built Meta auth URL for state prefix:', String(state).slice(0, 24));
    return url;
}

async function exchangeMetaCodeForUser(code) {
    const tokenRes = await httpJsonRequest('POST', 'https://graph.meta.com/oauth/access_token', {
        client_id: process.env.META_APP_ID,
        client_secret: process.env.META_APP_SECRET,
        redirect_uri: process.env.META_REDIRECT_URI,
        grant_type: 'authorization_code',
        code
    });
    if (!tokenRes.access_token) {
        throw new Error('Meta OAuth did not return an access token.');
    }

    const meRes = await httpJsonRequest(
        'GET',
        `https://graph.meta.com/me?fields=id,name&access_token=${encodeURIComponent(tokenRes.access_token)}`
    );
    if (!meRes.id) {
        throw new Error('Meta profile response did not contain a Meta ID.');
    }
    return { metaId: String(meRes.id), metaName: meRes.name || null };
}

function linkDiscordCustomIdToMasterAccount(playFabId, discordId) {
    const discordCustomId = `Discord_${String(discordId).trim()}`;
    console.log('[MetaDebug] Linking Discord custom ID to master account:', { playFabId, discordCustomId });

    return new Promise((resolve) => {
        PlayFabServer.LinkServerCustomId({
            PlayFabId: String(playFabId),
            ServerCustomId: discordCustomId,
            ForceLink: false
        }, (err, result) => {
            if (err) {
                console.error('[MetaDebug] LinkServerCustomId failed:', {
                    discordCustomId,
                    error: err.errorMessage || err.message || err
                });
                return resolve(false);
            }
            console.log('[MetaDebug] LinkServerCustomId succeeded:', { discordCustomId, data: result?.data || {} });
            resolve(true);
        });
    });
}

async function finalizeDiscordLink(guild, member, user, playFabId, sourceLabel) {
    const cleanDiscordId = String(user.id);
    console.log('[MetaDebug] finalizeDiscordLink', {
        discordId: cleanDiscordId,
        playFabId,
        guildId: guild?.id || null,
        hasMember: Boolean(member),
        sourceLabel
    });

    const discordLinked = await linkDiscordCustomIdToMasterAccount(playFabId, cleanDiscordId);
    console.log('[MetaDebug] Discord custom ID linked to master account:', discordLinked);

    const mapSaved = await new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: `DiscordUserMap_${cleanDiscordId}`,
            Value: String(playFabId)
        }, (err) => {
            if (err) console.error('[MetaDebug] SetTitleInternalData failed:', err);
            resolve(!err);
        });
    });
    console.log('[MetaDebug] DiscordUserMap saved:', mapSaved);

    if (guild) {
        const config = await getGuildConfig(guild.id);
        if (config.verifiedRoleId && member) {
            await member.roles.add(config.verifiedRoleId).catch((e) => console.warn('[MetaDebug] Add verified role failed:', e.message));
            if (config.unverifiedRoleId) {
                await member.roles.remove(config.unverifiedRoleId).catch((e) => console.warn('[MetaDebug] Remove unverified role failed:', e.message));
            }
        }
    }

    let retroactiveNote = '';
    const xpData = guild ? userXPCache.get(`${guild.id}_${user.id}`) : null;
    if (xpData?.level > 0) {
        const playerData = await getPlayerData(playFabId);
        const claimedLevel = parseInt(playerData.RetroactiveLevelClaimed?.Value || '0', 10);
        if (xpData.level > claimedLevel) {
            const coinsOwed = (xpData.level - claimedLevel) * 100;
            if (await rewardAeroCoins(playFabId, coinsOwed)) {
                retroactiveNote = `\n💰 **Retroactive Bonus:** +${coinsOwed} Aero-Coins granted.`;
            }
        }
    }

    return new EmbedBuilder()
        .setTitle('🎉 Account Linked!')
        .setDescription(`Linked **${user.username}** via **${sourceLabel}** to PlayFab ID \`${playFabId}\`.${retroactiveNote}`)
        .setColor('#00FF7F')
        .setFooter({ text: 'Volleyball Revengers • Profile Linker' });
}

async function resolvePlayFabIdForMetaLink(orgScopedId) {
    const cleanId = String(orgScopedId).trim().replace(/^Meta_/i, '');
    const customId = `Meta_${cleanId}`;
    const titleId = process.env.PLAYFAB_TITLE_ID;
    console.log('[MetaDebug] Attempting PlayFab Client/LoginWithCustomID:', { titleId, customId });

    try {
        const res = await httpJsonRequest(
            'POST',
            `https://${titleId}.playfabapi.com/Client/LoginWithCustomID`,
            {
                TitleId: titleId,
                CustomId: customId,
                CreateAccount: false
            }
        );

        const playFabId = res?.data?.PlayFabId || null;
        if (!playFabId) {
            console.warn('[MetaDebug] Login failed: no PlayFabId returned from Client/LoginWithCustomID for', customId);
            return {
                success: false,
                customId,
                error: 'Login failed: PlayFab account not found.'
            };
        }

        console.log('[MetaDebug] Client login succeeded:', { customId, playFabId });
        return { success: true, customId, playFabId };
    } catch (err) {
        console.error('[MetaDebug] Client login failed for', customId, ':', err.message);
        return {
            success: false,
            customId,
            error: `Login failed: ${err.message}`
        };
    }
}

function rewardAeroCoins(playFabId, amount) {
    return new Promise((resolve) => {
        PlayFabServer.SubtractUserVirtualCurrency({
            PlayFabId: playFabId,
            VirtualCurrency: "AC",
            Amount: -amount
        }, (error) => {
            if (error) {
                console.error("[PlayFab AC Grant Error]:", error);
                resolve(false);
            } else {
                resolve(true);
            }
        });
    });
}

function fetchPlayFabLeaderboard(statisticName) {
    return new Promise((resolve) => {
        PlayFabServer.GetLeaderboard({
            StatisticName: statisticName,
            StartPosition: 0,
            MaxResultsCount: 10
        }, (error, result) => {
            if (error || !result?.data?.Leaderboard) {
                console.error(`[Leaderboard Fetch Error - ${statisticName}]:`, error);
                resolve([]);
            } else {
                resolve(result.data.Leaderboard);
            }
        });
    });
}

function getPlayerStats(playFabId) {
    return new Promise((resolve) => {
        PlayFabServer.GetPlayerStatistics({ PlayFabId: playFabId }, (error, result) => {
            if (error || !result?.data) return resolve({});
            const stats = {};
            (result.data.Statistics || []).forEach(s => { stats[s.StatisticName] = s.Value; });
            resolve(stats);
        });
    });
}

function getPlayerData(playFabId) {
    return new Promise((resolve) => {
        PlayFabServer.GetUserData({ PlayFabId: playFabId }, (error, result) => {
            if (error || !result?.data) return resolve({});
            resolve(result.data.Data || {});
        });
    });
}

function getPlayFabUserByDiscordId(discordId) {
    return new Promise((resolve) => {
        try {
            const cleanDiscordId = String(discordId).replace(/['"]+/g, '').trim();
            PlayFabServer.GetTitleInternalData({
                Keys: [`DiscordUserMap_${cleanDiscordId}`]
            }, (error, result) => {
                if (error) return resolve({ user: null, reason: 'NOT_LINKED' });

                const mappedPlayFabId = result?.data?.Data?.[`DiscordUserMap_${cleanDiscordId}`];
                if (!mappedPlayFabId) return resolve({ user: null, reason: 'NOT_LINKED' });

                PlayFabServer.GetUserAccountInfo({ PlayFabId: mappedPlayFabId }, (accErr, accResult) => {
                    if (accErr || !accResult?.data?.UserInfo) {
                        return resolve({ user: null, reason: 'ACCOUNT_NOT_FOUND', playFabId: mappedPlayFabId });
                    }
                    resolve({ user: accResult.data.UserInfo, reason: 'SUCCESS' });
                });
            });
        } catch {
            resolve({ user: null, reason: 'NOT_LINKED' });
        }
    });
}

async function getGuildConfig(guildId) {
    if (guildSettingsCache.has(guildId)) {
        return guildSettingsCache.get(guildId);
    }

    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({
            Keys: [`GuildConfig_${guildId}`]
        }, (error, result) => {
            let config = getDefaultConfig();
            if (!error && result?.data?.Data?.[`GuildConfig_${guildId}`]) {
                try {
                    config = { ...config, ...JSON.parse(result.data.Data[`GuildConfig_${guildId}`]) };
                } catch (e) {
                    console.error('[Config Parse Error]:', e);
                }
            }
            guildSettingsCache.set(guildId, config);
            resolve(config);
        });
    });
}

async function saveGuildConfig(guildId, config) {
    guildSettingsCache.set(guildId, config);
    return new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: `GuildConfig_${guildId}`,
            Value: JSON.stringify(config)
        }, (error) => {
            if (error) console.error(`[PlayFab Guild Config Save Error]:`, error);
            resolve(!error);
        });
    });
}

async function sendGuildLog(guild, logKey, embed) {
    const config = await getGuildConfig(guild.id);
    if (!config.logsChannelId) return;
    if (logKey && config.logSettings?.[logKey] === false) return;

    const channel = await guild.channels.fetch(config.logsChannelId).catch(() => null);
    if (channel && channel.isTextBased()) {
        await channel.send({ embeds: [embed] }).catch(() => {});
    }
}

async function sendGameLog(guild, eventType, { playFabId, displayName, reason, duration, moderator } = {}) {
    const config = await getGuildConfig(guild.id);
    const map = {
        login:   { key: 'playerLoggedIn',  title: '🟢 Player Logged In',      color: '#00FF7F'},
        logout:  { key: 'playerLoggedOff', title: '⚪ Player Logged Out',     color: '#9BA3B4'},
        ban:     { key: 'playerBanned',    title: '🔨 In-Game Ban',           color: '#FF4B4B'},
        kick:    { key: 'playerKicked',    title: '👢 In-Game Kick',          color: '#FF9900'},
        vc_ban:  { key: 'playerVcBanned',  title: '🎙️ In-Game VC Ban',        color: '#E74C3C'}
    };

    const meta = map[eventType];
    if (!meta) return false;
    if (config.logSettings?.[meta.key] === false) return false;

    const channelId = config.logsChannelId;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const embed = new EmbedBuilder()
        .setTitle(meta.title)
        .setColor(meta.color)
        .addFields(
            { name: 'Player', value: displayName ? `**${displayName}**` : '*Unknown*', inline: true },
            { name: 'PlayFab ID', value: `\`${playFabId || 'Unknown'}\``, inline: true }
        )
        .setTimestamp();

    if (duration) embed.addFields({ name: 'Duration', value: String(duration), inline: true });
    if (moderator) embed.addFields({ name: 'Moderator', value: String(moderator), inline: true });
    if (reason) embed.addFields({ name: 'Reason', value: String(reason), inline: false });

    await channel.send({ embeds: [embed] }).catch(() => {});
    return true;
}

async function checkAndGrantRetroactiveCoins(guildId, userId, playFabId) {
    const key = `${guildId}_${userId}`;
    const userData = await getUserXP(guildId, userId);
    if (!userData || userData.level <= 0) return 0;

    const playerData = await getPlayerData(playFabId);
    const claimedLevel = parseInt(playerData.RetroactiveLevelClaimed?.Value || '0', 10);

    if (userData.level > claimedLevel) {
        const levelsDiff = userData.level - claimedLevel;
        const coinsOwed = levelsDiff * 100;

        const granted = await rewardAeroCoins(playFabId, coinsOwed);
        if (granted) {
            await new Promise((resolve) => {
                PlayFabServer.UpdateUserData({
                    PlayFabId: playFabId,
                    Data: {
                        RetroactiveLevelClaimed: String(userData.level)
                    }
                }, (err) => resolve(!err));
            });
            return coinsOwed;
        }
    }
    return 0;
}

function generateCaptchaCode(length = 6) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < length; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
}

async function grantVerifiedRoleAndWelcome(guild, member, user, linkNote = '') {
    const config = await getGuildConfig(guild.id);
    if (config.unverifiedRoleId) {
        await member.roles.remove(config.unverifiedRoleId).catch(() => {});
    }
    if (config.verifiedRoleId) {
        await member.roles.add(config.verifiedRoleId).catch(() => {});
    }

    if (config.welcomeChannelId) {
        const welcomeChan = await guild.channels.fetch(config.welcomeChannelId).catch(() => null);
        if (welcomeChan && welcomeChan.isTextBased()) {
            const welcomeEmbed = new EmbedBuilder()
                .setTitle(`🏐 Welcome to Volleyball Revengers, ${user.username}!`)
                .setDescription(`Hey ${user}! Welcome to the official server. Jump into chat, earn XP to level up, and climb the Leaderboards!`)
                .setThumbnail(user.displayAvatarURL({ dynamic: true }))
                .setColor('#00D4FF')
                .setTimestamp();

            await welcomeChan.send({ content: `🎉 Welcome ${user}!`, embeds: [welcomeEmbed] }).catch(() => {});
        }
    }

    return new EmbedBuilder()
        .setTitle('✅ Verification Complete!')
        .setDescription(`Welcome to the server, ${user}! Your **Verified** role has been added.${linkNote}`)
        .setColor('#00FF7F');
}

function generateSettingsEmbed(config, category = 'main') {
    const fmtBool = (b) => b ? '✅' : '❌';
    const embed = new EmbedBuilder().setColor('#00FF7F').setTimestamp();

    if (category === 'main') {
        embed.setTitle('⚙️ Server Settings & Configuration Hub')
             .setDescription('Select a category below using the buttons to view or modify your server setup, roles, channels, and event logging preferences.')
             .addFields(
                 { name: '🌐 General', value: `• **Prefix:** \`${config.prefix}\``, inline: true },
                 { name: '🛡️ Moderation', value: `• **Staff Role:** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : 'Not Set'}\n• **Mod Role:** ${config.modRoleId ? `<@&${config.modRoleId}>` : 'Not Set'}`, inline: true },
                 { name: '✅ Verification', value: `• **Verified:** ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'Not Set'}\n• **Channel:** ${config.verificationChannelId ? `<#${config.verificationChannelId}>` : 'Not Set'}`, inline: true }
             );
   } else if (category === 'roles') {
        embed.setTitle('🛡️ Roles Configuration')
             .setDescription('Select a role from the dropdown menu below to assign or update it.')
             .addFields(
                 { name: 'Current Roles', value: `• **Verified Role:** ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'Not Set'}\n• **Unverified Role:** ${config.unverifiedRoleId ? `<@&${config.unverifiedRoleId}>` : 'Not Set'}\n• **Staff Role:** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : 'Not Set'}\n• **Moderation Role:** ${config.modRoleId ? `<@&${config.modRoleId}>` : 'Not Set'}\n• **On-Break Role:** ${config.onBreakRoleId ? `<@&${config.onBreakRoleId}>` : 'Not Set'}`, inline: false }
             );
    } else if (category === 'channels') {
        embed.setTitle('📺 Channels Configuration')
             .setDescription('Select a channel from the dropdown menu below to assign or update it.')
             .addFields(
                 { name: 'Current Channels', value: `• **Verification:** ${config.verificationChannelId ? `<#${config.verificationChannelId}>` : 'Not Set'}\n• **Welcome:** ${config.welcomeChannelId ? `<#${config.welcomeChannelId}>` : 'Not Set'}\n• **Levels:** ${config.levelsChannelId ? `<#${config.levelsChannelId}>` : 'Not Set'}\n• **Reports:** ${config.reportsChannelId ? `<#${config.reportsChannelId}>` : 'Not Set'}\n• **Staff Breaks:** ${config.staffBreaksChannelId ? `<#${config.staffBreaksChannelId}>` : 'Not Set'}\n• **Logs:** ${config.logsChannelId ? `<#${config.logsChannelId}>` : 'Not Set'}\n• **Logins/Logouts:** ${config.loginsLogoutsChannelId ? `<#${config.loginsLogoutsChannelId}>` : 'Not Set'}`, inline: false }
             );
    } else if (category === 'member_logs') {
        embed.setTitle('📥 Member Event Logs')
             .addFields(
                 { name: 'Toggles', value: `Kicked: ${fmtBool(config.logSettings.memberKicked)} | Banned: ${fmtBool(config.logSettings.memberBanned)} | Timed Out: ${fmtBool(config.logSettings.memberTimedOut)}\nJoined: ${fmtBool(config.logSettings.memberJoined)} | Left: ${fmtBool(config.logSettings.memberLeft)}\nRoles Added: ${fmtBool(config.logSettings.memberRolesAdded)} | Roles Updated: ${fmtBool(config.logSettings.memberRolesUpdated)} | Roles Removed: ${fmtBool(config.logSettings.memberRolesRemoved)}`, inline: false }
             );
    } else if (category === 'ingame_logs') {
        embed.setTitle('🎮 In-Game Event Logs')
             .addFields(
                 { name: 'Toggles', value: `Player Banned: ${fmtBool(config.logSettings.playerBanned)} | Player Kicked: ${fmtBool(config.logSettings.playerKicked)} | VC Banned: ${fmtBool(config.logSettings.playerVcBanned)}\nLogged In: ${fmtBool(config.logSettings.playerLoggedIn)} | Logged Off: ${fmtBool(config.logSettings.playerLoggedOff)}`, inline: false }
             );
    } else if (category === 'server_logs') {
        embed.setTitle('🛠️ Server Event Logs')
             .addFields(
                 { name: 'Toggles', value: `Msg Deleted: ${fmtBool(config.logSettings.msgDeleted)} | Msg Edited: ${fmtBool(config.logSettings.msgEdited)} | Bulk Deleted: ${fmtBool(config.logSettings.msgBulkDeleted)}\nCommand Used: ${fmtBool(config.logSettings.commandUsed)} | Channel Name: ${fmtBool(config.logSettings.channelNameUpdated)} | Channel Perms: ${fmtBool(config.logSettings.channelPermsUpdated)}\nChannel Created: ${fmtBool(config.logSettings.channelCreated)} | Channel Deleted: ${fmtBool(config.logSettings.channelDeleted)}\nRole Added: ${fmtBool(config.logSettings.roleAdded)} | Role Deleted: ${fmtBool(config.logSettings.roleDeleted)} | Role Perms: ${fmtBool(config.logSettings.rolePermsUpdated)}\nRole Color: ${fmtBool(config.logSettings.roleColorUpdated)} | Role Name: ${fmtBool(config.logSettings.roleNameUpdated)}\nInvite Created: ${fmtBool(config.logSettings.inviteCreated)} | Invite Deleted: ${fmtBool(config.logSettings.inviteDeleted)} | Invite Used: ${fmtBool(config.logSettings.inviteUsed)}\nEmoji Created: ${fmtBool(config.logSettings.emojiCreated)} | Emoji Deleted: ${fmtBool(config.logSettings.emojiDeleted)} | Emoji Name: ${fmtBool(config.logSettings.emojiNameUpdated)}`, inline: false }
             );
    }
    return embed;
}

function generateSettingsActionRows() {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('settings_cat_main').setLabel('Hub').setStyle(ButtonStyle.Primary).setEmoji('🏠'),
            new ButtonBuilder().setCustomId('settings_cat_member_logs').setLabel('Member Logs').setStyle(ButtonStyle.Secondary).setEmoji('📥'),
            new ButtonBuilder().setCustomId('settings_cat_ingame_logs').setLabel('In-Game Logs').setStyle(ButtonStyle.Secondary).setEmoji('🎮'),
            new ButtonBuilder().setCustomId('settings_cat_server_logs').setLabel('Server Logs').setStyle(ButtonStyle.Secondary).setEmoji('🛠️')
        ),
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('settings_nav_select')
                .setPlaceholder('📂 Jump to configuration category...')
                .addOptions([
                    { label: 'Roles Configuration', value: 'roles', description: 'Configure verified, staff, and moderation roles', emoji: '🛡️' },
                    { label: 'Channels Configuration', value: 'channels', description: 'Configure verification, welcome, and log channels', emoji: '📺' }
                ])
        )
    ];
}

function generateRoleSelectRow() {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('settings_target_role_type')
            .setPlaceholder('1️⃣ Choose which role to configure first...')
            .addOptions([
                { label: 'Verified Role', value: 'verified', emoji: '✅' },
                { label: 'Unverified Role', value: 'unverified', emoji: '❌' },
                { label: 'Staff Role', value: 'staff', emoji: '🛡️' },
                { label: 'Moderation Role', value: 'mod', emoji: '⚔️' },
                { label: 'On-Break Role', value: 'break', emoji: '🏖️' }
            ])
    );
}

function generateChannelSelectRow() {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('settings_target_channel_type')
            .setPlaceholder('1️⃣ Choose which channel to configure first...')
            .addOptions([
                { label: 'Verification Channel', value: 'verification', emoji: '📥' },
                { label: 'Welcome Channel', value: 'welcome', emoji: '🎉' },
                { label: 'Levels Channel', value: 'levels', emoji: '⭐' },
                { label: 'Reports Channel', value: 'reports', emoji: '🚨' },
                { label: 'Staff Breaks Channel', value: 'breaks', emoji: '🏖️' },
                { label: 'General Logs Channel', value: 'logs', emoji: '📋' },
                { label: 'Logins/Logouts Channel', value: 'logins', emoji: '🎮' }
            ])
    );
}

async function checkPermission(interaction, requiredType) {
    if (!interaction.guild || !interaction.member) return false;

    const config = await getGuildConfig(interaction.guild.id);
    const member = interaction.member;

    if (interaction.guild.ownerId === member.id) return true;

    if (requiredType === 'owner') {
        return interaction.guild.ownerId === member.id;
    }

    if (requiredType === 'mod') {
        if (member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.BanMembers)) return true;
        if (config.modRoleId && member.roles.cache.has(config.modRoleId)) return true;
        return false;
    }

    if (requiredType === 'staff') {
        if (member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ModerateMembers)) return true;
        if (config.staffRoleId && member.roles.cache.has(config.staffRoleId)) return true;
        if (config.modRoleId && member.roles.cache.has(config.modRoleId)) return true;
        return false;
    }

    if (requiredType === 'verified') {
        if (!config.verifiedRoleId) return true;
        return member.roles.cache.has(config.verifiedRoleId);
    }

    return false;
}

async function enforceAccountLink(interaction, targetUser = null) {
    const userToVerify = targetUser || interaction.user;
    const isSelf = userToVerify.id === interaction.user.id;
    
    const { user, reason, playFabId } = await getPlayFabUserByDiscordId(userToVerify.id);

    if (!user) {
        let title = '⚠️ Account Not Linked';
        let description = isSelf 
            ? 'You have not linked your Discord account yet! Use `/link <code>` with your in-game code.' 
            : `**${userToVerify.username}** has not linked their Discord account yet.`;

        if (reason === 'ACCOUNT_NOT_FOUND') {
            title = '❓ Account Not Found';
            description = `Linked PlayFab ID \`${playFabId}\` could not be retrieved.`;
        }

        const responseEmbed = new EmbedBuilder()
            .setTitle(title)
            .setDescription(description)
            .setColor('#FF4B4B')
            .setFooter({ text: 'Volleyball Revengers • Assistant Coach' });

        await interaction.editReply({ embeds: [responseEmbed] }).catch(() => {});
        return null;
    }

    return user;
}

process.on('unhandledRejection', error => console.error('[Unhandled Rejection]:', error));
process.on('uncaughtException', error => console.error('[Uncaught Exception]:', error));

client.on('messageCreate', async message => {
    if (message.author.bot || !message.guild) return;

    const guildId = message.guild.id;
    const userId = message.author.id;
    const key = `${guildId}_${userId}`;

    let currentCount = (userMessageCount.get(key) || 0) + 1;

    if (currentCount >= 3) {
        userMessageCount.set(key, 0);

        let userData = await getUserXP(guildId, userId);
        const gainedXP = Math.floor(Math.random() * 11) + 15;
        userData.xp += gainedXP;

        const requiredXP = getXPForLevel(userData.level);

        if (userData.xp >= requiredXP) {
    userData.level += 1;
    userData.xp = 0;

    const config = await getGuildConfig(guildId);
    const { user: pfUser } = await getPlayFabUserByDiscordId(userId);

    let rewardNote = '';
    if (pfUser) {
        const granted = await rewardAeroCoins(pfUser.PlayFabId, 100);
        if (granted) rewardNote += '\n💰 **+100 Aero-Coins (AC)** added to your VBR PlayFab account!';
    }

    const milestoneNotes = await applyLevelMilestoneRewards(message.member, guildId, userId, userData, pfUser);
    if (milestoneNotes.length > 0) {
        rewardNote += `\n${milestoneNotes.join('\n')}`;
    }

    if (config.levelsChannelId) {
        const levelsChan = await message.guild.channels.fetch(config.levelsChannelId).catch(() => null);
        if (levelsChan && levelsChan.isTextBased()) {
            const levelUpEmbed = new EmbedBuilder()
                .setTitle('🎉 LEVEL UP!')
                .setDescription(`Congratulations ${message.author}! You reached **Level ${userData.level}**!${rewardNote}`)
                .setColor('#00FF7F')
                .setThumbnail(message.author.displayAvatarURL({ dynamic: true }))
                .setFooter({ text: 'Volleyball Revengers • Leveling System' });

            await levelsChan.send({ content: `${message.author}`, embeds: [levelUpEmbed] }).catch(() => {});
        }
    }
} else {
    await saveUserXP(guildId, userId, userData);
    } else {
        userMessageCount.set(key, currentCount);
    }
    
    const config = await getGuildConfig(guildId);
    const prefix = config.prefix || '!';

    if (!message.content.startsWith(prefix)) return;

    const args = message.content.slice(prefix.length).trim().split(/ +/);
    const commandName = args.shift().toLowerCase();

    if (commandName === 'help' || commandName === 'info') {
        const helpEmbed = new EmbedBuilder()
            .setTitle('🏐 VBR Assistant Coach • Commands Menu')
            .setDescription(`Current prefix: \`${prefix}\` (Change using \`/setup\`)\nUse slash commands (\`/\`) or prefix commands (\`${prefix}\`).`)
            .addFields(
                { name: '👥 Player Commands', value: '`/about`, `/info`, `/level`, `/leaderboard`, `/rewards`, `/account`, `/club`, `/party`, `/friends`, `/is-linked`, `/check-status`, `/online-players`, `/report`' },
                { name: '🛡️ Staff & Moderation', value: '`/ban`, `/ban-player`, `/timeout`, `/mute-player`, `/kick`, `/lookup`, `/staff-break`' },
                { name: '⚙️ Server Management', value: '`/setup`, `/log-settings`, `/msg`' }
            )
            .setColor('#1E90D8');

        await message.reply({ embeds: [helpEmbed] }).catch(() => {});
    }
});
    
client.once('clientReady', () => {
    console.log(`🤖 VBR Assistant Coach online as ${client.user.tag}!`);
});

client.on('guildMemberAdd', async member => {
    const config = await getGuildConfig(member.guild.id);
    
    if (config.unverifiedRoleId) {
        await member.roles.add(config.unverifiedRoleId).catch(err => console.error('[Role Add Error]:', err));
    }

    if (config.verificationChannelId) {
        const channel = await member.guild.channels.fetch(config.verificationChannelId).catch(() => null);
        if (channel && channel.isTextBased()) {
            const verifyEmbed = new EmbedBuilder()
                .setTitle('🏐 Welcome to Volleyball Revengers!')
                .setDescription(`Welcome ${member}! Please click the **Verify Account** button below to complete server verification and optional Meta/PlayFab account linking.`)
                .setColor('#00D4FF')
                .setFooter({ text: 'Volleyball Revengers • Verification System' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('verify_member_btn')
                    .setLabel('Verify Account')
                    .setStyle(ButtonStyle.Success)
                    .setEmoji('✅')
            );

            await channel.send({ content: `${member}`, embeds: [verifyEmbed], components: [row] }).catch(() => {});
        }
    }

    const logEmbed = new EmbedBuilder()
        .setTitle('📥 Member Joined')
        .setDescription(`${member.user.tag} (\`${member.id}\`) joined the server.`)
        .setColor('#00FF7F')
        .setTimestamp();
    await sendGuildLog(member.guild, 'member', logEmbed);
});

client.on('guildMemberRemove', async member => {
    const logEmbed = new EmbedBuilder()
        .setTitle('📤 Member Left')
        .setDescription(`${member.user.tag} (\`${member.id}\`) left the server.`)
        .setColor('#FF4B4B')
        .setTimestamp();
    await sendGuildLog(member.guild, 'member', logEmbed);
});

client.on('interactionCreate', async interaction => {
    const config = await getGuildConfig(interaction.guild?.id || '');

    if (interaction.isButton() && interaction.customId === 'verify_member_btn') {
    const code = generateCaptchaCode(6);
    pendingCaptchas.set(interaction.user.id, {
        code,
        expiresAt: Date.now() + 5 * 60 * 1000
    });

    const modal = new ModalBuilder()
        .setCustomId('verification_captcha_modal')
        .setTitle('Step 1/2: CAPTCHA Verification');

    const captchaInput = new TextInputBuilder()
        .setCustomId('captcha_input')
        .setLabel(`Type this code exactly: ${code}`)
        .setStyle(TextInputStyle.Short)
        .setPlaceholder(code)
        .setRequired(true)
        .setMaxLength(8);

    modal.addComponents(new ActionRowBuilder().addComponents(captchaInput));
    await interaction.showModal(modal);
    return;
}

if (interaction.isModalSubmit() && interaction.customId === 'verification_captcha_modal') {
    await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
    const entry = pendingCaptchas.get(interaction.user.id);
    const typed = interaction.fields.getTextInputValue('captcha_input').trim().toUpperCase();

    if (!entry || Date.now() > entry.expiresAt) {
        pendingCaptchas.delete(interaction.user.id);
        return await interaction.editReply({ content: '⏰ Your CAPTCHA expired. Click **Verify Account** to try again.' });
    }

    if (typed !== entry.code) {
        return await interaction.editReply({ content: `❌ Incorrect CAPTCHA (\`${typed}\`). Click **Verify Account** to try again.` });
    }

    pendingCaptchas.delete(interaction.user.id);

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('verify_link_meta_btn')
            .setLabel('Link with Meta')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('🥽'),
        new ButtonBuilder()
            .setCustomId('verify_skip_link_btn')
            .setLabel('Skip Linking')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('⏭️')
    );

    return await interaction.editReply({
        embeds: [
            new EmbedBuilder()
                .setTitle('✅ CAPTCHA Passed — Step 2/2')
                .setDescription('Choose whether to **link your Meta account** now or **skip this step** to receive your **Verified** role immediately.')
                .setColor('#00D4FF')
        ],
        components: [row]
    });
}

if (interaction.isButton() && interaction.customId === 'verify_link_meta_btn') {
    if (!process.env.META_APP_ID || !process.env.META_REDIRECT_URI) {
        return await interaction.reply({
            content: '❌ Meta OAuth is not configured (`META_APP_ID` / `META_REDIRECT_URI` missing). Click **Skip Linking** to finish verification.',
            flags: [MessageFlags.Ephemeral]
        });
    }

    const state = `${interaction.user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const entry = {
        discordId: interaction.user.id,
        discordUsername: interaction.user.username,
        guildId: interaction.guild.id,
        channelId: interaction.channelId,
        expiresAt: Date.now() + 10 * 60 * 1000
    };
    pendingMetaAuthStates.set(state, entry);
    pendingMetaAuthByDiscord.set(interaction.user.id, entry);

    const authUrl = buildMetaAuthUrl(state);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Sign in with Meta').setStyle(ButtonStyle.Link).setURL(authUrl),
        new ButtonBuilder().setCustomId('verify_skip_link_btn').setLabel('Skip Linking').setStyle(ButtonStyle.Secondary)
    );

    return await interaction.update({
        embeds: [
            new EmbedBuilder()
                .setTitle('🥽 Link Your Meta Account')
                .setDescription('Click **Sign in with Meta** below. Once linked, your **Verified** role will be added automatically—or click **Skip Linking** to finish now.')
                .setColor('#5865F2')
        ],
        components: [row]
    });
}

if (interaction.isButton() && interaction.customId === 'verify_skip_link_btn') {
    await interaction.deferUpdate();
    const successEmbed = await grantVerifiedRoleAndWelcome(
        interaction.guild,
        interaction.member,
        interaction.user,
        '\n💡 *Account linking skipped. You can link anytime using `/link`.*'
    );
    return await interaction.editReply({ embeds: [successEmbed], components: [] });
}

    if (interaction.isStringSelectMenu() && interaction.customId === 'link_method_select') {
        const method = interaction.values[0];

        if (method === 'meta') {
            if (!process.env.META_APP_ID || !process.env.META_REDIRECT_URI) {
                return await interaction.reply({
                    content: '❌ Meta OAuth is not configured (`META_APP_ID` / `META_REDIRECT_URI` missing).',
                    flags: [MessageFlags.Ephemeral]
                });
            }

            const state = `${interaction.user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            pendingMetaAuthStates.set(state, {
                discordId: interaction.user.id,
                discordUsername: interaction.user.username,
                guildId: interaction.guild.id,
                channelId: interaction.channelId,
                expiresAt: Date.now() + 10 * 60 * 1000
            });
            
            const entry = {
                discordId: interaction.user.id,
                discordUsername: interaction.user.username,
                guildId: interaction.guild.id,
                channelId: interaction.channelId,
                expiresAt: Date.now() + 10 * 60 * 1000
            };
            pendingMetaAuthStates.set(state, entry);
            pendingMetaAuthByDiscord.set(interaction.user.id, entry);

            const authUrl = buildMetaAuthUrl(state);
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setLabel('Sign in with Meta').setStyle(ButtonStyle.Link).setURL(authUrl)
            );

            return await interaction.update({
                content: '🔐 Sign in with your Meta account using the button below. Once authorized, I will look up `Meta_<MetaId>` and DM you the result.',
                components: [row]
            });
        }

        if (method === 'code') {
            const modal = new ModalBuilder()
                .setCustomId('link_code_modal')
                .setTitle('Link with 6-Digit Code');

            const codeInput = new TextInputBuilder()
                .setCustomId('link_code_input')
                .setLabel('In-Game 6-Digit Code')
                .setStyle(TextInputStyle.Short)
                .setPlaceholder('e.g. 294-617')
                .setRequired(true);

            modal.addComponents(new ActionRowBuilder().addComponents(codeInput));
            return await interaction.showModal(modal);
        }
    }

    if (interaction.isModalSubmit() && interaction.customId === 'link_code_modal') {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const rawCode = interaction.fields.getTextInputValue('link_code_input').trim();
        const cleanCode = rawCode.replace(/\D/g, '');

        if (cleanCode.length !== 6) {
            console.warn(`[Link Code Invalid Format] user=${interaction.user.id} input="${rawCode}"`);
            return await interaction.editReply({
                content: `❌ Invalid code format (\`${rawCode}\`). Enter a 6-digit code (e.g. \`294-617\`).`
            });
        }

        const result = await executeCloudScript('LinkDiscord', {
            Code: cleanCode,
            DiscordUserId: String(interaction.user.id),
            DiscordUsername: String(interaction.user.username)
        });

        if (!result?.success || !result?.linkedPlayerId) {
            const reason = result?.message || result?.error || 'Code is invalid, expired, or CloudScript failed.';
            console.error(`[Link Code Failed] user=${interaction.user.id} code=${cleanCode}:`, reason);
            return await interaction.editReply({
                embeds: [
                    new EmbedBuilder()
                        .setTitle('❌ Link Failed')
                        .setDescription(`Could not link code \`${cleanCode}\`.\n**Log:** \`${reason}\``)
                        .setColor('#FF4B4B')
                ]
            });
        }

        const embed = await finalizeDiscordLink(interaction.guild, interaction.member, interaction.user, result.linkedPlayerId, 'In-Game Code');
        return await interaction.editReply({ embeds: [embed] });
    }
    
    if (interaction.isStringSelectMenu() && interaction.customId === 'settings_nav_select') {
        const selectedCat = interaction.values[0];
        const dashboardConfig = await getGuildConfig(interaction.guild.id);
        const embed = generateSettingsEmbed(dashboardConfig, selectedCat);
        const rows = generateSettingsActionRows();

        if (selectedCat === 'roles') {
            rows.push(generateRoleSelectRow());
        } else if (selectedCat === 'channels') {
            rows.push(generateChannelSelectRow());
        }

        await interaction.update({ embeds: [embed], components: rows }).catch(() => {});
        return;
    }
    
    if (interaction.isStringSelectMenu() && interaction.customId === 'settings_target_role_type') {
        const roleType = interaction.values[0];
        const rolePickerRow = new ActionRowBuilder().addComponents(
            new RoleSelectMenuBuilder()
                .setCustomId(`save_role_picker_${roleType}`)
                .setPlaceholder(`2️⃣ Select the Discord role for [${roleType.toUpperCase()}]...`)
                .setMinValues(1)
                .setMaxValues(1)
        );

        await interaction.update({ content: `🛡️ Now pick the role for **${roleType}** from the dropdown below:`, components: [rolePickerRow], embeds: [] }).catch(() => {});
        return;
    }
    
    if (interaction.isStringSelectMenu() && interaction.customId === 'settings_target_channel_type') {
        const channelType = interaction.values[0];
        const channelPickerRow = new ActionRowBuilder().addComponents(
            new ChannelSelectMenuBuilder()
                .setCustomId(`save_channel_picker_${channelType}`)
                .setPlaceholder(`2️⃣ Select the channel for [${channelType.toUpperCase()}]...`)
                .setMinValues(1)
                .setMaxValues(1)
                .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
        );

        await interaction.update({ content: `📺 Now pick the channel for **${channelType}** from the dropdown below:`, components: [channelPickerRow], embeds: [] }).catch(() => {});
        return;
    }
    
    if (interaction.isRoleSelectMenu() && interaction.customId.startsWith('save_role_picker_')) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const roleType = interaction.customId.replace('save_role_picker_', '');
        const roleId = interaction.values[0];

        const settingsConfig = await getGuildConfig(interaction.guild.id);
        if (roleType === 'verified') settingsConfig.verifiedRoleId = roleId;
        else if (roleType === 'unverified') settingsConfig.unverifiedRoleId = roleId;
        else if (roleType === 'staff') settingsConfig.staffRoleId = roleId;
        else if (roleType === 'mod') settingsConfig.modRoleId = roleId;
        else if (roleType === 'break') settingsConfig.onBreakRoleId = roleId;

        await saveGuildConfig(interaction.guild.id, settingsConfig);
        return await interaction.editReply({ content: `✅ Successfully assigned role <@&${roleId}> to **${roleType}**!` });
    }
    
    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('save_channel_picker_')) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const channelType = interaction.customId.replace('save_channel_picker_', '');
        const channelId = interaction.values[0];

        const settingsConfig = await getGuildConfig(interaction.guild.id);
        if (channelType === 'verification') settingsConfig.verificationChannelId = channelId;
        else if (channelType === 'welcome') settingsConfig.welcomeChannelId = channelId;
        else if (channelType === 'levels') settingsConfig.levelsChannelId = channelId;
        else if (channelType === 'reports') settingsConfig.reportsChannelId = channelId;
        else if (channelType === 'breaks') settingsConfig.staffBreaksChannelId = channelId;
        else if (channelType === 'logs') settingsConfig.logsChannelId = channelId;
        else if (channelType === 'logins') settingsConfig.loginsLogoutsChannelId = channelId;

        await saveGuildConfig(interaction.guild.id, settingsConfig);
        return await interaction.editReply({ content: `✅ Successfully assigned channel <#${channelId}> to **${channelType}**!` });
    }
    
    if (interaction.isModalSubmit()) {
        if (interaction.customId.startsWith('save_role_modal_')) {
            await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
            const roleId = interaction.customId.replace('save_role_modal_', '');
            const typeKey = interaction.fields.getTextInputValue('role_type_key').trim().toLowerCase();

            const settingsConfig = await getGuildConfig(interaction.guild.id);
            if (typeKey.includes('verify')) settingsConfig.verifiedRoleId = roleId;
            else if (typeKey.includes('unverify')) settingsConfig.unverifiedRoleId = roleId;
            else if (typeKey.includes('staff')) settingsConfig.staffRoleId = roleId;
            else if (typeKey.includes('mod')) settingsConfig.modRoleId = roleId;
            else if (typeKey.includes('break')) settingsConfig.onBreakRoleId = roleId;

            await saveGuildConfig(interaction.guild.id, settingsConfig);
            return await interaction.editReply({ content: `✅ Successfully assigned selected role to **${typeKey}**!` });
        }

        if (interaction.customId.startsWith('save_channel_modal_')) {
            await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
            const channelId = interaction.customId.replace('save_channel_modal_', '');
            const typeKey = interaction.fields.getTextInputValue('channel_type_key').trim().toLowerCase();

            const settingsConfig = await getGuildConfig(interaction.guild.id);
            if (typeKey.includes('verify')) settingsConfig.verificationChannelId = channelId;
            else if (typeKey.includes('welcome')) settingsConfig.welcomeChannelId = channelId;
            else if (typeKey.includes('level')) settingsConfig.levelsChannelId = channelId;
            else if (typeKey.includes('report')) settingsConfig.reportsChannelId = channelId;
            else if (typeKey.includes('break')) settingsConfig.staffBreaksChannelId = channelId;
            else if (typeKey.includes('logins') || typeKey.includes('login')) settingsConfig.loginsLogoutsChannelId = channelId;
            else if (typeKey.includes('log')) settingsConfig.logsChannelId = channelId;

            await saveGuildConfig(interaction.guild.id, settingsConfig);
            return await interaction.editReply({ content: `✅ Successfully assigned selected channel to **${typeKey}**!` });
        }
    }
    
    if (!interaction.isChatInputCommand()) return;
    await interaction.deferReply({ flags: [MessageFlags.Ephemeral] }).catch(() => {});

    const { commandName } = interaction;
    
    try {
        if (commandName === 'about') {
            if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const aboutEmbed = new EmbedBuilder()
                .setTitle('🏐 About Volleyball Revengers')
                .setDescription('**Volleyball Revengers** is an immersive VR Volleyball title developed in Unity.\n\n⚠️ **Development Status Update:** Currently, active game feature updates are on pause to allow @lizardyness to focus on advancing **3D Modeling & Animation** skills. Development will resume stronger soon!')
                .setColor('#FF9900')

            return await interaction.editReply({ embeds: [aboutEmbed] });
        }

        else if (commandName === 'info') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const infoEmbed = new EmbedBuilder()
                .setTitle('🏐 VBR Assistant Coach • Slash Command Directory')
                .setDescription(`The server prefix is set to \`${config.prefix}\`. Below is the complete catalog of commands:`)
                .addFields(
                    { name: '👥 Public & Levels', value: '• `/about` — Game overview\n• `/info` — Slash directory\n• `/level` — Check server rank card\n• `/leaderboard` — View Top 10 leaderboards\n• `/rewards` — Locker Room perks\n• `/link <code>` — Link Discord to PlayFab' },
                    { name: '🎉 Social & Competitive', value: '• `/club` — Club hub & invites\n• `/party` — Party hub & invites\n• `/friends` — Friend requests & roster\n• `/online-players` — Live online counter' },
                )
                .setColor('#00D4FF');

            return await interaction.editReply({ embeds: [infoEmbed] });
        }
        
        else if (commandName === 'website') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            return await interaction.editReply({ content: '🌐 **Official VBR Website:** https://fpzard-eng.github.io/Volleyball-Revengers/home' });
        }

         else if (commandName === 'level') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const guildId = interaction.guild.id;
            const userId = interaction.user.id;
            const data = await getUserXP(guildId, userId);
            const neededXP = getXPForLevel(data.level);

            const serverEntries = [];
            userXPCache.forEach((val, k) => {
                const [gId, uId] = k.split('_');
                if (gId === guildId) {
                    serverEntries.push({ userId: uId, ...val });
                }
            });

            serverEntries.sort((a, b) => b.level !== a.level ? b.level - a.level : b.xp - a.xp);
            const userRankPos = serverEntries.findIndex(e => e.userId === userId);
            const formattedRank = userRankPos !== -1 ? `#${userRankPos + 1}` : 'Unranked';

            const levelCardEmbed = new EmbedBuilder()
                .setTitle(`🎴 Profile Card: ${interaction.user.username}`)
                .setColor('#00D4FF')
                .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '👤 Username', value: `**${interaction.user.username}**`, inline: true },
                    { name: '🏅 Server Rank', value: `\`${formattedRank}\``, inline: true },
                    { name: '⭐ Level', value: `\`Level ${data.level}\``, inline: true },
                    { name: '✨ Experience (XP)', value: `\`${data.xp} / ${neededXP} XP\``, inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Player Level System' });

            return await interaction.editReply({ embeds: [levelCardEmbed] });
        }

        else if (commandName === 'leaderboard') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const boardType = interaction.options.getString('type');
            let leaderboardText = "";

            if (boardType === 'Level') {
                const serverEntries = [];
                userXPCache.forEach((val, k) => {
                    const [gId, uId] = k.split('_');
                    if (gId === interaction.guild.id) {
                        serverEntries.push({ userId: uId, ...val });
                    }
                });

                serverEntries.sort((a, b) => b.level !== a.level ? b.level - a.level : b.xp - a.xp);
                const top10 = serverEntries.slice(0, 10);

                if (top10.length === 0) {
                    leaderboardText = "*No level data recorded yet. Start chatting in the server!*";
                } else {
                    top10.forEach((e, idx) => {
                        const crown = idx === 0 ? "👑 **#1 (In-Game XP Boost)** " : `**#${idx + 1}** `;
                        leaderboardText += `${crown}<@${e.userId}> — Level${e.level} (\`${e.xp} XP\`)\n`;
                    });
                }
            } else {
                const entries = await fetchPlayFabLeaderboard(boardType);

                if (entries.length === 0) {
                    leaderboardText = `*No records found for ${boardType} leaderboard.*`;
                } else {
                    entries.forEach((entry, idx) => {
                        const crown = idx === 0 ? "👑 **#1** " : `**#${idx + 1}** `;
                        const displayName = entry.DisplayName || entry.PlayFabId;
                        leaderboardText += `${crown}**${displayName}** — \`${entry.StatValue}\` ${boardType}\n`;
                    });
                }
            }

            const lbEmbed = new EmbedBuilder()
                .setTitle(`🏆 Top 10 Leaderboard: ${boardType}`)
                .setDescription(leaderboardText)
                .setColor('#FFD700')
                .setFooter({ text: 'Volleyball Revengers • Official Leaderboards' });

            return await interaction.editReply({ embeds: [lbEmbed] });
        }

        else if (commandName === 'rewards') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const rewardsEmbed = new EmbedBuilder()
                .setTitle('🏆 Locker Room | Official Level Rewards')
                .setDescription(
                    '**Level 10 Perks:** None. You just look cool!\n\n' +
                    '**Level 20 Perks:** Grants Image & Reaction permissions.\n\n' +
                    '**Level 30 Perks:** Grants a greater chance of being selected to become a part of the Support Team. Support Team members have a chance of being promoted to moderator.\n\n' +
                    '**Level 40 Perks:** Grants a greater chance of being selected to become a part of the Testing Squad.\n\n' +
                    '**Level 50 Perks:** Grants a greater chance of being selected to become a part of the Moderation Team & you get 1k Aero-Coins.\n\n' +
                    '**Level 60 Perks:** *Coming Soon*\n\n' +
                    '**Level 70 Perks:** *Coming Soon*\n\n' +
                    '**Level 80 Perks:** *Coming Soon*\n\n' +
                    '**Level 90 Perks:** *Coming Soon*\n\n' +
                    '**Level 100 Perks:** *Coming Soon*'
                )
                .setColor('#1E90D8')
                .setFooter({ text: 'Volleyball Revengers • Level Rewards' });

            return await interaction.editReply({ embeds: [rewardsEmbed] });
        }

        else if (commandName === 'link') {
            if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const row = new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('link_method_select')
                    .setPlaceholder('Choose how to link your account...')
                    .addOptions([
                        { label: 'Using Meta', value: 'meta', description: 'Sign in with Meta and log in via Meta_<MetaId>', emoji: '🥽' },
                        { label: 'Using In-game Code', value: 'code', description: 'Enter the 6-digit code generated in-game', emoji: '🔢' }
                    ])
            );

            return await interaction.editReply({
                content: '🔗 Select a linking method below:',
                components: [row]
            });
        }

        else if (commandName === 'is-linked') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const isSelf = targetDiscordUser.id === interaction.user.id;

            const { user } = await getPlayFabUserByDiscordId(targetDiscordUser.id);

            const isLinkedEmbed = new EmbedBuilder().setTimestamp();

            if (user) {
                const displayName = user.TitleInfo?.DisplayName || 'Not Set';
                isLinkedEmbed
                    .setTitle('🔗 Account Linked')
                    .setColor('#00FF7F')
                    .setDescription(isSelf 
                        ? `Your Discord account is linked to PlayFab!` 
                        : `**${targetDiscordUser.username}**'s Discord account is linked to PlayFab.`)
                    .addFields(
                        { name: '👤 Discord User', value: `${targetDiscordUser}`, inline: true },
                        { name: '🎮 Display Name', value: displayName, inline: true },
                        { name: '🆔 PlayFab ID', value: `\`${user.PlayFabId}\``, inline: false }
                    )
                    .setFooter({ text: 'Volleyball Revengers • Account Verification' });
            } else {
                isLinkedEmbed
                    .setTitle('❌ Account Not Linked')
                    .setColor('#FF4B4B')
                    .setDescription(isSelf 
                        ? 'Your Discord account is not linked to PlayFab yet. Use `/link <code>` to link your account.' 
                        : `**${targetDiscordUser.username}** has not linked their Discord account yet.`)
                    .setFooter({ text: 'Volleyball Revengers • Account Verification' });
            }

            await interaction.editReply({ embeds: [isLinkedEmbed] });
        }
        
        else if (commandName === 'check-status') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target');
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const playFabId = user.PlayFabId;
            const displayName = user.TitleInfo?.DisplayName || targetDiscordUser.username;
            const userData = await getPlayerData(playFabId);
            const rawStatus = userData.PresenceStatus?.Value || 'Offline';

            let statusColor = '#E0E0E0';
            let statusEmoji = '⚪';
            let formattedStatus = 'Offline';

            if (rawStatus.toLowerCase().includes('in-game') || rawStatus.toLowerCase().includes('ingame')) {
                statusColor = '#00D4FF';
                statusEmoji = '🔵';
                formattedStatus = 'In-Game';
            } else if (rawStatus.toLowerCase() === 'online') {
                statusColor = '#00FF7F';
                statusEmoji = '🟢';
                formattedStatus = 'Online';
            }

            const statusEmbed = new EmbedBuilder()
                .setTitle(`${statusEmoji} Player Status:${displayName}`)
                .setColor(statusColor)
                .setThumbnail(targetDiscordUser.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '👤 Discord User', value: `${targetDiscordUser}`, inline: true },
                    { name: '🆔 PlayFab ID', value: `\`${playFabId}\``, inline: true },
                    { name: '📡 Status', value: `**${formattedStatus}**`, inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Status Checker' })
                .setTimestamp();

            await interaction.editReply({ embeds: [statusEmbed] });
        }
        
        else if (commandName === 'account') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const playFabId = user.PlayFabId;
            const displayName = user.TitleInfo?.DisplayName || 'Unknown Player';

            const [stats, userData] = await Promise.all([
                getPlayerStats(playFabId),
                getPlayerData(playFabId)
            ]);

            const getStat = (k) => stats[k] ?? 0;
            const getData = (k) => userData[k]?.Value ?? 'N/A';

            const accountEmbed = new EmbedBuilder()
                .setTitle(`🏐 Player Profile: ${displayName}`)
                .setColor('#1E90D8')
                .setThumbnail(targetDiscordUser.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '🆔 Account Info', value: `**Display Name:** ${displayName}\n**PlayFab ID:** \`${playFabId}\`\n**ELO:** ${getStat('PlayerElo')}`, inline: false },
                    { name: '📏 Physical Attributes', value: `**Height:** ${getStat('PlayerHeight') || getData('PlayerHeight')}\n**Reach:** ${getStat('StandingReach')}\n**Wingspan:** ${getStat('Wingspan')}`, inline: true },
                    { name: '📊 Performance', value: `**Matches:** ${getStat('MatchesPlayed')}\n**Wins:** ${getStat('Wins')}\n**MVPs:** ${getStat('MVP')}`, inline: true },
                    { name: '🎯 In-Game Actions', value: `**Kills:** ${getStat('Kills')}\n**Blocks:** ${getStat('Blocks')}\n**Assists:** ${getStat('Assists')}`, inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Player Statistics' })
                .setTimestamp();

            await interaction.editReply({ embeds: [accountEmbed] });
        }

        else if (commandName === 'club') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const userData = await getPlayerData(user.PlayFabId);
            const clubName = userData.ClubName?.Value || 'Free Agent (No Club)';
            const pendingInvites = userData.ClubInvites?.Value ? JSON.parse(userData.ClubInvites.Value) : [];

            const clubEmbed = new EmbedBuilder()
                .setTitle(`🛡️ Club Details: ${user.TitleInfo?.DisplayName || targetDiscordUser.username}`)
                .setColor('#1E90D8')
                .addFields(
                    { name: '🏷️ Current Club', value: `**${clubName}**`, inline: false },
                    { name: '📩 Pending Invites', value: pendingInvites.length > 0 ? pendingInvites.join(', ') : 'None', inline: false },
                    { name: '🌐 Management Portal', value: 'Manage invitations, view stats, and access settings at:\nhttps://fpzard-eng.github.io/Volleyball-Revengers/club', inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Club Hub' });

            await interaction.editReply({ embeds: [clubEmbed] });
        }

        else if (commandName === 'party') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const [userData, inbox] = await Promise.all([
                getPlayerData(user.PlayFabId),
                executeCloudScript("getInboxData", {}, user.PlayFabId)
            ]);

            const partyStatus = userData.ActivePartyId?.Value ? `In Party (\`${userData.ActivePartyId.Value}\`)` : 'Not in a Party';
            const partyInvites = Array.isArray(inbox) 
                ? inbox.filter(item => item.Type === 1).map(inv => `From **${inv.SenderDisplayName}** (ID: \`${inv.PayloadId}\`)`) 
                : [];

            const partyEmbed = new EmbedBuilder()
                .setTitle(`🎉 Party Hub: ${user.TitleInfo?.DisplayName || targetDiscordUser.username}`)
                .setColor('#FF007F')
                .addFields(
                    { name: '👥 Party Status', value: `**${partyStatus}**`, inline: false },
                    { name: '📩 Pending Party Invites', value: partyInvites.length > 0 ? partyInvites.join('\n') : 'None', inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Party Hub' });

            await interaction.editReply({ embeds: [partyEmbed] });
        }

        else if (commandName === 'friends') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const userData = await getPlayerData(user.PlayFabId);
            const friendList = userData.FriendList?.Value ? JSON.parse(userData.FriendList.Value) : [];
            const pendingRequests = userData.FriendRequests?.Value ? JSON.parse(userData.FriendRequests.Value) : [];

            const friendsEmbed = new EmbedBuilder()
                .setTitle(`🤝 Friends Overview: ${user.TitleInfo?.DisplayName || targetDiscordUser.username}`)
                .setColor('#00FF7F')
                .addFields(
                    { name: `👥 Friends (${friendList.length})`, value: friendList.length > 0 ? friendList.slice(0, 10).join(', ') : 'No friends added yet.', inline: false },
                    { name: '📩 Pending Requests', value: pendingRequests.length > 0 ? pendingRequests.join(', ') : 'None', inline: false },
                    { name: '🌐 Manage Friends', value: 'Add or remove friends on the dashboard:\nhttps://fpzard-eng.github.io/Volleyball-Revengers/friends', inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Social Network' });

            await interaction.editReply({ embeds: [friendsEmbed] });
        }
        
        else if (commandName === 'club-info') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const embed = new EmbedBuilder()
                .setTitle('🏐 Club System Overview')
                .setDescription('Clubs are the core competitive units in Volleyball Revengers. Build your roster, compete in regional circuits, and climb the standings toward full release.')
                .addFields(
                    { name: '👥 Roster Capacity', value: '• **Standard Roster:** 12 Players\n• **Max Roster (with Coaches):** 14 Players', inline: true },
                    { name: '🏆 Competitive Paths', value: '• Open Gym / Regional Matches\n• Qualification Play-Ins\n• National Tournament (NT)', inline: false }
                )
                .setColor('#2B2D31')
                .setFooter({ text: 'Volleyball Revengers • Club Information' });

            return await interaction.editReply({ embeds: [embed] });
        }
        
        else if (commandName === 'nt-info') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const embed = new EmbedBuilder()
                .setTitle('🏆 NATIONAL TOURNAMENT (NT)')
                .setDescription('**The Premier Championship for Volleyball Revengers**')
                .addFields(
                    { 
                        name: '🥇 QUALIFICATION ROUND', 
                        value: '>>> • **Format:** Single-Elimination Knockout (Best of 3)\n• **Entrants:** Open Entrant Pool\n• **Advancement Goal:** Top **36 Teams** reach the League Stage', 
                        inline: false
                    },
                    { name: '\u200B', value: '\u200B', inline: false },
                    { 
                        name: '🏐 LEAGUE STAGE (36 TEAMS)', 
                        value: '>>> • **Structure:** 6 Pools of 6 Teams (Round-Robin)\n• **Match Length:** Best 2-out-of-3 sets\n• **Scoring System:**\n  └ **3 pts:** 2-0 Win | **2 pts:** 2-1 Win\n  └ **1 pt:** 1-2 Loss | **0 pts:** 0-2 Loss\n• **Advancement:** Top 2 per pool (12) + Top 4 Wildcards (**16 total**)', 
                        inline: false 
                    },
                    { name: '\u200B', value: '\u200B', inline: false },
                    { 
                        name: '👑 FINALS — NT PLAYOFFS (16 TEAMS)', 
                        value: '>>> • **Format:** Single-Elimination Bracket (Random Seeding)\n• **Match Length:** Best 3-out-of-5 sets\n• **Progression:** Round of 16 ➔ Quarterfinals ➔ Semifinals\n• **Podium Matches:**\n  └ 🥉 **3rd Place Match:** Semifinal Losers\n  └ 🏆 **Grand Final:** Semifinal Winners', 
                        inline: false 
                    }
                )
                .setColor('#FFD700')
                .setFooter({ text: 'Volleyball Revengers • National Tournament Information' })
                .setTimestamp();

            return await interaction.editReply({ embeds: [embed] });
        }
        
        else if (commandName === 'online-players') {
             if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const cloudResult = await executeCloudScript("getGlobalOnlinePlayerCount");
            const count = cloudResult.success ? (cloudResult.onlineCount || 0) : 0;

            const onlineEmbed = new EmbedBuilder()
                .setTitle('🌐 Online Players')
                .setColor('#00D4FF')
                .setDescription(`There are currently **${count}** player${count === 1 ? '' : 's'} online in **Volleyball Revengers**!`)
                .setFooter({ text: 'Volleyball Revengers • Live Server Monitor' })
                .setTimestamp();

            await interaction.editReply({ embeds: [onlineEmbed] });
        }

        else if (commandName === 'ban') {
            if (!checkPermission(interaction, 'mod')) {
                return await interaction.editReply({ content: '❌ You require Moderation permissions to use this command.' });
            }

            const targetUser = interaction.options.getUser('user');
            const duration = interaction.options.getString('duration');
            const reason = interaction.options.getString('reason');

            const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
            if (member) {
                await member.ban({ reason: `[${duration}]${reason}` });
            }

            const banEmbed = new EmbedBuilder()
                .setTitle('🔨 User Banned')
                .setColor('#FF4B4B')
                .addFields(
                    { name: 'User', value: `${targetUser.tag} (\`${targetUser.id}\`)`, inline: true },
                    { name: 'Duration', value: duration, inline: true },
                    { name: 'Reason', value: reason, inline: false },
                    { name: 'Moderator', value: `${interaction.user}`, inline: true }
                );

            await sendGuildLog(interaction.guild, 'mod', );
            sendGameLog(interaction.guild, 'ban',.banEmbed)
            return await interaction.editReply({ embeds: [banEmbed] });
        }

        else if (commandName === 'ban-player') {
            if (!checkPermission(interaction, 'mod')) {
                return await interaction.editReply({ content: '❌ You require Moderation permissions to use this command.' });
            }
            
            const playerInput = interaction.options.getString('player');
            const durationHours = parseInt(interaction.options.getString('duration'), 10) || 24;
            const reason = interaction.options.getString('reason');

            let targetPlayFabId = playerInput;
            if (playerInput.startsWith('<@') && playerInput.endsWith('>')) {
                const cleanId = playerInput.replace(/[<@!>]/g, '');
                const { user } = await getPlayFabUserByDiscordId(cleanId);
                if (user) targetPlayFabId = user.PlayFabId;
            }

            const banResult = await new Promise((resolve) => {
                PlayFabServer.BanUsers({
                    Bans: [{
                        PlayFabId: targetPlayFabId,
                        DurationInHours: durationHours,
                        Reason: reason
                    }]
                }, (err, res) => {
                    if (err || !res?.data) resolve({ success: false, error: err?.errorMessage || 'Ban failed' });
                    else resolve({ success: true, banId: res.data.BanData?.[0]?.BanId });
                });
            });

            const gameBanEmbed = new EmbedBuilder()
                .setTitle(banResult.success ? '🚫 In-Game Player Banned' : '❌ Ban Failed')
                .setColor(banResult.success ? '#FF4B4B' : '#808080')
                .addFields(
                    { name: 'PlayFab ID', value: `\`${targetPlayFabId}\``, inline: true },
                    { name: 'Duration', value: `${durationHours} Hours`, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            if (banResult.success) await sendGuildLog(interaction.guild, 'mod', gameBanEmbed);
            return await interaction.editReply({ embeds: [gameBanEmbed] });
        }

        else if (commandName === 'timeout') {
            if (!checkPermission(interaction, 'staff')) {
                return await interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }

            const targetUser = interaction.options.getUser('user');
            const minutes = parseInt(interaction.options.getString('duration'), 10) || 10;
            const reason = interaction.options.getString('reason');

            const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
            if (!member) {
                return await interaction.editReply({ content: '❌ User not found in this server.' });
            }

            await member.timeout(minutes * 60 * 1000, reason);

            const timeoutEmbed = new EmbedBuilder()
                .setTitle('⏳ User Timed Out')
                .setColor('#FF9900')
                .addFields(
                    { name: 'User', value: `${targetUser.tag}`, inline: true },
                    { name: 'Duration', value: `${minutes} Minutes`, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            await sendGuildLog(interaction.guild, 'mod', timeoutEmbed);
            return await interaction.editReply({ embeds: [timeoutEmbed] });
        }

        else if (commandName === 'mute-player') {
            if (!checkPermission(interaction, 'staff')) {
                return await interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }

            const playerInput = interaction.options.getString('player');
            const duration = interaction.options.getString('duration');
            const reason = interaction.options.getString('reason');

            let targetPlayFabId = playerInput;
            if (playerInput.startsWith('<@') && playerInput.endsWith('>')) {
                const cleanId = playerInput.replace(/[<@!>]/g, '');
                const { user } = await getPlayFabUserByDiscordId(cleanId);
                if (user) targetPlayFabId = user.PlayFabId;
            }

            await executeCloudScript('blockPlayerSignal', { TargetId: targetPlayFabId });

            const muteEmbed = new EmbedBuilder()
                .setTitle('🎙️ In-Game Voice Chat Muted')
                .setColor('#FF9900')
                .addFields(
                    { name: 'Target Player', value: `\`${targetPlayFabId}\``, inline: true },
                    { name: 'Duration', value: duration, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            await sendGuildLog(interaction.guild, 'mod', muteEmbed);
            return await interaction.editReply({ embeds: [muteEmbed] });
        }

        else if (commandName === 'kick') {
           if (!checkPermission(interaction, 'staff')) {
                return await interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }
            
            const targetUser = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason');

            const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
            if (!member) {
                return await interaction.editReply({ content: '❌ User not found in this server.' });
            }

            await member.kick(reason);

            const kickEmbed = new EmbedBuilder()
                .setTitle('👢 User Kicked')
                .setColor('#FF9900')
                .addFields(
                    { name: 'User', value: `${targetUser.tag}`, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            await sendGuildLog(interaction.guild, 'mod', kickEmbed);
            return await interaction.editReply({ embeds: [kickEmbed] });
        }

        else if (commandName === 'lookup') {
            const playerInput = interaction.options.getString('player').replace(/[<@!>]/g, '');

            let pfUser = null;
            if (/^\d{17,19}$/.test(playerInput)) {
                const res = await getPlayFabUserByDiscordId(playerInput);
                pfUser = res.user;
            }

            if (!pfUser) {
                pfUser = await new Promise((resolve) => {
                    PlayFabServer.GetUserAccountInfo({ PlayFabId: playerInput }, (err, res) => {
                        if (!err && res?.data?.UserInfo) resolve(res.data.UserInfo);
                        else {
                            PlayFabServer.GetUserAccountInfo({ TitleDisplayName: playerInput }, (err2, res2) => {
                                if (!err2 && res2?.data?.UserInfo) resolve(res2.data.UserInfo);
                                else resolve(null);
                            });
                        }
                    });
                });
            }

            if (!pfUser) {
                return await interaction.editReply({ content: '❌ No matching player profile found in PlayFab.' });
            }

            const [stats, userData] = await Promise.all([
                getPlayerStats(pfUser.PlayFabId),
                getPlayerData(pfUser.PlayFabId)
            ]);

            const lookupEmbed = new EmbedBuilder()
                .setTitle(`🔍 Player Lookup: ${pfUser.TitleInfo?.DisplayName || 'Unknown'}`)
                .setColor('#00D4FF')
                .addFields(
                    { name: 'PlayFab ID', value: `\`${pfUser.PlayFabId}\``, inline: true },
                    { name: 'Created', value: `<t:${Math.floor(new Date(pfUser.Created).getTime() / 1000)}:R>`, inline: true },
                    { name: 'Linked Discord ID', value: userData.DiscordUserId?.Value ? `<@${userData.DiscordUserId.Value}> (\`${userData.DiscordUserId.Value}\`)` : '*Unlinked*', inline: false },
                    { name: 'ELO Rating', value: `${stats.PlayerElo ?? 0}`, inline: true },
                    { name: 'Total Matches', value: `${stats.MatchesPlayed ?? 0}`, inline: true }
                );

            return await interaction.editReply({ embeds: [lookupEmbed] });
        }

        else if (commandName === 'staff-break') {
            if (!checkPermission(interaction, 'staff')) {
                return await interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }

            const duration = interaction.options.getString('duration');
            const reason = interaction.options.getString('reason');

            if (config.onBreakRoleId) {
                await interaction.member.roles.add(config.onBreakRoleId).catch(() => {});
            }

            const breakEmbed = new EmbedBuilder()
                .setTitle('🏖️ Staff Member On Break')
                .setColor('#FF9900')
                .setDescription(`${interaction.user} has officially gone on break.`)
                .addFields(
                    { name: 'Duration', value: duration, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                )
                .setTimestamp();

            if (config.staffBreaksChannelId) {
                const breakChannel = await interaction.guild.channels.fetch(config.staffBreaksChannelId).catch(() => null);
                if (breakChannel && breakChannel.isTextBased()) {
                    await breakChannel.send({ embeds: [breakEmbed] });
                }
            }

            return await interaction.editReply({ content: '✅ Your break status has been logged and role applied.' });
        }
            
       else if (commandName === 'settings') {
            if (!checkPermission(interaction, 'owner')) {
                return await interaction.editReply({ content: '❌ Only the Server Owner can manage server settings.' });
            }

            const settingsConfig = await getGuildConfig(interaction.guild.id);
            const embed = generateSettingsEmbed(settingsConfig, 'main');
            const rows = generateSettingsActionRows();

            return await interaction.editReply({ embeds: [embed], components: rows });
        }
            
        else if (commandName === 'report') {
            if (!checkPermission(interaction, 'verified')) {
                return await interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            
            const targetUser = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason');
            const details = interaction.options.getString('details');
            const proofAttachment = interaction.options.getAttachment('proof');

            if (targetUser.id === interaction.user.id) {
                return await interaction.editReply({ content: '❌ You cannot file a report against yourself.' });
            }

            const staffChannelId = config.reportsChannelId || process.env.DISCORD_STAFF_CHANNEL_ID;
            const modRoleId = config.modRoleId || process.env.DISCORD_MOD_ROLE_ID;

            if (!staffChannelId) {
                return await interaction.editReply({ content: '❌ Configuration error: Reports channel is not configured.' });
            }

            const staffChannel = await client.channels.fetch(staffChannelId).catch(() => null);
            if (!staffChannel || !staffChannel.isTextBased()) {
                return await interaction.editReply({ content: '❌ Unable to find or access the designated Reports Channel.' });
            }

            const reportEmbed = new EmbedBuilder()
                .setTitle('🛡️ NEW COMMUNITY REPORT')
                .setColor('#FF9900')
                .addFields(
                    { name: '👤 Reported Member', value: `${targetUser} (\`${targetUser.id}\`)`, inline: false },
                    { name: '⚠️ Violation Category', value: `\`${reason}\``, inline: true },
                    { name: '📩 Filed By', value: `${interaction.user}`, inline: true },
                    { name: '📝 Details', value: details, inline: false }
                )
                .setFooter({ text: `Volleyball Revengers • Case ID: ${interaction.id}` })
                .setTimestamp();

            if (proofAttachment?.contentType?.startsWith('image/')) {
                reportEmbed.setImage(proofAttachment.url);
            }

            const pingMention = modRoleId ? `<@&${modRoleId}>` : '**@Moderation Team**';
            await staffChannel.send({ content: `🛡️ ${pingMention} - New Report Received!`, embeds: [reportEmbed] });

            return await interaction.editReply({ content: '✅ Report successfully dispatched to moderation team.' });
        }
 
        else if (commandName === 'msg') {
            if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
                return await interaction.editReply({ content: '❌ Administrator permission required.' });
            }

            const channelOption = interaction.options.getChannel('channel');
            const messageText = interaction.options.getString('message');
            const targetChannel = interaction.guild.channels.cache.get(channelOption.id);
            if (!targetChannel || !targetChannel.isTextBased()) {
                return await interaction.editReply({ content: '❌ Selected channel is not a valid text channel.' });
            }

            try {
                await targetChannel.send(messageText);
                return await interaction.editReply({ content: `✅ Sent to ${targetChannel}!` });
            } catch (sendErr) {
                console.error(`[MSG Command Error]:`, sendErr);
                return await interaction.editReply({ content: `❌ Failed to send message to ${targetChannel}. Check bot permissions.` });
            }
        }

else {
    console.warn(
        `[Command Handler Missing] /${commandName} was registered but has no handler.`
    );

    return await interaction.editReply({
        content: `⚠️ The /${commandName} command is registered, but its functionality is not implemented in this bot version yet.`
    });
}
    } catch (cmdErr) {
        console.error(`[Command Error] ${commandName}:`, cmdErr);
        await interaction.editReply({ content: 'An unexpected error occurred while executing this command.' }).catch(() => {});
    }
});
   
client.login(process.env.DISCORD_BOT_TOKEN);
