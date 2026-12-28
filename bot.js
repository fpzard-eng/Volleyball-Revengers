require('dotenv').config();
const http = require('http');
const https = require('https');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const {
    Client,
    GatewayIntentBits,
    REST,
    Routes,
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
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

console.log('[Boot] Initializing VBR bot', {
    pid: process.pid,
    node: process.version,
    hasPlayFabTitle: Boolean(process.env.PLAYFAB_TITLE_ID),
    hasPlayFabSecret: Boolean(process.env.PLAYFAB_SECRET_KEY),
    hasDiscordToken: Boolean(process.env.DISCORD_BOT_TOKEN),
    portEnv: process.env.PORT || null,
    renderUrl: process.env.RENDER_EXTERNAL_URL || null
});

const DEFAULT_GUILD_ID = process.env.DEFAULT_GUILD_ID || '1024744333250920510';
const DEFAULT_LINK_REDIRECT = 'https://fpzard-eng.github.io/Volleyball-Revengers/link-discord?linked=meta';

const LEVEL_CARD_PALETTE = Object.freeze({
    electricBlue: '#00D4FF',
    gold: '#FFD700',
    goldBright: '#FDE047'
});

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages
    ]
});

const guildSettingsCache = new Map();
const userXPCache = new Map();
const rankCardConfigCache = new Map();
const pendingMetaAuthStates = new Map();
const pendingMetaAuthByDiscord = new Map();
const pendingCaptchas = new Map();
const pendingVerificationMessages = new Map();
const messageXpCooldowns = new Map();
const reactionXpCooldowns = new Map();
const disconnectStreakTracker = new Map();
const anticheatCooldownTracker = new Map();
const ALLOWED_GUILD_LOG_KEYS = new Set(['memberJoined', 'memberLeft']);
const GAME_LOG_EVENTS = new Set([
    'login',
    'logout',
    'ban',
    'kick',
    'vc_ban',
    'unban',
    'vc_unmute',
    'ban_updated',
    'ban_expired',
    'mute_updated',
    'mute_expired',
    'account_linked',
    'account_unlinked',
    'link_conflict',
    'disconnect_streak',
    'anticheat_flag'
]);

function normalizeHexColor(value, fallback = '#00D4FF') {
    const str = String(value || '').trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(str)) return str.toUpperCase();
    if (/^[0-9A-Fa-f]{6}$/.test(str)) return `#${str.toUpperCase()}`;
    return fallback;
}

function sanitizeHttpsImageUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'https:') return '';
        return parsed.toString();
    } catch (_) {
        return '';
    }
}

function hexToRgbaString(hex, alpha = 1) {
    const clean = normalizeHexColor(hex, '#00D4FF').slice(1);
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = Math.max(0, Math.min(1, Number(alpha)));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function buildCfsPaint(ctx, cfs, x0, y0, x1, y1, fallbackHex = '#00D4FF') {
    const c1 = normalizeHexColor(cfs?.c1, fallbackHex);
    const c2 = normalizeHexColor(cfs?.c2, '#FFD700');
    const c3 = normalizeHexColor(cfs?.c3, '#38BDF8');
    const mode = cfs?.mode || 'standard';

    if (mode === 'standard') return c1;
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    if (mode === 'holographic') {
        grad.addColorStop(0, c1);
        grad.addColorStop(0.5, c2);
        grad.addColorStop(1, c3);
        return grad;
    }
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    return grad;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

function drawFittedBackgroundImage(ctx, img, width, height, fit = 'cover', focalY = 0.5) {
    const iw = img.width || width;
    const ih = img.height || height;
    const fy = Math.max(0, Math.min(1, Number(focalY) || 0.5));

    if (fit === 'contain') {
        const scale = Math.min(width / iw, height / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        const dx = (width - dw) / 2;
        const dy = (height - dh) * fy;
        ctx.drawImage(img, dx, dy, dw, dh);
        return;
    }

    const scale = Math.max(width / iw, height / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (width - dw) / 2;
    const dy = (height - dh) * fy;
    ctx.drawImage(img, dx, dy, dw, dh);
}

function formatCompactXP(value) {
    const n = Math.max(0, Number(value) || 0);
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return n.toLocaleString();
}

async function fetchAvatarSafe(url) {
    const cleanUrl = sanitizeHttpsImageUrl(url);
    if (!cleanUrl) return null;
    try {
        return await loadImage(cleanUrl);
    } catch (err) {
        console.warn('[Canvas] Failed to load image:', cleanUrl, err?.message || err);
        return null;
    }
}

function drawBackdrop(ctx, width, height, glowColor) {
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#061121');
    bgGrad.addColorStop(0.55, '#0C203B');
    bgGrad.addColorStop(1, '#123159');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const glow = ctx.createRadialGradient(width * 0.25, height * 0.5, 20, width * 0.25, height * 0.5, width * 0.65);
    glow.addColorStop(0, glowColor);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
}

async function drawCircularAvatar(ctx, user, x, y, size, ringColor) {
    const r = size / 2;
    const cx = x + r;
    const cy = y + r;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const avatarUrl = user?.displayAvatarURL?.({ extension: 'png', size: 512 });
    const img = await fetchAvatarSafe(avatarUrl);
    if (img) {
        ctx.drawImage(img, x, y, size, size);
    } else {
        ctx.fillStyle = '#1E293B';
        ctx.fillRect(x, y, size, size);
    }
    ctx.restore();
}

async function getMemberBoosterStatus(guildId, discordId) {
    console.log('[BoosterCheck] Checking status', { guildId, discordId });
    if (!guildId || !discordId) return false;
    try {
        const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
        if (!guild) {
            console.log('[BoosterCheck] Guild not found', { guildId });
            return false;
        }
        const member = guild.members.cache.get(discordId) || await guild.members.fetch(discordId).catch(() => null);
        const isBooster = Boolean(member?.premiumSince);
        console.log('[BoosterCheck] Result', { guildId, discordId, isBooster });
        return isBooster;
    } catch (err) {
        console.error('[BoosterCheck] Error:', err);
        return false;
    }
}

function recordDisconnectAndCheckStreak(playFabId, roomName = 'global', windowMs = 10 * 60 * 1000, threshold = 3) {
    if (!playFabId) return 0;
    const key = `${playFabId}:${roomName}`;
    const now = Date.now();
    const recent = (disconnectStreakTracker.get(key) || []).filter((ts) => now - ts <= windowMs);
    recent.push(now);
    disconnectStreakTracker.set(key, recent);
    const streak = recent.length >= threshold ? recent.length : 0;
    console.log('[DisconnectStreak]', { key, count: recent.length, streak });
    return streak;
}

function shouldEmitAnticheatLog(playFabId, flagType, cooldownMs = 5 * 60 * 1000) {
    const key = `${playFabId || 'unknown'}:${flagType || 'generic'}`;
    const now = Date.now();
    const last = anticheatCooldownTracker.get(key) || 0;
    if (now - last < cooldownMs) {
        console.log('[Anticheat] Suppressed by cooldown', { key });
        return false;
    }
    anticheatCooldownTracker.set(key, now);
    console.log('[Anticheat] Emitting log', { key });
    return true;
}

const XP_CONFIG = {
    message: { min: 15, max: 40, cooldownMs: 60 * 1000 },
    reaction: { min: 25, max: 25, cooldownMs: 300 * 1000 },
    boosterMultiplier: 1.15
};

function isOnCooldown(map, key, cooldownMs) {
    const now = Date.now();
    const last = map.get(key) || 0;
    if (now - last < cooldownMs) return true;
    map.set(key, now);
    return false;
}

function rollXp(min, max, member) {
    const base = min === max
        ? min
        : Math.floor(Math.random() * (max - min + 1)) + min;
    const isBooster = Boolean(member?.premiumSince);
    const finalXp = isBooster ? Math.round(base * XP_CONFIG.boosterMultiplier) : base;
    console.log('[XP Roll]', { base, finalXp, isBooster });
    return { base, finalXp, isBooster };
}

async function getUserXP(guildId, userId) {
    const key = `${guildId}_${userId}`;
    if (userXPCache.has(key)) {
        const cached = userXPCache.get(key);
        console.log('[XP Cache Hit]', { key, level: cached.level, xp: cached.xp });
        return {
            xp: Number(cached.xp) || 0,
            level: Number(cached.level) || 0,
            pendingAeroCoins: Number(cached.pendingAeroCoins) || 0,
            claimedMilestones: Array.isArray(cached.claimedMilestones) ? cached.claimedMilestones : []
        };
    }

    console.log('[XP Fetch] Querying PlayFab', { key });
    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({
            Keys: [`LevelData_${key}`]
        }, (error, result) => {
            let data = { xp: 0, level: 0, pendingAeroCoins: 0, claimedMilestones: [] };
            if (error) {
                console.error('[XP Fetch Error]:', error);
            } else if (result?.data?.Data?.[`LevelData_${key}`]) {
                try {
                    const parsed = JSON.parse(result.data.Data[`LevelData_${key}`]);
                    data = {
                        xp: Number(parsed.xp) || 0,
                        level: Number(parsed.level) || 0,
                        pendingAeroCoins: Number(parsed.pendingAeroCoins) || 0,
                        claimedMilestones: Array.isArray(parsed.claimedMilestones) ? parsed.claimedMilestones : []
                    };
                } catch (e) {
                    console.error('[XP Parse Error]:', e);
                }
            }
            userXPCache.set(key, data);
            console.log('[XP Fetched]', { key, level: data.level, xp: data.xp });
            resolve(data);
        });
    });
}

function getMilestoneRewardSummary(level) {
    if (level === 20) return 'Image & Reaction perk';
    if (level === 30) return 'Increased Support Team selection chance';
    if (level === 40) return 'Increased Testing Squad selection chance';
    if (level === 50) return '5,000 Aero-Coins + increased Moderation Team selection chance';
    return `Level ${level} role`;
}

async function awardXP(guild, member, user, baseMin, baseMax, sourceLabel) {
    if (!guild || !user || user.bot) return;

    const guildId = guild.id;
    const userId = user.id;
    console.log('[AwardXP] Start', { guildId, userId, sourceLabel, baseMin, baseMax });
    const { finalXp } = rollXp(baseMin, baseMax, member);

    const userData = await getUserXP(guildId, userId);
    userData.xp += finalXp;
    const requiredXP = getXPForLevel(userData.level);

    if (userData.xp >= requiredXP) {
        const previousLevel = userData.level;
        userData.level += 1;
        userData.xp = 0;
        console.log('[AwardXP] Level up!', { guildId, userId, previousLevel, newLevel: userData.level });

        const config = await getGuildConfig(guildId);
        const { user: pfUser } = await getPlayFabUserByDiscordId(userId);

        const isMilestone = userData.level > 0 && userData.level % 10 === 0 && userData.level <= 100;
        let imageLines = [];

        if (isMilestone) {
            const milestoneNotes = await applyLevelMilestoneRewards(member, guildId, userId, userData, pfUser);
            const rewardSummary = milestoneNotes.length > 0
                ? milestoneNotes.map((n) => n.replace(/\*\*/g, '')).join(' • ')
                : getMilestoneRewardSummary(userData.level);

            imageLines = [
                'Milestone-Reached!',
                `${previousLevel} - ${userData.level}`,
                `+${rewardSummary}`
            ];
        } else if (pfUser && await rewardAeroCoins(pfUser.PlayFabId, 100)) {
            imageLines = [
                'Level-Up!',
                `${previousLevel} - ${userData.level}`,
                '+100 AeroCoins'
            ];
        } else {
            userData.pendingAeroCoins = (Number(userData.pendingAeroCoins) || 0) + 100;
            imageLines = [
                'Level-Up!',
                `${previousLevel} - ${userData.level}`,
                '+100 AeroCoins (saved until linked)'
            ];
        }

        await saveUserXP(guildId, userId, userData);

        if (config.levelsChannelId) {
            const levelsChan = await guild.channels.fetch(config.levelsChannelId).catch(() => null);
            if (levelsChan && levelsChan.isTextBased()) {
                const levelUpBuffer = await renderLevelUpImage({
                    user,
                    isMilestone,
                    statusLines: imageLines
                });
                const levelUpAttachment = new AttachmentBuilder(levelUpBuffer, { name: `vbr-levelup-${userId}.png` });

                const rewardText = `${user} you reached level ${userData.level}! Keep chatting to get more levels and rewards!`;

                await levelsChan.send({
                    content: rewardText,
                    files: [levelUpAttachment]
                }).catch((err) => console.error('[AwardXP] Failed sending level-up message:', err));
            }
        }
    } else {
        await saveUserXP(guildId, userId, userData);
    }
}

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
        verificationChannelId: null,
        welcomeChannelId: null,
        levelsChannelId: null,
        logSettings: {
            memberKicked: false,
            memberBanned: false,
            memberTimedOut: false,
            memberJoined: true,
            memberLeft: true,
            memberRolesAdded: false,
            memberRolesUpdated: false,
            memberRolesRemoved: false,
            playerBanned: true,
            playerKicked: true,
            playerVcBanned: true,
            playerLoggedIn: true,
            playerLoggedOff: true,
            playerUnbanned: true,
            playerVcUnmuted: true,
            playerBanUpdated: true,
            playerBanExpired: true,
            playerMuteUpdated: true,
            playerMuteExpired: true,
            accountLinked: true,
            accountUnlinked: true,
            linkConflict: true,
            disconnectStreak: true,
            anticheatFlag: true
        }
    };
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let body = '';
        let tooLarge = false;

        req.on('data', (chunk) => {
            if (tooLarge) return;
            body += chunk.toString();
            if (Buffer.byteLength(body, 'utf8') > maxBytes) {
                tooLarge = true;
                console.warn('[HTTP] Request body exceeded maxBytes', { url: req.url, maxBytes });
                req.destroy();
                reject(new Error('Request body too large.'));
            }
        });

        req.on('end', () => {
            if (tooLarge) return;
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch (err) {
                console.error('[HTTP] JSON parse error:', { url: req.url, err: err.message });
                reject(err);
            }
        });

        req.on('error', (err) => {
            console.error('[HTTP] Body read error:', { url: req.url, err: err.message });
            reject(err);
        });
    });
}

function sendJson(res, headers, statusCode, payload) {
    console.log('[HTTP Response]', { statusCode, ok: payload?.ok ?? payload?.success ?? null });
    res.writeHead(statusCode, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
}

async function saveUserXP(guildId, userId, data) {
    const key = `${guildId}_${userId}`;
    userXPCache.set(key, data);
    console.log('[XP Save] Writing to PlayFab', { key, level: data.level, xp: data.xp });
    return new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: `LevelData_${key}`,
            Value: JSON.stringify(data)
        }, (error) => {
            if (error) console.error('[PlayFab XP Save Error]:', error);
            else console.log('[XP Save] Success', { key });
            resolve(!error);
        });
    });
}

function getXPForLevel(level) {
    return (level + 1) * 100;
}

async function applyLevelMilestoneRewards(member, guildId, userId, userData, pfUser) {
    const notes = [];
    const level = Number(userData.level) || 0;
    const claimed = new Set(Array.isArray(userData.claimedMilestones) ? userData.claimedMilestones : []);
    const isMilestoneTen = level > 0 && level % 10 === 0 && level <= 100;
    console.log('[Milestone] Checking rewards', { guildId, userId, level, alreadyClaimed: claimed.has(level) });

    if (isMilestoneTen && !claimed.has(level)) {
        if (member) {
            const milestoneRoleName = `Level ${level}`;
            let existingRole = member.guild.roles.cache.find((r) => r.name === milestoneRoleName);
            if (!existingRole) {
                existingRole = await member.guild.roles.create({
                    name: milestoneRoleName,
                    color: '#00D4FF',
                    reason: 'Auto-created VBR milestone level role'
                }).catch((err) => {
                    console.error('[Milestone] Role create failed:', err);
                    return null;
                });
            }
            if (existingRole) {
                await member.roles.add(existingRole).catch((err) => console.error('[Milestone] Role add failed:', err));
                notes.push(`🏅 Unlocked **${milestoneRoleName}** role`);
            }
        }

        if (level === 20) {
            notes.push('🖼️ Unlocked **Image & Reaction** milestone perk');
        } else if (level === 30) {
            notes.push('🤝 Increased chances to become part of the **Support Team**');
        } else if (level === 40) {
            notes.push('🧪 Increased chances to become part of the **Testing Squad** ');
        } else if (level === 50) {
            if (pfUser && await rewardAeroCoins(pfUser.PlayFabId, 5000)) {
                notes.push('💰 **+5,000 Aero-Coins** Level 50 Milestone Reward granted!');
            } else {
                userData.pendingAeroCoins = (Number(userData.pendingAeroCoins) || 0) + 1000;
                notes.push('💾 **+5,000 Aero-Coins** Level 50 Milestone saved until you link your VBR account.');
            }
            notes.push('🛡️ Increased chances to become part of the **Moderation Team**');
        }

        claimed.add(level);
        userData.claimedMilestones = [...claimed];
    }

    await saveUserXP(guildId, userId, userData);
    return notes;
}

const RANK_CARD_STYLE_DEFAULTS = Object.freeze({
    text: { mode: 'standard', c1: '#F8FAFC', c2: '#FFD700', c3: '#38BDF8' },
    glowEnabled: true,
    glow: { mode: 'standard', c1: '#00D4FF', c2: '#38BDF8', c3: '#A855F7' },
    glowIntensity: 0.45,
    xpBar: { mode: 'holographic', c1: '#00D4FF', c2: '#38BDF8', c3: '#FFD700' },
    barStyle: 'prism',
    wing: { mode: 'holographic', c1: '#1E90D8', c2: '#00D4FF', c3: '#FFD700' },
    wingStyle: 'prism',
    ring: { mode: 'gradient', c1: '#00D4FF', c2: '#FFD700', c3: '#A855F7' },
    ringStyle: 'double',
    bgColor: { mode: 'gradient', c1: '#071324', c2: '#0E223D', c3: '#142F52' },
    bgImageUrl: '',
    bgFit: 'cover',
    focalY: 0.5,
    scrim: 0.52,
    showGrid: true,
    showWatermark: true
});

const RANK_CARD_DEFAULTS = Object.freeze({
    xpBarColor: '#00D4FF',
    fontColor: '#F8FAFC',
    bgColor: '#071324',
    bgImageUrl: '',
    style: RANK_CARD_STYLE_DEFAULTS
});

function normalizeCfs(src, fallback) {
    const mode = ['standard', 'gradient', 'holographic'].includes(src?.mode) ? src.mode : fallback.mode;
    return {
        mode,
        c1: normalizeHexColor(src?.c1, fallback.c1),
        c2: normalizeHexColor(src?.c2, fallback.c2),
        c3: normalizeHexColor(src?.c3, fallback.c3)
    };
}

function normalizeRankCardStyle(src, legacyBgHex) {
    const bars = [
        'prism', 'charge', 'standard', 'gradient', 'holographic',
        'sliced', 'lighting', 'fire', 'wind', 'segmented', 'neon'
    ];
    const wings = ['prism', 'holo', 'solid', 'split', 'chevron', 'cyber', 'wave', 'dual-slash'];
    const rings = ['single', 'double', 'triple-shadow', 'accent', 'gold', 'dashed', 'halo', 'segmented', 'pulse-ring'];
    const d = RANK_CARD_STYLE_DEFAULTS;

    const rawWingStyle = src?.wingStyle === 'spike-wing' ? 'prism' : src?.wingStyle;
    return {
        text: normalizeCfs(src?.text, d.text),
        glowEnabled: typeof src?.glowEnabled === 'boolean' ? src.glowEnabled : d.glowEnabled,
        glow: normalizeCfs(src?.glow, d.glow),
        glowIntensity: typeof src?.glowIntensity === 'number' ? Math.max(0, Math.min(1, src.glowIntensity)) : d.glowIntensity,
        xpBar: normalizeCfs(src?.xpBar, d.xpBar),
        barStyle: bars.includes(src?.barStyle) ? src.barStyle : d.barStyle,
        wing: normalizeCfs(src?.wing, d.wing),
        wingStyle: wings.includes(rawWingStyle) ? rawWingStyle : d.wingStyle,
        ring: normalizeCfs(src?.ring, d.ring),
        ringStyle: rings.includes(src?.ringStyle) ? src.ringStyle : d.ringStyle,
        bgColor: normalizeCfs(src?.bgColor, { ...d.bgColor, c1: normalizeHexColor(legacyBgHex, d.bgColor.c1) }),
        bgImageUrl: sanitizeHttpsImageUrl(src?.bgImageUrl),
        bgFit: src?.bgFit === 'contain' ? 'contain' : 'cover',
        focalY: typeof src?.focalY === 'number' ? Math.max(0, Math.min(1, src.focalY)) : d.focalY,
        scrim: typeof src?.scrim === 'number' ? Math.max(0.15, Math.min(0.85, src.scrim)) : d.scrim,
        showGrid: typeof src?.showGrid === 'boolean' ? src.showGrid : d.showGrid,
        showWatermark: typeof src?.showWatermark === 'boolean' ? src.showWatermark : d.showWatermark
    };
}

function getRankCardKey(guildId, discordId) {
    return `RankCard_${guildId || DEFAULT_GUILD_ID}_${discordId}`;
}

async function getRankCardConfig(guildId, discordId) {
    const key = getRankCardKey(guildId, discordId);
    if (rankCardConfigCache.has(key)) {
        return structuredClone(rankCardConfigCache.get(key));
    }

    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({ Keys: [key] }, (error, result) => {
            let cfg = structuredClone(RANK_CARD_DEFAULTS);
            if (!error && result?.data?.Data?.[key]) {
                try {
                    const parsed = JSON.parse(result.data.Data[key]);
                    const bgHex = normalizeHexColor(parsed?.bgColor ?? parsed?.style?.bgColor?.c1, RANK_CARD_DEFAULTS.bgColor);
                    const style = normalizeRankCardStyle(parsed?.style || parsed, bgHex);
                    cfg = {
                        xpBarColor: normalizeHexColor(parsed?.xpBarColor ?? style.xpBar.c1, RANK_CARD_DEFAULTS.xpBarColor),
                        fontColor: normalizeHexColor(parsed?.fontColor ?? style.text.c1, RANK_CARD_DEFAULTS.fontColor),
                        bgColor: bgHex,
                        bgImageUrl: sanitizeHttpsImageUrl(parsed?.bgImageUrl ?? style.bgImageUrl),
                        style
                    };
                } catch (err) {
                    console.error('[RankCard Parse Error]:', err);
                }
            }
            rankCardConfigCache.set(key, structuredClone(cfg));
            resolve(cfg);
        });
    });
}

async function saveRankCardConfig(guildId, discordId, config) {
    const key = getRankCardKey(guildId, discordId);
    const bgHex = normalizeHexColor(config?.bgColor ?? config?.style?.bgColor?.c1, RANK_CARD_DEFAULTS.bgColor);
    const style = normalizeRankCardStyle(config?.style || config, bgHex);
    const normalized = {
        xpBarColor: normalizeHexColor(config?.xpBarColor ?? style.xpBar.c1, RANK_CARD_DEFAULTS.xpBarColor),
        fontColor: normalizeHexColor(config?.fontColor ?? style.text.c1, RANK_CARD_DEFAULTS.fontColor),
        bgColor: bgHex,
        bgImageUrl: sanitizeHttpsImageUrl(config?.bgImageUrl ?? style.bgImageUrl),
        style
    };

    rankCardConfigCache.set(key, structuredClone(normalized));
    return new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: key,
            Value: JSON.stringify(normalized)
        }, (error) => {
            if (error) {
                console.error('[RankCard Save Error]:', error);
                resolve(false);
            } else {
                resolve(true);
            }
        });
    });
}

function buildPrismGradient(ctx, x0, y0, x1, y1, alpha = 0.92) {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, `rgba(56, 189, 248, ${alpha})`);
    g.addColorStop(0.28, `rgba(168, 85, 247, ${alpha})`);
    g.addColorStop(0.56, `rgba(244, 114, 182, ${alpha})`);
    g.addColorStop(0.82, `rgba(250, 204, 21, ${alpha})`);
    g.addColorStop(1, `rgba(52, 211, 153, ${alpha})`);
    return g;
}

function drawRankWing(ctx, width, height, wingTopX, wingBotX, style) {
    const wingCfs = style.wing;
    const wingStyle = style.wingStyle || 'prism';

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(wingTopX, 0);
    ctx.lineTo(width, 0);
    ctx.lineTo(width, height);
    ctx.lineTo(wingBotX, height);
    ctx.closePath();

    if (wingStyle === 'solid') {
        ctx.fillStyle = normalizeHexColor(wingCfs?.c1, '#1E90D8');
    } else if (wingStyle === 'split') {
        const g = ctx.createLinearGradient(wingTopX, 0, width, height);
        const c1 = normalizeHexColor(wingCfs?.c1, '#1E90D8');
        const c2 = normalizeHexColor(wingCfs?.c2, '#00D4FF');
        g.addColorStop(0, c1);
        g.addColorStop(0.5, c1);
        g.addColorStop(0.5, c2);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
    } else if (wingStyle === 'prism') {
        ctx.fillStyle = buildPrismGradient(ctx, wingTopX, 0, width, height, 0.88);
    } else {
        ctx.fillStyle = buildCfsPaint(ctx, wingCfs, wingTopX, 0, width, height, '#1E90D8');
    }
    ctx.fill();
    ctx.clip();

    if (wingStyle === 'prism') {
        const facets = [
            [[wingTopX - 20, 0], [wingTopX + 120, 0], [wingTopX + 40, 120]],
            [[wingTopX + 120, 0], [width, 0], [wingTopX + 160, 145]],
            [[wingTopX + 40, 120], [wingTopX + 160, 145], [wingBotX + 30, height]],
            [[wingTopX + 160, 145], [width, 70], [width, height]]
        ];
        facets.forEach((pts, i) => {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            ctx.lineTo(pts[1][0], pts[1][1]);
            ctx.lineTo(pts[2][0], pts[2][1]);
            ctx.closePath();
            ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(7, 19, 36, 0.16)';
            ctx.fill();
        });
    } else if (wingStyle === 'dual-slash') {
        ctx.fillStyle = normalizeHexColor(wingCfs?.c2, '#FFD700');
        ctx.beginPath();
        ctx.moveTo(wingTopX + 44, 0);
        ctx.lineTo(wingTopX + 74, 0);
        ctx.lineTo(wingBotX + 74, height);
        ctx.lineTo(wingBotX + 44, height);
        ctx.closePath();
        ctx.fill();
    } else if (wingStyle === 'chevron') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 4;
        for (let y = -30; y < height + 40; y += 44) {
            ctx.beginPath();
            ctx.moveTo(wingTopX + 20, y);
            ctx.lineTo(wingTopX + 74, y + 22);
            ctx.lineTo(wingTopX + 20, y + 44);
            ctx.stroke();
        }
    } else if (wingStyle === 'cyber') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = 1.5;
        for (let x = wingTopX; x < width; x += 26) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x - 18, height);
            ctx.stroke();
        }
        for (let y = 20; y < height; y += 26) {
            ctx.beginPath();
            ctx.moveTo(wingTopX - 40, y);
            ctx.lineTo(width, y);
            ctx.stroke();
        }
    } else if (wingStyle === 'wave') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
        ctx.lineWidth = 3;
        for (let y = 24; y < height; y += 48) {
            ctx.beginPath();
            for (let x = wingTopX - 20; x <= width; x += 16) {
                const wy = y + Math.sin((x + y) * 0.05) * 9;
                if (x === wingTopX - 20) ctx.moveTo(x, wy);
                else ctx.lineTo(x, wy);
            }
            ctx.stroke();
        }
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = wingStyle === 'prism' ? '#FFFFFF' : normalizeHexColor(style.text?.c2, '#FFD700');
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(wingTopX, 0);
    ctx.lineTo(wingBotX, height);
    ctx.stroke();
    ctx.restore();
}

async function drawStyledAvatarRing(ctx, user, cx, cy, r, style) {
    const ringStyle = style.ringStyle || 'double';
    const ringPaint = buildCfsPaint(ctx, style.ring, cx - r, cy - r, cx + r, cy + r, '#00D4FF');
    const glowEnabled = Boolean(style.glowEnabled);
    const glowIntensity = Math.max(0, Math.min(1, Number(style.glowIntensity) || 0));
    const glowColor = hexToRgbaString(style.glow?.c1, glowIntensity);

    ctx.save();
    if (ringStyle === 'triple-shadow') {
        const layers = [
            { dx: 10, dy: 8, alpha: 0.28, color: style.glow?.c1 },
            { dx: 5, dy: 4, alpha: 0.48, color: style.ring?.c2 },
            { dx: 0, dy: 0, alpha: 0.95, color: ringPaint }
        ];
        layers.forEach((layer, idx) => {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx + layer.dx, cy + layer.dy, r + 4, 0, Math.PI * 2);
            ctx.lineWidth = idx === 2 ? 5.5 : 4;
            ctx.strokeStyle = typeof layer.color === 'string' && layer.color.startsWith('#')
                ? hexToRgbaString(layer.color, layer.alpha)
                : layer.color;
            if (idx === 2 && glowEnabled && glowIntensity > 0) {
                ctx.shadowColor = glowColor;
                ctx.shadowBlur = 20;
            }
            ctx.stroke();
            ctx.restore();
        });
    } else if (ringStyle === 'single') {
        ctx.beginPath();
        ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
        ctx.lineWidth = 5;
        ctx.strokeStyle = ringPaint;
        if (glowEnabled && glowIntensity > 0) {
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 16;
        }
        ctx.stroke();
    } else if (ringStyle === 'double') {
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.lineWidth = 5;
        ctx.strokeStyle = ringPaint;
        if (glowEnabled && glowIntensity > 0) {
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 18;
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 11, 0, Math.PI * 2);
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = normalizeHexColor(style.text?.c2, '#FFD700');
        ctx.stroke();
    } else {
        if (glowEnabled && glowIntensity > 0) {
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = ringStyle === 'halo' ? 32 : 18;
        }
        ctx.lineWidth = ringStyle === 'gold' ? 6 : 5;
        ctx.strokeStyle = ringStyle === 'gold' ? '#FFD700' : ringPaint;
        if (ringStyle === 'dashed') ctx.setLineDash([14, 10]);
        else if (ringStyle === 'segmented') ctx.setLineDash([28, 12]);
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.stroke();
        if (ringStyle === 'pulse-ring') {
            ctx.setLineDash([]);
            ctx.lineWidth = 2.5;
            ctx.strokeStyle = normalizeHexColor(style.text?.c2, '#FFD700');
            ctx.beginPath();
            ctx.arc(cx, cy, r + 11, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    ctx.setLineDash([]);
    ctx.shadowBlur = 0;

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const avatarUrl = user?.displayAvatarURL?.({ extension: 'png', size: 512 });
    const avatarImg = await fetchAvatarSafe(avatarUrl);
    if (avatarImg) {
        ctx.drawImage(avatarImg, cx - r, cy - r, r * 2, r * 2);
    } else {
        ctx.fillStyle = '#1E293B';
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    ctx.restore();
}

function drawStyledXpBar(ctx, barX, barY, barW, barH, pct, style) {
    const barStyle = style.barStyle || 'prism';
    const glowEnabled = Boolean(style.glowEnabled);
    const glowIntensity = Math.max(0, Math.min(1, Number(style.glowIntensity) || 0));
    const glowHex = glowEnabled ? style.glow?.c1 : style.xpBar?.c1;

    ctx.save();
    drawRoundedRectPath(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = 'rgba(7, 15, 28, 0.92)';
    ctx.fill();

    if ((barStyle === 'neon' || barStyle === 'charge') && glowEnabled && glowIntensity > 0) {
        ctx.shadowColor = hexToRgbaString(glowHex, glowIntensity);
        ctx.shadowBlur = 14;
    }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = hexToRgbaString(glowHex, 0.6);
    ctx.stroke();
    ctx.shadowBlur = 0;

    if (pct > 0) {
        const fillW = Math.max(barH, Math.round(barW * pct));
        ctx.save();
        drawRoundedRectPath(ctx, barX, barY, barW, barH, barH / 2);
        ctx.clip();

        if (barStyle === 'prism') {
            ctx.fillStyle = buildPrismGradient(ctx, barX, barY, barX + barW, barY + barH, 0.96);
            ctx.fillRect(barX, barY, fillW, barH);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
            for (let x = barX - 10; x < barX + fillW; x += 36) {
                ctx.beginPath();
                ctx.moveTo(x, barY);
                ctx.lineTo(x + 16, barY);
                ctx.lineTo(x + 4, barY + barH);
                ctx.lineTo(x - 12, barY + barH);
                ctx.closePath();
                ctx.fill();
            }
        } else if (barStyle === 'charge') {
            const chargeGrad = ctx.createLinearGradient(barX, barY, barX + fillW, barY);
            chargeGrad.addColorStop(0, normalizeHexColor(style.xpBar?.c1, '#00D4FF'));
            chargeGrad.addColorStop(0.72, normalizeHexColor(style.xpBar?.c2, '#38BDF8'));
            chargeGrad.addColorStop(1, '#FFFFFF');
            ctx.fillStyle = chargeGrad;
            ctx.fillRect(barX, barY, fillW, barH);
            ctx.fillStyle = 'rgba(7, 15, 28, 0.35)';
            for (let x = barX + 24; x < barX + fillW; x += 24) {
                ctx.fillRect(x, barY, 3, barH);
            }
        } else if (barStyle === 'standard') {
            ctx.fillStyle = normalizeHexColor(style.xpBar?.c1, '#00D4FF');
            ctx.fillRect(barX, barY, fillW, barH);
        } else if (barStyle === 'segmented') {
            ctx.fillStyle = buildCfsPaint(ctx, style.xpBar, barX, barY, barX + barW, barY, '#00D4FF');
            for (let x = barX; x < barX + fillW; x += 32) {
                ctx.fillRect(x, barY, Math.min(26, barX + fillW - x), barH);
            }
        } else if (barStyle === 'sliced') {
            ctx.fillStyle = buildCfsPaint(ctx, style.xpBar, barX, barY, barX + barW, barY, '#00D4FF');
            ctx.fillRect(barX, barY, fillW, barH);
            ctx.fillStyle = 'rgba(7, 15, 28, 0.48)';
            for (let x = barX + 18; x < barX + fillW; x += 28) {
                ctx.beginPath();
                ctx.moveTo(x, barY);
                ctx.lineTo(x + 8, barY);
                ctx.lineTo(x - 2, barY + barH);
                ctx.lineTo(x - 10, barY + barH);
                ctx.closePath();
                ctx.fill();
            }
        } else {
            ctx.fillStyle = buildCfsPaint(ctx, style.xpBar, barX, barY, barX + barW, barY, '#00D4FF');
            ctx.fillRect(barX, barY, fillW, barH);
            if (['fire', 'lighting', 'wind'].includes(barStyle)) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
                ctx.fillRect(barX, barY, fillW, Math.max(2, barH * 0.32));
            }
        }
        ctx.restore();
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 14px Sans';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${Math.round(pct * 100)}%`, barX + barW - 12, barY + barH / 2 + 1);
    ctx.restore();
}

async function renderLevelRankCard({
    user,
    level,
    xp,
    neededXP,
    rankText,
    cardConfig = RANK_CARD_DEFAULTS
}) {
    console.log('[RenderRankCard] Start', { userId: user?.id, level, xp, neededXP, rankText, bgColor: cardConfig?.bgColor });
    const width = 1000;
    const height = 240;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    const legacyBgHex = normalizeHexColor(cardConfig?.bgColor, RANK_CARD_DEFAULTS.bgColor);
    const style = normalizeRankCardStyle(cardConfig?.style, legacyBgHex);
    const fontColor = normalizeHexColor(cardConfig?.fontColor ?? style.text?.c1, RANK_CARD_DEFAULTS.fontColor);
    const bgImageUrl = sanitizeHttpsImageUrl(style.bgImageUrl || cardConfig?.bgImageUrl);

    ctx.fillStyle = buildCfsPaint(ctx, style.bgColor, 0, 0, width, height, legacyBgHex);
    ctx.fillRect(0, 0, width, height);

    if (bgImageUrl) {
        const customBg = await fetchAvatarSafe(bgImageUrl);
        if (customBg) {
            ctx.save();
            drawFittedBackgroundImage(ctx, customBg, width, height, style.bgFit, style.focalY);
            ctx.fillStyle = `rgba(6, 13, 24, ${style.scrim})`;
            ctx.fillRect(0, 0, width, height);
            ctx.restore();
        }
    }

    const glowEnabled = Boolean(style.glowEnabled);
    const glowIntensity = Math.max(0, Math.min(1, Number(style.glowIntensity) || 0));
    if (glowEnabled && glowIntensity > 0) {
        const horizonGlow = ctx.createRadialGradient(250, 210, 12, 250, 210, 460);
        horizonGlow.addColorStop(0, hexToRgbaString(style.glow?.c1, glowIntensity * 0.65));
        horizonGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = horizonGlow;
        ctx.fillRect(0, 0, width, height);
    }

    if (style.showGrid) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.lineWidth = 1;
        for (let x = 440; x < 840; x += 22) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x - 24, height);
            ctx.stroke();
        }
        for (let y = 26; y < height; y += 26) {
            ctx.beginPath();
            ctx.moveTo(420, y);
            ctx.lineTo(860, y);
            ctx.stroke();
        }
        ctx.restore();
    }

    const wingTopX = 724;
    const wingBotX = 842;
    drawRankWing(ctx, width, height, wingTopX, wingBotX, style);

    if (style.showWatermark) {
        ctx.save();
        ctx.fillStyle = 'rgba(7, 19, 36, 0.36)';
        ctx.font = 'bold 42px Sans';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText('VBR', width - 22, height / 2);
        ctx.restore();
    }

    const avatarRadius = 62;
    const avatarCx = 104;
    const avatarCy = height / 2;
    await drawStyledAvatarRing(ctx, user, avatarCx, avatarCy, avatarRadius, style);

    const textX = 198;
    const maxDarkRight = 694;
    const handle = `@${String(user?.username || 'player').slice(0, 22)}`;
    const fittedHandle = handle.length > 18 ? `${handle.slice(0, 17)}…` : handle;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 38px Sans';
    const handleMetricsW = Math.max(240, ctx.measureText(fittedHandle).width);
    ctx.fillStyle = buildCfsPaint(ctx, style.text, textX, 40, textX + handleMetricsW, 80, fontColor);
    ctx.fillText(fittedHandle, textX, 76);

    const handleWidth = Math.min(maxDarkRight - textX, Math.max(150, ctx.measureText(fittedHandle).width));
    ctx.fillStyle = normalizeHexColor(style.text?.c2, '#FFD700');
    ctx.fillRect(textX, 90, handleWidth, 3.5);

    const safeXp = Math.max(0, Number(xp) || 0);
    const safeNeeded = Math.max(1, Number(neededXP) || 1);
    const cleanRank = String(rankText || 'Unranked').replace(/^#/, '');
    const statsLine = `Level: ${level}   XP: ${formatCompactXP(safeXp)} / ${formatCompactXP(safeNeeded)}   Rank: ${cleanRank}`;

    ctx.font = 'bold 23px Sans';
    const statsMetricsW = Math.max(320, ctx.measureText(statsLine).width);
    ctx.fillStyle = buildCfsPaint(ctx, style.text, textX, 112, textX + statsMetricsW, 142, fontColor);
    ctx.fillText(statsLine, textX, 136);

    const pct = Math.max(0, Math.min(1, safeXp / safeNeeded));
    drawStyledXpBar(ctx, textX, 164, maxDarkRight - textX, 26, pct, style);

    const buf = canvas.toBuffer('image/png');
    console.log('[RenderRankCard] Done', { bytes: buf.length });
    return buf;
}

function formatMetersToFeetInches(rawValue) {
    const num = Number(String(rawValue ?? '').replace(/[^\d.-]/g, ''));
    if (!Number.isFinite(num) || num <= 0) {
        return { primary: String(rawValue ?? 'N/A'), secondary: '' };
    }

    const meters = num >= 100 ? num / 1000 : num;
    const totalInches = Math.round(meters * 39.3700787);
    const feet = Math.floor(totalInches / 12);
    const inches = totalInches % 12;
    const ftStr = inches === 12 ? `${feet + 1}'0"` : `${feet}'${inches}"`;

    return {
        primary: ftStr,
        secondary: `${meters.toFixed(2)}m`
    };
}

async function renderAccountCard({
    user,
    playFabId,
    displayName,
    stats = {},
    userData = {},
    cardConfig = RANK_CARD_DEFAULTS
}) {
    const width = 1080;
    const height = 456;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    const legacyBgHex = normalizeHexColor(cardConfig?.bgColor, RANK_CARD_DEFAULTS.bgColor);
    const style = normalizeRankCardStyle(cardConfig?.style, legacyBgHex);
    const fontColor = normalizeHexColor(cardConfig?.fontColor ?? style.text?.c1, RANK_CARD_DEFAULTS.fontColor);
    const bgImageUrl = sanitizeHttpsImageUrl(style.bgImageUrl || cardConfig?.bgImageUrl);
    const accentHex = normalizeHexColor(style.text?.c2, '#FFD700');
    const barPrimaryHex = normalizeHexColor(style.xpBar?.c1, '#00D4FF');
    const glowPrimaryHex = normalizeHexColor(style.glow?.c1, barPrimaryHex);

    // Outer rounded card clip so corners, wing, and top accent stay crisp
    ctx.save();
    drawRoundedRectPath(ctx, 0, 0, width, height, 22);
    ctx.clip();

    // Base theme background
    ctx.fillStyle = buildCfsPaint(ctx, style.bgColor, 0, 0, width, height, legacyBgHex);
    ctx.fillRect(0, 0, width, height);

    // Optional custom HTTPS background image + scrim
    if (bgImageUrl) {
        const customBg = await fetchAvatarSafe(bgImageUrl);
        if (customBg) {
            ctx.save();
            drawFittedBackgroundImage(ctx, customBg, width, height, style.bgFit, style.focalY);
            ctx.fillStyle = `rgba(6, 13, 24, ${style.scrim})`;
            ctx.fillRect(0, 0, width, height);
            ctx.restore();
        }
    }

    // Layered ambient glow
    const glowEnabled = Boolean(style.glowEnabled);
    const glowIntensity = Math.max(0, Math.min(1, Number(style.glowIntensity) || 0));
    if (glowEnabled && glowIntensity > 0) {
        const leftGlow = ctx.createRadialGradient(140, 125, 12, 140, 125, 480);
        leftGlow.addColorStop(0, hexToRgbaString(glowPrimaryHex, glowIntensity * 0.48));
        leftGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = leftGlow;
        ctx.fillRect(0, 0, width, height);

        const bottomGlow = ctx.createRadialGradient(width * 0.45, height, 10, width * 0.45, height, 420);
        bottomGlow.addColorStop(0, hexToRgbaString(barPrimaryHex, glowIntensity * 0.22));
        bottomGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = bottomGlow;
        ctx.fillRect(0, 0, width, height);
    }

    // Subtle grid overlay
    if (style.showGrid) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.lineWidth = 1;
        for (let x = 36; x < width - 140; x += 32) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x - 24, height);
            ctx.stroke();
        }
        for (let y = 32; y < height; y += 32) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
            ctx.stroke();
        }
        ctx.restore();
    }

    // Matching right-edge wing & watermark
    const wingTopX = width - 216;
    const wingBotX = width - 110;
    drawRankWing(ctx, width, height, wingTopX, wingBotX, style);

    if (style.showWatermark) {
        ctx.save();
        ctx.fillStyle = 'rgba(7, 19, 36, 0.38)';
        ctx.font = 'bold 44px Sans';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText('VBR', width - 22, height / 2);
        ctx.restore();
    }

    // Top holographic / theme accent bar
    const topBarGrad = style.wingStyle === 'prism'
        ? buildPrismGradient(ctx, 0, 0, width, 5, 0.95)
        : buildCfsPaint(ctx, style.xpBar, 0, 0, width, 5, barPrimaryHex);
    ctx.fillStyle = topBarGrad;
    ctx.fillRect(0, 0, width, 5);

    // Styled avatar ring
    await drawStyledAvatarRing(ctx, user, 114, 116, 58, style);

    // Competitive ELO badge (anchored cleanly before the wing)
    const eloBoxW = 212;
    const eloBoxH = 78;
    const eloBoxX = wingTopX - eloBoxW - 26;
    const eloBoxY = 58;
    const eloNum = Number(stats.PlayerElo ?? 0);
    const eloVal = eloNum.toLocaleString();

    ctx.save();
    drawRoundedRectPath(ctx, eloBoxX, eloBoxY, eloBoxW, eloBoxH, 14);
    const eloBg = ctx.createLinearGradient(eloBoxX, eloBoxY, eloBoxX + eloBoxW, eloBoxY + eloBoxH);
    eloBg.addColorStop(0, 'rgba(11, 20, 36, 0.90)');
    eloBg.addColorStop(1, 'rgba(7, 15, 28, 0.76)');
    ctx.fillStyle = eloBg;
    ctx.fill();

    // Accent strip along top edge of ELO card
    ctx.save();
    ctx.clip();
    ctx.fillStyle = accentHex;
    ctx.fillRect(eloBoxX, eloBoxY, eloBoxW, 4);
    ctx.restore();

    ctx.lineWidth = 1.75;
    ctx.strokeStyle = hexToRgbaString(accentHex, 0.72);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = hexToRgbaString(accentHex, 0.92);
    ctx.font = 'bold 12px Sans';
    ctx.fillText('COMPETITIVE ELO', eloBoxX + eloBoxW / 2, eloBoxY + 26);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 31px Sans';
    ctx.fillText(eloVal, eloBoxX + eloBoxW / 2, eloBoxY + 62);
    ctx.restore();

    // Header: Display Name, Handle + PlayFab ID, and accent divider
    const headerX = 202;
    const headerMaxW = Math.max(220, eloBoxX - headerX - 24);
    const safeName = String(displayName || user?.username || 'Player').trim();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 42px Sans';
    let fittedName = safeName;
    while (fittedName.length > 1 && ctx.measureText(fittedName).width > headerMaxW) {
        fittedName = `${fittedName.slice(0, -2)}…`;
    }
    ctx.fillStyle = buildCfsPaint(ctx, style.text, headerX, 52, headerX + headerMaxW, 102, fontColor);
    ctx.fillText(fittedName, headerX, 92);

    const subLine = `@${String(user?.username || 'player').slice(0, 18)}  •  ${playFabId}`;
    ctx.font = 'bold 18px Sans';
    let fittedSub = subLine;
    while (fittedSub.length > 4 && ctx.measureText(fittedSub).width > headerMaxW) {
        fittedSub = `${fittedSub.slice(0, -2)}…`;
    }
    ctx.fillStyle = hexToRgbaString(fontColor, 0.78);
    ctx.fillText(fittedSub, headerX, 125);

    const dividerGrad = ctx.createLinearGradient(headerX, 0, headerX + headerMaxW, 0);
    dividerGrad.addColorStop(0, accentHex);
    dividerGrad.addColorStop(0.75, hexToRgbaString(barPrimaryHex, 0.55));
    dividerGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = dividerGrad;
    ctx.fillRect(headerX, 143, headerMaxW, 3);

    // Physical stats + derived ratios
    const getStat = (k) => stats[k] ?? 0;
    const getData = (k) => userData[k]?.Value ?? 'N/A';

    const heightMetric = formatMetersToFeetInches(getStat('PlayerHeight') || getData('PlayerHeight'));
    const reachMetric = formatMetersToFeetInches(getStat('StandingReach') || getData('StandingReach'));
    const wingspanMetric = formatMetersToFeetInches(getStat('Wingspan') || getData('Wingspan'));

    const matches = Number(getStat('MatchesPlayed')) || 0;
    const wins = Number(getStat('Wins')) || 0;
    const mvps = Number(getStat('MVP')) || 0;
    const winRate = matches > 0 ? `${Math.round((wins / matches) * 100)}%` : '0%';

    const kills = Number(getStat('Kills')) || 0;
    const blocks = Number(getStat('Blocks')) || 0;
    const assists = Number(getStat('Assists')) || 0;

    const panels = [
        {
            title: 'PHYSICAL',
            badge: 'FT / IN',
            rows: [
                { label: 'Height', value: heightMetric.primary, sub: heightMetric.secondary },
                { label: 'Reach', value: reachMetric.primary, sub: reachMetric.secondary },
                { label: 'Wingspan', value: wingspanMetric.primary, sub: wingspanMetric.secondary }
            ]
        },
        {
            title: 'PERFORMANCE',
            badge: `${winRate} WR`,
            rows: [
                { label: 'Matches', value: formatCompactXP(matches) },
                { label: 'Wins', value: formatCompactXP(wins) },
                { label: 'MVPs', value: formatCompactXP(mvps) }
            ]
        },
        {
            title: 'BOX SCORE',
            badge: 'TOTALS',
            rows: [
                { label: 'Kills', value: formatCompactXP(kills) },
                { label: 'Blocks', value: formatCompactXP(blocks) },
                { label: 'Assists', value: formatCompactXP(assists) }
            ]
        }
    ];

    const panelGap = 20;
    const panelStartX = 44;
    const panelsEndX = wingBotX - 26;
    const panelWidth = (panelsEndX - panelStartX - panelGap * 2) / 3;
    const panelY = 198;
    const panelH = 224;

    panels.forEach((panel, idx) => {
        const px = panelStartX + idx * (panelWidth + panelGap);

        ctx.save();
        drawRoundedRectPath(ctx, px, panelY, panelWidth, panelH, 16);
        ctx.fillStyle = 'rgba(7, 15, 28, 0.82)';
        ctx.fill();

        // Subtle top color accent inside panel
        ctx.save();
        ctx.clip();
        ctx.fillStyle = idx === 0 ? accentHex : barPrimaryHex;
        ctx.fillRect(px, panelY, panelWidth, 3);
        ctx.restore();

        ctx.lineWidth = 1.4;
        ctx.strokeStyle = hexToRgbaString(barPrimaryHex, 0.36);
        ctx.stroke();

        // Panel header & pill
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = accentHex;
        ctx.font = 'bold 16px Sans';
        ctx.fillText(panel.title, px + 18, panelY + 34);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
        ctx.font = 'bold 12px Sans';
        ctx.fillText(panel.badge, px + panelWidth - 18, panelY + 33);

        // Header separator
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(px + 18, panelY + 48, panelWidth - 36, 1);

        // Rows
        panel.rows.forEach((row, rIdx) => {
            const ry = panelY + 86 + rIdx * 48;

            ctx.textAlign = 'left';
            ctx.fillStyle = 'rgba(226, 232, 240, 0.84)';
            ctx.font = 'bold 18px Sans';
            ctx.fillText(row.label, px + 18, ry);

            if (row.sub) {
                ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
                ctx.font = '600 12px Sans';
                ctx.fillText(row.sub, px + 18, ry + 16);
            }

            ctx.textAlign = 'right';
            ctx.fillStyle = buildCfsPaint(ctx, style.text, px + 18, ry - 20, px + panelWidth - 18, ry + 8, fontColor);
            ctx.font = 'bold 22px Sans';
            ctx.fillText(String(row.value), px + panelWidth - 18, row.sub ? ry + 4 : ry);
        });
        ctx.restore();
    });

    // Subtle outer border stroke
    ctx.lineWidth = 2;
    ctx.strokeStyle = hexToRgbaString(barPrimaryHex, 0.28);
    drawRoundedRectPath(ctx, 1, 1, width - 2, height - 2, 22);
    ctx.stroke();

    ctx.restore();
    return canvas.toBuffer('image/png');
}

async function renderLevelUpImage({ user, isMilestone, statusLines = [] }) {
    console.log('[RenderLevelUp] Start', { userId: user?.id, isMilestone, statusLines });
    const width = 1080;
    const height = 360;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    drawBackdrop(
        ctx,
        width,
        height,
        isMilestone ? 'rgba(255, 215, 0, 0.30)' : 'rgba(0, 212, 255, 0.28)'
    );

    const avatarSize = 204;
    const avatarX = 64;
    const avatarY = (height - avatarSize) / 2;
    await drawCircularAvatar(
        ctx,
        user,
        avatarX,
        avatarY,
        avatarSize,
        isMilestone ? LEVEL_CARD_PALETTE.gold : LEVEL_CARD_PALETTE.electricBlue
    );

    const textX = 312;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 46px Sans';
    ctx.fillText(String(user.username || 'Player').slice(0, 22), textX, 78);

    ctx.fillStyle = isMilestone ? LEVEL_CARD_PALETTE.gold : LEVEL_CARD_PALETTE.electricBlue;
    ctx.fillRect(textX, 94, 420, 3);

    const [headline = '', levelRange = '', rewardLine = ''] = statusLines;

    ctx.fillStyle = isMilestone ? LEVEL_CARD_PALETTE.goldBright : LEVEL_CARD_PALETTE.electricBlue;
    ctx.font = 'bold 46px Sans';
    ctx.fillText(headline, textX, 158);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 42px Sans';
    ctx.fillText(levelRange, textX, 218);

    ctx.fillStyle = '#E2E8F0';
    ctx.font = 'bold 28px Sans';
    ctx.fillText(rewardLine.slice(0, 48), textX, 276);

    return canvas.toBuffer('image/png');
}

async function renderLeaderboardImage({ boardType, rows = [] }) {
    console.log('[RenderLeaderboard] Start', { boardType, rowCount: rows.length });
    const isLevelBoard = boardType === 'Level';
    const width = 920;
    const rowHeight = 96;
    const rowGap = 6;
    const count = Math.max(1, Math.min(10, rows.length));
    const height = count * rowHeight + (count - 1) * rowGap;

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#061121');
    bgGrad.addColorStop(0.5, '#0C203B');
    bgGrad.addColorStop(1, '#123159');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const blueGlow = ctx.createRadialGradient(width * 0.22, height * 0.15, 20, width * 0.22, height * 0.15, width * 0.65);
    blueGlow.addColorStop(0, 'rgba(0, 212, 255, 0.18)');
    blueGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = blueGlow;
    ctx.fillRect(0, 0, width, height);

    const goldGlow = ctx.createRadialGradient(width * 0.88, height * 0.88, 16, width * 0.88, height * 0.88, width * 0.55);
    goldGlow.addColorStop(0, 'rgba(255, 215, 0, 0.14)');
    goldGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = goldGlow;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 212, 255, 0.045)';
    ctx.lineWidth = 1;
    for (let x = -120; x < width + 160; x += 36) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x - 90, height);
        ctx.stroke();
    }
    for (let y = 0; y < height; y += 36) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(width - 28, 0);
    ctx.lineTo(width, 0);
    ctx.lineTo(width, height);
    ctx.lineTo(width - 52, height);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 212, 255, 0.22)';
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 215, 0, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(width - 28, 0);
    ctx.lineTo(width - 52, height);
    ctx.stroke();
    ctx.restore();

    const rankColors = [
        '#FFD700',
        '#CBD5E1',
        '#F59E0B',
        '#F8FAFC',
        '#F8FAFC',
        '#F8FAFC',
        '#F8FAFC',
        '#F8FAFC',
        '#F8FAFC',
        '#F8FAFC'
    ];

    for (let i = 0; i < count; i++) {
        const entry = rows[i];
        const y = i * (rowHeight + rowGap);
        const rankColor = rankColors[i] || '#F8FAFC';

        ctx.fillStyle = i === 0 ? 'rgba(255, 215, 0, 0.11)' : 'rgba(13, 22, 36, 0.78)';
        ctx.fillRect(0, y, width, rowHeight);

        ctx.fillStyle = i === 0 ? '#FFD700' : 'rgba(0, 212, 255, 0.55)';
        ctx.fillRect(rowHeight, y, 4, rowHeight);

        const avatarSize = rowHeight;
        const avatarImg = entry?.avatarUrl ? await fetchAvatarSafe(entry.avatarUrl) : null;
        if (avatarImg) {
            ctx.drawImage(avatarImg, 0, y, avatarSize, avatarSize);
        } else {
            ctx.fillStyle = '#263447';
            ctx.fillRect(0, y, avatarSize, avatarSize);
        }

        if (!entry) continue;

        const textX = avatarSize + 28;
        const rankLabel = `#${i + 1}`;
        const nameLabel = String(entry.name || 'Player').slice(0, 24);

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';

        if (isLevelBoard) {
            const levelLabel = `LVL: ${Number(entry.level) || 0}`;
            const textY = y + 43;

            ctx.fillStyle = rankColor;
            ctx.font = 'bold 38px Sans';
            ctx.fillText(rankLabel, textX, textY);
            const rankW = ctx.measureText(rankLabel).width;

            ctx.fillStyle = '#94A3B8';
            ctx.font = 'bold 30px Sans';
            ctx.fillText('•', textX + rankW + 14, textY + 1);
            const dot1W = ctx.measureText('•').width;

            ctx.fillStyle = '#F1F5F9';
            ctx.font = 'bold 36px Sans';
            const memberText = `@${nameLabel.replace(/^@/, '')}`;
            ctx.fillText(memberText, textX + rankW + dot1W + 28, textY);
            const nameW = ctx.measureText(memberText).width;

            const afterNameX = textX + rankW + dot1W + 28 + nameW;
            ctx.fillStyle = '#94A3B8';
            ctx.font = 'bold 30px Sans';
            ctx.fillText('•', afterNameX + 14, textY + 1);
            const dot2W = ctx.measureText('•').width;

            ctx.fillStyle = '#F8FAFC';
            ctx.font = 'bold 36px Sans';
            ctx.fillText(levelLabel, afterNameX + dot2W + 28, textY);

            const barX = textX;
            const barY = y + rowHeight - 13;
            const barW = width - textX - 64;
            const barH = 5;
            const needed = Math.max(1, Number(entry.neededXP) || 1);
            const pct = Math.max(0, Math.min(1, (Number(entry.xp) || 0) / needed));

            ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
            ctx.fillRect(barX, barY, barW, barH);

            if (pct > 0) {
                const barGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
                barGrad.addColorStop(0, '#00D4FF');
                barGrad.addColorStop(1, i === 0 ? '#FFD700' : '#38BDF8');
                ctx.fillStyle = barGrad;
                ctx.fillRect(barX, barY, Math.round(barW * pct), barH);
            }
        } else {
            const textY = y + rowHeight / 2 + 1;
            const valueLabel = String(entry.valueText ?? '0');

            ctx.textAlign = 'right';
            ctx.fillStyle = rankColor;
            ctx.font = 'bold 34px Sans';
            ctx.fillText(valueLabel, width - 68, textY);
            const valueW = ctx.measureText(valueLabel).width;

            ctx.textAlign = 'left';
            ctx.fillStyle = rankColor;
            ctx.font = 'bold 38px Sans';
            ctx.fillText(rankLabel, textX, textY);
            const rankW = ctx.measureText(rankLabel).width;

            ctx.fillStyle = '#94A3B8';
            ctx.font = 'bold 30px Sans';
            ctx.fillText('•', textX + rankW + 14, textY + 1);
            const dotW = ctx.measureText('•').width;

            const nameX = textX + rankW + dotW + 28;
            const maxNameW = Math.max(120, (width - 68 - valueW - 24) - nameX);
            ctx.fillStyle = '#F1F5F9';
            ctx.font = 'bold 36px Sans';

            let fittedName = nameLabel;
            while (fittedName.length > 1 && ctx.measureText(fittedName).width > maxNameW) {
                fittedName = `${fittedName.slice(0, -2)}…`;
            }
            ctx.fillText(fittedName, nameX, textY);
        }
    }

    return canvas.toBuffer('image/png');
}

const PORT = process.env.PORT || 10000;
const ALLOWED_HEADERS = 'Content-Type, Authorization, X-Requested-With';
const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';

    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };

    if (req.method === 'OPTIONS') {
        res.writeHead(204, headers);
        res.end();
        return;
    }

    if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, headers, 200, {
            ok: true,
            discordReady: Boolean(client.isReady()),
            playFabConfigured: Boolean(process.env.PLAYFAB_TITLE_ID && process.env.PLAYFAB_SECRET_KEY)
        });
    }

    if (req.method === 'POST' && req.url === '/send-dm') {
        try {
            const { discordId, message } = await readJsonBody(req);
            console.log('[API /send-dm]', { discordId, hasMessage: Boolean(message) });
            if (!discordId || !message) {
                return sendJson(res, headers, 400, { success: false, error: 'Missing discordId or message parameter.' });
            }

            const targetUser = await client.users.fetch(discordId).catch(() => null);
            if (!targetUser) {
                return sendJson(res, headers, 404, { success: false, error: 'Discord user not found.' });
            }

            await targetUser.send(message);
            return sendJson(res, headers, 200, { success: true });
        } catch (err) {
            console.error('[Send DM Endpoint Error]:', err);
            return sendJson(res, headers, 500, { success: false, error: err.message });
        }
    }

    if (req.method === 'GET' && pathname === '/api/rank-card') {
        try {
            const guildId = String(reqUrl.searchParams.get('guildId') || DEFAULT_GUILD_ID).trim();
            const discordId = String(reqUrl.searchParams.get('discordId') || '').replace(/\D/g, '').trim();
            console.log('[API RankCard GET]', { guildId, discordId });

            if (!/^\d{17,20}$/.test(discordId)) {
                return sendJson(res, headers, 400, { ok: false, error: 'Invalid discordId.' });
            }

            const savedCard = await getRankCardConfig(guildId, discordId);
            const normalizedStyle = normalizeRankCardStyle(savedCard.style, savedCard.bgColor);

            const card = {
                xpBarColor: savedCard.xpBarColor,
                fontColor: savedCard.fontColor,
                bgColor: savedCard.bgColor,
                bgImageUrl: savedCard.bgImageUrl,
                style: normalizedStyle
            };

            const discordUser = client.users.cache.get(discordId)
                || await client.users.fetch(discordId).catch(() => null);

            return sendJson(res, headers, 200, {
                ok: true,
                isBooster: true,
                username: discordUser?.username || undefined,
                avatarUrl: discordUser?.displayAvatarURL?.({ extension: 'png', size: 512 }) || undefined,
                card
            });
        } catch (err) {
            console.error('[API Rank Card GET Error]:', err);
            return sendJson(res, headers, 500, { ok: false, error: 'Failed to load rank card config.' });
        }
    }

    if (req.method === 'POST' && pathname === '/api/rank-card') {
        try {
            const body = await readJsonBody(req, 256 * 1024);
            const guildId = String(body.guildId || DEFAULT_GUILD_ID).trim();
            const discordId = String(body.discordId || '').replace(/\D/g, '').trim();

            if (!/^\d{17,20}$/.test(discordId)) {
                return sendJson(res, headers, 400, { ok: false, error: 'Invalid discordId.' });
            }

            if (!process.env.PLAYFAB_TITLE_ID || !process.env.PLAYFAB_SECRET_KEY) {
                return sendJson(res, headers, 503, { ok: false, error: 'PlayFab server credentials are not configured.' });
            }

            const existing = await getRankCardConfig(guildId, discordId);
            const incomingStyle = (body.style && typeof body.style === 'object') ? body.style : {};

            const mergeColorStop = (key, legacyHex) => {
                const base = existing.style?.[key] || RANK_CARD_STYLE_DEFAULTS[key];
                const patch = (incomingStyle[key] && typeof incomingStyle[key] === 'object') ? incomingStyle[key] : {};
                const merged = { ...base, ...patch };
                if (legacyHex && patch.c1 === undefined) {
                    merged.c1 = normalizeHexColor(legacyHex, base.c1);
                }
                return merged;
            };

            const rawBgImageUrl = incomingStyle.bgImageUrl !== undefined
                ? incomingStyle.bgImageUrl
                : body.bgImageUrl;
            const nextBgImageUrl = rawBgImageUrl !== undefined
                ? sanitizeHttpsImageUrl(rawBgImageUrl)
                : sanitizeHttpsImageUrl(existing.bgImageUrl);

            const nextBgColorHex = normalizeHexColor(
                body.bgColor ?? incomingStyle.bgColor?.c1,
                existing.bgColor
            );

            const mergedStyleSource = {
                ...(existing.style || {}),
                ...incomingStyle,
                text: mergeColorStop('text', body.fontColor),
                xpBar: mergeColorStop('xpBar', body.xpBarColor),
                wing: mergeColorStop('wing', null),
                ring: mergeColorStop('ring', null),
                bgColor: mergeColorStop('bgColor', body.bgColor),
                bgImageUrl: nextBgImageUrl
            };

            const normalizedStyle = normalizeRankCardStyle(mergedStyleSource, nextBgColorHex);

            const nextConfig = {
                xpBarColor: normalizeHexColor(body.xpBarColor ?? normalizedStyle.xpBar.c1, existing.xpBarColor),
                fontColor: normalizeHexColor(body.fontColor ?? normalizedStyle.text.c1, existing.fontColor),
                bgColor: nextBgColorHex,
                bgImageUrl: nextBgImageUrl,
                style: normalizedStyle
            };

            const saved = await saveRankCardConfig(guildId, discordId, nextConfig);
            if (!saved) {
                return sendJson(res, headers, 500, { ok: false, error: 'Failed to persist rank card config to PlayFab.' });
            }

            return sendJson(res, headers, 200, {
                ok: true,
                isBooster: true,
                card: nextConfig
            });
        } catch (err) {
            const isBodyError = /too large|JSON/i.test(err?.message || '');
            return sendJson(res, headers, isBodyError ? 400 : 500, {
                ok: false,
                error: err?.message || 'Failed to save rank card config.'
            });
        }
    }

    if (req.method === 'GET' && req.url.startsWith('/api/leaderboard')) {
        try {
            const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const stat = (parsedUrl.searchParams.get('stat') || 'Kills').trim();
            console.log('[API Leaderboard]', { stat });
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
                return sendJson(res, headers, 400, { success: false, error: 'Unsupported leaderboard stat.' });
            }

            const entries = await fetchPlayFabLeaderboard(stat);
            return sendJson(res, headers, 200, { success: true, entries });
        } catch (err) {
            console.error('[API Leaderboard Error]:', err);
            return sendJson(res, headers, 500, { success: false, error: 'Failed to load leaderboard.' });
        }
    }

    if (req.method === 'GET' && req.url.startsWith('/auth/meta/callback')) {
        const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const code = parsedUrl.searchParams.get('code') || '';
        const state = parsedUrl.searchParams.get('state') || '';
        const discordId = parsedUrl.searchParams.get('discord_id') || '';
        const oauthError = parsedUrl.searchParams.get('error_description') || parsedUrl.searchParams.get('error');
        console.log('[Meta Callback GET]', { hasCode: Boolean(code), state, discordId, oauthError });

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
            console.error('[Meta Callback Error]:', err);
            res.writeHead(500, { ...headers, 'Content-Type': 'text/plain' });
            return res.end(`Linking error: ${err.message}`);
        }
    }

    if (req.method === 'POST' && req.url === '/api/login-server-custom-id') {
        try {
            const { discordId, customId } = await readJsonBody(req);
            const cleanId = String(discordId || '').replace(/\D/g, '').trim();
            const expectedCustomId = String(customId || `Discord_${cleanId}`).trim();
            console.log('[API login-server-custom-id]', { cleanId, expectedCustomId });

            if (!cleanId) {
                return sendJson(res, headers, 400, { success: false, error: 'Missing discordId.' });
            }

            const { user, reason, playFabId } = await getPlayFabUserByDiscordId(cleanId);
            if (!user) {
                return sendJson(res, headers, 404, {
                    success: false,
                    customId: expectedCustomId,
                    error: reason === 'ACCOUNT_NOT_FOUND'
                        ? `PlayFab account ${playFabId} not found for ${expectedCustomId}.`
                        : `No linked PlayFab account found for ${expectedCustomId}.`
                });
            }

            return sendJson(res, headers, 200, {
                success: true,
                discordId: cleanId,
                playFabId: user.PlayFabId,
                customId: expectedCustomId,
                displayName: user.TitleInfo?.DisplayName || null
            });
        } catch (err) {
            console.error('[API Login Server Custom ID Error]:', err);
            return sendJson(res, headers, 500, { success: false, error: err.message });
        }
    }

    if (req.method === 'POST' && req.url === '/api/game-log') {
        try {
            const body = await readJsonBody(req);
            const normalizedType = String(body.eventType || '').trim().toLowerCase();
            console.log('[API game-log]', { guildId: body.guildId, eventType: normalizedType, playFabId: body.playFabId });

            if (!GAME_LOG_EVENTS.has(normalizedType)) {
                return sendJson(res, headers, 400, {
                    success: false,
                    error: `Invalid eventType. Allowed Game Log events: ${[...GAME_LOG_EVENTS].join(', ')}.`
                });
            }

            const targetGuilds = body.guildId
                ? [await client.guilds.fetch(body.guildId).catch(() => null)].filter(Boolean)
                : [...client.guilds.cache.values()];

            const logPayload = {
                playFabId: body.playFabId,
                displayName: body.displayName,
                discordId: body.discordId,
                reason: body.reason,
                duration: body.duration,
                moderator: body.moderator,
                source: body.source,
                roomName: body.roomName,
                serverRegion: body.serverRegion,
                streakCount: body.streakCount,
                flagType: body.flagType,
                confidence: body.confidence,
                details: body.details
            };

            for (const g of targetGuilds) {
                await sendGameLog(g, normalizedType, logPayload);
            }

            if (normalizedType === 'kick' || normalizedType === 'logout') {
                const count = recordDisconnectAndCheckStreak(body.playFabId, body.roomName || 'global');
                if (count >= 3) {
                    for (const g of targetGuilds) {
                        await sendGameLog(g, 'disconnect_streak', {
                            playFabId: body.playFabId,
                            displayName: body.displayName,
                            discordId: body.discordId,
                            roomName: body.roomName,
                            serverRegion: body.serverRegion,
                            source: body.source || 'unity-server',
                            streakCount: count,
                            reason: body.reason || 'Repeated disconnect/kick streak detected'
                        });
                    }
                }
            }

            return sendJson(res, headers, 200, { success: true });
        } catch (err) {
            console.error('[API Game Log Error]:', err);
            return sendJson(res, headers, 500, { success: false, error: err.message });
        }
    }

    if (req.method === 'POST' && req.url === '/api/client-logs') {
        try {
            const payload = await readJsonBody(req, 256 * 1024);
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
            return sendJson(res, headers, 400, { ok: false, error: err.message });
        }
    }

    if (req.method === 'POST' && req.url === '/auth/meta/callback/fragment') {
        try {
            const { hash, discordId } = await readJsonBody(req);
            console.log('[Meta Fragment POST]', { discordId, hasHash: Boolean(hash) });
            const decoded = decodeMetaHashPayload(hash);
            const result = await completeMetaCallback({
                code: decoded?.code || '',
                orgScopedId: decoded?.org_scoped_id || '',
                state: decoded?.state || '',
                discordId: discordId || ''
            });
            return sendJson(res, headers, result.ok ? 200 : result.status, result);
        } catch (err) {
            console.error('[Meta Fragment Error]:', err);
            return sendJson(res, headers, 400, { ok: false, error: err.message });
        }
    }

    if (req.method === 'POST' && req.url === '/auth/link/meta') {
        try {
            const { discordId, orgScopedId, hash, redirectUrl } = await readJsonBody(req);
            console.log('[Auth Link Meta]', { discordId, orgScopedId, hasHash: Boolean(hash) });
            let resolvedOrgId = orgScopedId ? String(orgScopedId).trim() : '';

            if (!resolvedOrgId && hash) {
                const decoded = decodeMetaHashPayload(hash);
                resolvedOrgId = decoded?.org_scoped_id ? String(decoded.org_scoped_id).trim() : '';
            }

            if (!discordId || !resolvedOrgId) {
                return sendJson(res, headers, 400, { ok: false, error: 'Missing discordId or orgScopedId.' });
            }

            const linkRes = await resolvePlayFabIdForMetaLink(resolvedOrgId);
            if (!linkRes.success) {
                return sendJson(res, headers, 401, { ok: false, linked: false, error: linkRes.error });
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
                return sendJson(res, headers, 404, { ok: false, linked: false, error: 'Discord user not found.' });
            }

            const linkEmbed = await finalizeDiscordLink(
                guild,
                member,
                discordUser,
                linkRes.playFabId,
                `Meta (${linkRes.customId})`
            );

            const isConflict = Boolean(linkEmbed?.data?.title?.startsWith('❌'));
            await discordUser.send({ embeds: [linkEmbed] }).catch(() => {});

            if (isConflict) {
                return sendJson(res, headers, 409, {
                    ok: false,
                    linked: false,
                    alreadyLinked: true,
                    playFabId: linkRes.playFabId,
                    customId: linkRes.customId,
                    error: linkEmbed.data.description
                });
            }

            const targetRedirect = (typeof redirectUrl === 'string' && redirectUrl.trim())
                ? redirectUrl.trim()
                : DEFAULT_LINK_REDIRECT;

            return sendJson(res, headers, 200, {
                ok: true,
                linked: true,
                message: `Linked ${discordUser.username} to PlayFab ID ${linkRes.playFabId}.`,
                playFabId: linkRes.playFabId,
                customId: linkRes.customId,
                redirectUrl: targetRedirect
            });
        } catch (err) {
            console.error('[Auth Link Meta Error]:', err);
            return sendJson(res, headers, 500, { ok: false, linked: false, error: err.message });
        }
    }

    if (req.method === 'GET' && req.url.startsWith('/api/user-info')) {
        try {
            const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const discordId = String(parsedUrl.searchParams.get('discordId') || '').replace(/\D/g, '').trim();
            const guildId = String(parsedUrl.searchParams.get('guildId') || DEFAULT_GUILD_ID).trim();
            console.log('[API user-info]', { discordId, guildId });
            if (!discordId) {
                return sendJson(res, headers, 400, { success: false, linked: false, inGuild: null, error: 'Missing discordId.' });
            }

            let inGuild = null;
            const guild = guildId ? await client.guilds.fetch(guildId).catch(() => null) : null;
            if (guild) {
                const member = await guild.members.fetch(discordId).catch(() => null);
                inGuild = Boolean(member);
            }

            const { user, reason, playFabId } = await getPlayFabUserByDiscordId(discordId);
            if (!user) {
                return sendJson(res, headers, 200, {
                    success: false,
                    linked: false,
                    inGuild,
                    reason,
                    playFabId: playFabId || null
                });
            }

            return sendJson(res, headers, 200, {
                success: true,
                linked: true,
                inGuild,
                playFabId: user.PlayFabId,
                displayName: user.TitleInfo?.DisplayName || null
            });
        } catch (err) {
            console.error('[API user-info Error]:', err);
            return sendJson(res, headers, 500, { success: false, linked: false, inGuild: null, error: err.message });
        }
    }

    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' });
    res.end('VBR Assistant Coach Bot is running 24/7!');
}).listen(PORT, () => {
    console.log(`🌐 Webhook server listening on port ${PORT}`);
});

setInterval(() => {
    const renderAppUrl = process.env.RENDER_EXTERNAL_URL;
    if (!renderAppUrl) return;
    const requester = renderAppUrl.startsWith('https') ? https : http;
    requester.get(renderAppUrl, (res) => {
        console.log(`[Heartbeat] Ping sent - Status: ${res.statusCode}`);
    }).on('error', (err) => console.error(`[Heartbeat Error] ${err.message}`));
}, 300000);

const commands = [
    new SlashCommandBuilder().setName('about').setDescription('Displays information about Volleyball Revengers and development status'),
    new SlashCommandBuilder().setName('info').setDescription('Generates a categorized listing of all slash commands'),
    new SlashCommandBuilder().setName('website').setDescription('Get the official Volleyball Revengers website link'),
    new SlashCommandBuilder()
        .setName('customize-card')
        .setDescription('Open the Rank Card Customizer with your Discord ID prefilled'),
    new SlashCommandBuilder()
        .setName('level')
        .setDescription('View XP, level, rank, milestone progress, and rendered rank card')
        .addUserOption((opt) =>
            opt.setName('user')
                .setDescription('Discord user to inspect (optional)')
                .setRequired(false)
        ),
    new SlashCommandBuilder()
        .setName('leaderboard')
        .setDescription('View the Top 10 players in a specific leaderboard category')
        .addStringOption((opt) =>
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
    new SlashCommandBuilder().setName('link').setDescription('Link your Discord account using Meta sign-in or an in-game 6-digit code'),
    new SlashCommandBuilder()
        .setName('unlink-meta')
        .setDescription('Unlink your Discord account from your VBR / Meta PlayFab account'),
    new SlashCommandBuilder()
        .setName('is-linked')
        .setDescription('Check if a Discord account is linked to PlayFab')
        .addUserOption((opt) => opt.setName('target').setDescription('Discord user to check (optional)').setRequired(false)),
    new SlashCommandBuilder()
        .setName('check-status')
        .setDescription('Check a player’s in-game status')
        .addUserOption((opt) => opt.setName('target').setDescription('Discord user to check status for').setRequired(true)),
    new SlashCommandBuilder()
        .setName('account')
        .setDescription('View profile, stats, and physical attributes')
        .addUserOption((opt) => opt.setName('target').setDescription('Player profile to view (optional)').setRequired(false)),
    new SlashCommandBuilder().setName('club-info').setDescription('Learn information about what clubs are in Volleyball Revengers'),
    new SlashCommandBuilder().setName('nt-info').setDescription('Learn about the National Tournament'),
    new SlashCommandBuilder().setName('online-players').setDescription('Show current global online player count'),
    new SlashCommandBuilder()
        .setName('ban-player')
        .setDescription('Bans a player in-game via PlayFab ID')
        .addStringOption((opt) => opt.setName('player').setDescription('PlayFab ID only').setRequired(true))
        .addStringOption((opt) => opt.setName('duration').setDescription('Ban duration in hours').setRequired(true))
        .addStringOption((opt) => opt.setName('reason').setDescription('Reason for in-game ban').setRequired(true)),
    new SlashCommandBuilder()
        .setName('mute-player')
        .setDescription('Bans a player from in-game Voice Chat via PlayFab ID')
        .addStringOption((opt) => opt.setName('player').setDescription('PlayFab ID only').setRequired(true))
        .addStringOption((opt) => opt.setName('duration').setDescription('Mute duration in hours').setRequired(true))
        .addStringOption((opt) => opt.setName('reason').setDescription('Reason for VC mute').setRequired(true)),
    new SlashCommandBuilder()
        .setName('lookup')
        .setDescription('Looks up a player by Username (partial list), Discord Mention, or PlayFab ID')
        .addStringOption((opt) => opt.setName('player').setDescription('Username, Discord @mention/ID, or PlayFab ID').setRequired(true)),
    new SlashCommandBuilder()
        .setName('staff-break')
        .setDescription('Puts you on break and notifies the staff breaks channel')
        .addStringOption((opt) => opt.setName('duration').setDescription('Duration of break').setRequired(true))
        .addStringOption((opt) => opt.setName('reason').setDescription('Reason for break').setRequired(true)),
    new SlashCommandBuilder()
        .setName('settings')
        .setDescription('Manage server settings, channels, roles, and event logging'),
    new SlashCommandBuilder()
        .setName('report')
        .setDescription('Report a community member for Discord server infractions or misconduct')
        .addUserOption((opt) => opt.setName('user').setDescription('The Discord member you are reporting').setRequired(true))
        .addStringOption((opt) =>
            opt.setName('reason')
                .setDescription('Enter the reason why you are reporting this member')
                .setRequired(true)
                .setMaxLength(1000)
        ),
    new SlashCommandBuilder()
        .setName('msg')
        .setDescription('Sends custom message (Admin Only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addChannelOption((opt) => opt.setName('channel').setDescription('Target channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
        .addStringOption((opt) => opt.setName('message').setDescription('Message text').setRequired(true))
].map((cmd) => cmd.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN);

(async () => {
    try {
        console.log('Registering slash commands...', { count: commands.length });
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
    console.log('[CloudScript] Calling', { functionName, playFabId });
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
                console.log('[CloudScript] Success', { functionName });
                resolve(result.data.FunctionResult);
            }
        });
    });
}

function pruneExpiredMetaStates() {
    const now = Date.now();
    for (const [k, v] of pendingMetaAuthStates.entries()) {
        if (!v || v.expiresAt < now) pendingMetaAuthStates.delete(k);
    }
    for (const [k, v] of pendingMetaAuthByDiscord.entries()) {
        if (!v || v.expiresAt < now) pendingMetaAuthByDiscord.delete(k);
    }
}

function decodeMetaHashPayload(rawHash) {
    if (!rawHash) return null;
    const cleaned = String(rawHash).trim().replace(/^#/, '');
    return cleaned.startsWith('{')
        ? JSON.parse(cleaned)
        : JSON.parse(
            Buffer.from(
                cleaned.replace(/-/g, '+').replace(/_/g, '/') +
                '='.repeat((4 - (cleaned.length % 4)) % 4),
                'base64'
            ).toString('utf8')
        );
}

function resolvePendingMetaAuth(state) {
    pruneExpiredMetaStates();
    console.log('[MetaAuth] Resolving state', { state, pendingStates: pendingMetaAuthStates.size, pendingDiscord: pendingMetaAuthByDiscord.size });

    if (state && pendingMetaAuthStates.has(state)) {
        const entry = pendingMetaAuthStates.get(state);
        pendingMetaAuthStates.delete(state);
        if (entry?.discordId) pendingMetaAuthByDiscord.delete(entry.discordId);
        return entry;
    }

    if (state) {
        const match = state.match(/^(\d{17,20})(?:_|$)/);
        if (match && pendingMetaAuthByDiscord.has(match[1])) {
            const entry = pendingMetaAuthByDiscord.get(match[1]);
            pendingMetaAuthByDiscord.delete(match[1]);
            return entry;
        }
    }

    if (pendingMetaAuthByDiscord.size === 1) {
        const [onlyKey, entry] = [...pendingMetaAuthByDiscord.entries()][0];
        pendingMetaAuthByDiscord.delete(onlyKey);
        return entry;
    }

    return null;
}

function httpJsonRequest(method, urlString, bodyObj = null, extraHeaders = {}) {
    console.log('[HTTPS JSON]', { method, urlString });
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const payload = bodyObj ? JSON.stringify(bodyObj) : null;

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
            res.on('data', (chunk) => { raw += chunk; });
            res.on('end', () => {
                try {
                    const parsed = raw ? JSON.parse(raw) : {};
                    if (res.statusCode >= 400) {
                        return reject(new Error(parsed.error?.message || parsed.errorMessage || `HTTP ${res.statusCode}`));
                    }
                    resolve(parsed);
                } catch (err) {
                    reject(err);
                }
            });
        });

        req.on('error', reject);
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
    return `https://auth.oculus.com/sso/?${params.toString()}`;
}

async function exchangeMetaCodeForUser(code) {
    const tokenRes = await httpJsonRequest('POST', 'https://graph.meta.com/oauth/access_token', {
        client_id: process.env.META_APP_ID,
        client_secret: process.env.META_APP_SECRET,
        redirect_uri: process.env.META_REDIRECT_URI,
        grant_type: 'authorization_code',
        code
    });
    if (!tokenRes.access_token) throw new Error('Meta OAuth did not return an access token.');

    const meRes = await httpJsonRequest(
        'GET',
        `https://graph.meta.com/me?fields=id,name&access_token=${encodeURIComponent(tokenRes.access_token)}`
    );
    if (!meRes.id) throw new Error('Meta profile response did not contain a Meta ID.');
    return { metaId: String(meRes.id), metaName: meRes.name || null };
}

function getPlayFabUserByDiscordId(discordId) {
    console.log('[PlayFab Lookup] By DiscordId', { discordId });
    return new Promise((resolve) => {
        try {
            const cleanDiscordId = String(discordId).replace(/['"]+/g, '').trim();
            if (!cleanDiscordId) return resolve({ user: null, reason: 'NOT_LINKED' });

            const key = `DiscordUserMap_${cleanDiscordId}`;
            PlayFabServer.GetTitleInternalData({ Keys: [key] }, (error, result) => {
                if (error) {
                    console.error('[PlayFab] GetTitleInternalData failed:', error.errorMessage || error);
                    return resolve({ user: null, reason: 'LOOKUP_ERROR' });
                }

                const mappedPlayFabId = String(result?.data?.Data?.[key] || '').trim();
                if (!mappedPlayFabId) return resolve({ user: null, reason: 'NOT_LINKED' });

                PlayFabServer.GetUserAccountInfo({ PlayFabId: mappedPlayFabId }, (accErr, accResult) => {
                    if (accErr || !accResult?.data?.UserInfo) {
                        console.warn('[PlayFab] UserInfo missing', { mappedPlayFabId, accErr: accErr?.errorMessage });
                        return resolve({ user: null, reason: 'ACCOUNT_NOT_FOUND', playFabId: mappedPlayFabId });
                    }
                    resolve({ user: accResult.data.UserInfo, reason: 'SUCCESS', playFabId: mappedPlayFabId });
                });
            });
        } catch (err) {
            console.error('[PlayFab] getPlayFabUserByDiscordId exception:', err);
            resolve({ user: null, reason: 'LOOKUP_ERROR' });
        }
    });
}

async function getLinkedDiscordIdForPlayFab(playFabId) {
    const playerData = await getPlayerData(playFabId);
    const value = playerData?.DiscordUserId?.Value;
    return value ? String(value).trim() : null;
}

function linkDiscordCustomIdToMasterAccount(playFabId, discordId) {
    const discordCustomId = `Discord_${String(discordId).trim()}`;
    console.log('[PlayFab Link] LinkServerCustomId', { playFabId, discordCustomId });
    return new Promise((resolve) => {
        PlayFabServer.LinkServerCustomId({
            PlayFabId: String(playFabId),
            ServerCustomId: discordCustomId,
            ForceLink: false
        }, (err) => {
            if (err) {
                console.error('[MetaDebug] LinkServerCustomId failed:', err.errorMessage || err.message || err);
                return resolve(false);
            }
            resolve(true);
        });
    });
}

async function finalizeDiscordLink(guild, member, user, playFabId, sourceLabel) {
    const cleanDiscordId = String(user.id).trim();
    const cleanPlayFabId = String(playFabId).trim();
    console.log('[FinalizeLink] Start', { cleanDiscordId, cleanPlayFabId, sourceLabel });

    const existingForDiscord = await getPlayFabUserByDiscordId(cleanDiscordId);
    if (existingForDiscord.playFabId && existingForDiscord.playFabId !== cleanPlayFabId) {
        const embed = new EmbedBuilder()
            .setTitle('❌ Discord Account Already Linked')
            .setDescription(
                `Your Discord account is already linked to VBR account \`${existingForDiscord.playFabId}\`.\n`
            )
            .setColor('#FF4B4B')
            .setFooter({ text: 'Volleyball Revengers • Profile Linker' });

        await sendGameLog(guild, 'link_conflict', {
            playFabId: cleanPlayFabId,
            discordId: cleanDiscordId,
            displayName: user.username,
            source: sourceLabel,
            reason: `Discord already linked to ${existingForDiscord.playFabId}`
        });
        return embed;
    }

    const existingDiscordForPlayFab = await getLinkedDiscordIdForPlayFab(cleanPlayFabId);
    if (existingDiscordForPlayFab && existingDiscordForPlayFab !== cleanDiscordId) {
        const embed = new EmbedBuilder()
            .setTitle('❌ VBR Account Already Linked')
            .setDescription(
                `This VBR account (\`${cleanPlayFabId}\`) is already linked to another Discord account (<@${existingDiscordForPlayFab}>).\n`
            )
            .setColor('#FF4B4B')
            .setFooter({ text: 'Volleyball Revengers • Profile Linker' });

        await sendGameLog(guild, 'link_conflict', {
            playFabId: cleanPlayFabId,
            discordId: cleanDiscordId,
            displayName: user.username,
            source: sourceLabel,
            reason: `PlayFab already linked to ${existingDiscordForPlayFab}`
        });
        return embed;
    }

    const discordLinked = await linkDiscordCustomIdToMasterAccount(cleanPlayFabId, cleanDiscordId);
    if (!discordLinked) {
        const embed = new EmbedBuilder()
            .setTitle('❌ Link Conflict')
            .setDescription(
                'Could not link this account because either this Discord account or this VBR account is already linked to another profile.'
            )
            .setColor('#FF4B4B')
            .setFooter({ text: 'Volleyball Revengers • Profile Linker' });

        await sendGameLog(guild, 'link_conflict', {
            playFabId: cleanPlayFabId,
            discordId: cleanDiscordId,
            displayName: user.username,
            source: sourceLabel,
            reason: 'LinkServerCustomId rejected (ForceLink: false)'
        });
        return embed;
    }

    await Promise.all([
        new Promise((resolve, reject) => {
            PlayFabServer.SetTitleInternalData({
                Key: `DiscordUserMap_${cleanDiscordId}`,
                Value: cleanPlayFabId
            }, (error, result) => {
                if (error) {
                    return reject(new Error(error.errorMessage || JSON.stringify(error)));
                }
                resolve(result);
            });
        }),
        new Promise((resolve, reject) => {
            PlayFabServer.UpdateUserData({
                PlayFabId: cleanPlayFabId,
                Data: { DiscordUserId: cleanDiscordId }
            }, (error, result) => {
                if (error) {
                    return reject(new Error(error.errorMessage || JSON.stringify(error)));
                }
                resolve(result);
            });
        })
    ]);

    if (guild && member) {
        const config = await getGuildConfig(guild.id);
        if (config.verifiedRoleId) await member.roles.add(config.verifiedRoleId).catch(() => {});
        if (config.unverifiedRoleId) await member.roles.remove(config.unverifiedRoleId).catch(() => {});
        await deleteVerificationMessageByUser(guild, cleanDiscordId, 0);
    }

    let pendingNote = '';
    if (guild) {
        const xpData = await getUserXP(guild.id, cleanDiscordId);
        const owedCoins = Number(xpData.pendingAeroCoins) || 0;
        if (owedCoins > 0 && await rewardAeroCoins(cleanPlayFabId, owedCoins)) {
            xpData.pendingAeroCoins = 0;
            await saveUserXP(guild.id, cleanDiscordId, xpData);
            pendingNote = `\n💰 **Claimed Pending Rewards:** +${owedCoins.toLocaleString()} Aero-Coins granted.`;
        }
    }

    await sendGameLog(guild, 'account_linked', {
        playFabId: cleanPlayFabId,
        discordId: cleanDiscordId,
        displayName: user.username,
        source: sourceLabel
    });

    console.log('[FinalizeLink] Success', { cleanDiscordId, cleanPlayFabId });
    return new EmbedBuilder()
        .setTitle('🎉 Account Linked!')
        .setDescription(`Linked **${user.username}** via **${sourceLabel}** to PlayFab ID \`${cleanPlayFabId}\`.${pendingNote}`)
        .setColor('#00FF7F')
        .setFooter({ text: 'Volleyball Revengers • Profile Linker' });
}

async function unlinkDiscordAccount(playFabId, discordId, guildId = null) {
    const cleanPlayFabId = String(playFabId).trim();
    const cleanDiscordId = String(discordId).trim();
    const discordCustomId = `Discord_${cleanDiscordId}`;
    console.log('[Unlink] Start', { cleanPlayFabId, cleanDiscordId, guildId });

    if (typeof PlayFabServer.UnlinkServerCustomId === 'function') {
        await new Promise((resolve) => {
            PlayFabServer.UnlinkServerCustomId({
                PlayFabId: cleanPlayFabId,
                ServerCustomId: discordCustomId
            }, () => resolve());
        });
    }

    await Promise.all([
        new Promise((resolve, reject) => {
            PlayFabServer.SetTitleInternalData({
                Key: `DiscordUserMap_${cleanDiscordId}`,
                Value: ''
            }, (error, result) => {
                if (error) return reject(new Error(error.errorMessage || JSON.stringify(error)));
                resolve(result);
            });
        }),
        new Promise((resolve, reject) => {
            PlayFabServer.UpdateUserData({
                PlayFabId: cleanPlayFabId,
                Data: { DiscordUserId: null }
            }, (error, result) => {
                if (error) return reject(new Error(error.errorMessage || JSON.stringify(error)));
                resolve(result);
            });
        })
    ]);

    userXPCache.delete(cleanDiscordId);
    if (guildId) userXPCache.delete(`${guildId}_${cleanDiscordId}`);
}

async function deleteVerificationMessageByUser(guild, userId, delayMs = 0) {
    if (!userId) return;
    const record = pendingVerificationMessages.get(String(userId));
    if (!record) return;

    const runDelete = async () => {
        const current = pendingVerificationMessages.get(String(userId));
        if (!current || current.messageId !== record.messageId) return;

        try {
            const targetGuild = guild || (current.guildId ? await client.guilds.fetch(current.guildId).catch(() => null) : null);
            if (!targetGuild) return;

            const config = await getGuildConfig(targetGuild.id);
            const channelId = config.verificationChannelId || current.channelId;
            if (!channelId) return;

            const channel = await targetGuild.channels.fetch(channelId).catch(() => null);
            if (!channel || !channel.isTextBased()) return;

            const msg = await channel.messages.fetch(current.messageId).catch(() => null);
            if (msg && msg.deletable !== false) {
                await msg.delete();
                console.log('[Verify] Deleted verification message', { userId, messageId: record.messageId });
            }
        } catch (err) {
            if (err?.code !== 10008 && err?.code !== 50013) {
                console.warn('[Verify] Failed to delete verification message:', err?.message || err);
            }
        } finally {
            pendingVerificationMessages.delete(String(userId));
        }
    };

    if (delayMs > 0) {
        setTimeout(runDelete, delayMs);
    } else {
        await runDelete();
    }
}

async function resolvePlayFabIdForMetaLink(orgScopedId) {
    const cleanId = String(orgScopedId).trim().replace(/^Meta_/i, '');
    const customId = `Meta_${cleanId}`;
    const titleId = process.env.PLAYFAB_TITLE_ID;
    console.log('[MetaLink] Resolving PlayFabId', { customId });

    try {
        const res = await httpJsonRequest(
            'POST',
            `https://${titleId}.playfabapi.com/Client/LoginWithCustomID`,
            { TitleId: titleId, CustomId: customId, CreateAccount: false }
        );
        const playFabId = res?.data?.PlayFabId || null;
        if (!playFabId) {
            return { success: false, customId, error: 'Login failed: PlayFab account not found.' };
        }
        return { success: true, customId, playFabId };
    } catch (err) {
        return { success: false, customId, error: `Login failed: ${err.message}` };
    }
}

async function completeMetaCallback({ code, orgScopedId, state = '', discordId = '' }) {
    console.log('[MetaCallback] Start', { hasCode: Boolean(code), orgScopedId, state, discordId });
    let metaOrgId = orgScopedId ? String(orgScopedId).trim() : '';

    if (!metaOrgId && code) {
        const exchanged = await exchangeMetaCodeForUser(code);
        metaOrgId = exchanged.metaId;
    }

    if (!metaOrgId) {
        throw new Error('Login failed: missing org_scoped_id and authorization code from Meta SSO.');
    }

    const linkRes = await resolvePlayFabIdForMetaLink(metaOrgId);
    if (!linkRes.success) {
        return {
            ok: false,
            linked: false,
            status: 401,
            error: `Login failed for ${linkRes.customId}: ${linkRes.error}`
        };
    }

    const pending = resolvePendingMetaAuth(state);
    const resolvedDiscordId = String(pending?.discordId || discordId || '').trim();
    let isConflict = false;
    let statusMessage = 'Meta account verified, but no Discord ID was attached to complete linking.';

    if (resolvedDiscordId) {
        const guild = pending?.guildId ? await client.guilds.fetch(pending.guildId).catch(() => null) : null;
        const member = guild ? await guild.members.fetch(resolvedDiscordId).catch(() => null) : null;
        const discordUser = member?.user || await client.users.fetch(resolvedDiscordId).catch(() => null);

        if (discordUser) {
            const linkEmbed = await finalizeDiscordLink(
                guild,
                member,
                discordUser,
                linkRes.playFabId,
                `Meta (${linkRes.customId})`
            );
            isConflict = Boolean(linkEmbed?.data?.title?.startsWith('❌'));
            statusMessage = linkEmbed?.data?.description || statusMessage;
            await discordUser.send({ embeds: [linkEmbed] }).catch(() => {});

            if (!isConflict) {
                await deleteVerificationMessageByUser(guild, resolvedDiscordId, 0);
            }
        }
    }

    if (isConflict) {
        return {
            ok: false,
            linked: false,
            alreadyLinked: true,
            status: 409,
            playFabId: linkRes.playFabId,
            customId: linkRes.customId,
            error: statusMessage
        };
    }

    const targetRedirect = (pending?.redirectUrl && String(pending.redirectUrl).trim())
        ? String(pending.redirectUrl).trim()
        : DEFAULT_LINK_REDIRECT;

    return {
        ok: true,
        linked: Boolean(resolvedDiscordId),
        message: statusMessage,
        status: 200,
        playFabId: linkRes.playFabId,
        customId: linkRes.customId,
        discordLinked: Boolean(resolvedDiscordId),
        redirectUrl: targetRedirect
    };
}

async function sendGameLog(guild, eventType, payload = {}) {
    if (!guild || !GAME_LOG_EVENTS.has(eventType)) return false;
    console.log('[GameLog] Sending', { guildId: guild.id, eventType, playFabId: payload?.playFabId });

    const {
        playFabId,
        displayName,
        discordId,
        reason,
        duration,
        moderator,
        source,
        roomName,
        serverRegion,
        streakCount,
        flagType,
        confidence,
        details
    } = payload;

    if (eventType === 'anticheat_flag' && !shouldEmitAnticheatLog(playFabId, flagType)) {
        return false;
    }

    const config = await getGuildConfig(guild.id);
    if (!config.logsChannelId) return false;

    const map = {
        login: { key: 'playerLoggedIn', title: '🟢 Player Logged In', color: '#57F287' },
        logout: { key: 'playerLoggedOff', title: '⚪ Player Logged Out', color: '#95A5A6' },
        ban: { key: 'playerBanned', title: '🔨 In-Game Ban', color: '#ED4245' },
        kick: { key: 'playerKicked', title: '👢 In-Game Kick', color: '#E67E22' },
        vc_ban: { key: 'playerVcBanned', title: '🎙️ In-Game VC Mute / Ban', color: '#E74C3C' },
        unban: { key: 'playerUnbanned', title: '🔓 In-Game Unban', color: '#57F287' },
        vc_unmute: { key: 'playerVcUnmuted', title: '🔊 In-Game VC Unmute', color: '#57F287' },
        ban_updated: { key: 'playerBanUpdated', title: '✏️ Ban Updated', color: '#FEE75C' },
        ban_expired: { key: 'playerBanExpired', title: '⌛ Ban Expired', color: '#95A5A6' },
        mute_updated: { key: 'playerMuteUpdated', title: '✏️ VC Mute Updated', color: '#FEE75C' },
        mute_expired: { key: 'playerMuteExpired', title: '⌛ VC Mute Expired', color: '#95A5A6' },
        account_linked: { key: 'accountLinked', title: '🔗 Account Linked', color: '#3498DB' },
        account_unlinked: { key: 'accountUnlinked', title: '⛓️‍💥 Account Unlinked', color: '#E67E22' },
        link_conflict: { key: 'linkConflict', title: '⚠️ Link Conflict Rejected (409)', color: '#ED4245' },
        disconnect_streak: { key: 'disconnectStreak', title: '📉 Repeated Kick / Disconnect Streak', color: '#E67E22' },
        anticheat_flag: { key: 'anticheatFlag', title: '🛡️ Anti-Cheat / Server Authority Flag', color: '#992D22' }
    };

    const meta = map[eventType];
    if (!meta || config.logSettings?.[meta.key] === false) return false;

    const channel = await guild.channels.fetch(config.logsChannelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const embed = new EmbedBuilder()
        .setTitle(meta.title)
        .setColor(meta.color)
        .addFields(
            { name: 'Player', value: displayName ? `**${displayName}**` : '*Unknown*', inline: true },
            { name: 'PlayFab ID', value: `\`${playFabId || 'Unknown'}\``, inline: true }
        )
        .setTimestamp();

    if (discordId) embed.addFields({ name: 'Discord', value: `<@${discordId}> (\`${discordId}\`)`, inline: true });
    if (duration) embed.addFields({ name: 'Duration', value: String(duration), inline: true });
    if (moderator) embed.addFields({ name: 'Moderator', value: String(moderator), inline: true });
    if (source) embed.addFields({ name: 'Source', value: `\`${source}\``, inline: true });
    if (roomName || serverRegion) {
        embed.addFields({
            name: 'Session',
            value: `${roomName ? `Room: \`${roomName}\`` : ''}${roomName && serverRegion ? ' • ' : ''}${serverRegion ? `Region: \`${serverRegion}\`` : ''}`,
            inline: true
        });
    }
    if (streakCount) embed.addFields({ name: 'Streak Count', value: `${streakCount} in 10m`, inline: true });
    if (flagType) embed.addFields({ name: 'Flag', value: `\`${flagType}\`${confidence ? ` (${confidence})` : ''}`, inline: true });
    if (reason) embed.addFields({ name: 'Reason', value: String(reason), inline: false });
    if (details) embed.addFields({ name: 'Details', value: String(details).slice(0, 1000), inline: false });

    await channel.send({ embeds: [embed] }).catch((err) => console.error('[GameLog] Send error:', err));
    return true;
}

function rewardAeroCoins(playFabId, amount) {
    const grantAmount = Math.max(0, Math.floor(Number(amount) || 0));
    if (!playFabId || grantAmount <= 0) return Promise.resolve(false);

    return new Promise((resolve) => {
        PlayFabServer.AddUserVirtualCurrency({
            PlayFabId: String(playFabId).trim(),
            VirtualCurrency: 'AC',
            Amount: grantAmount
        }, (error, result) => {
            if (error) {
                console.error('[PlayFab AC Grant Error]:', error.errorMessage || error);
                resolve(false);
            } else {
                console.log(`[PlayFab AC Grant] +${grantAmount} AC -> ${playFabId} (Balance: ${result?.data?.Balance})`);
                resolve(true);
            }
        });
    });
}

function fetchPlayFabLeaderboard(statisticName) {
    console.log('[Leaderboard Fetch]', { statisticName });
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
                console.log('[Leaderboard Fetch] Count:', result.data.Leaderboard.length);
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
            for (const s of result.data.Statistics || []) {
                stats[s.StatisticName] = s.Value;
            }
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

async function getGuildConfig(guildId) {
    if (!guildId) return getDefaultConfig();
    if (guildSettingsCache.has(guildId)) return guildSettingsCache.get(guildId);

    console.log('[GuildConfig GET]', { guildId });
    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({
            Keys: [`GuildConfig_${guildId}`]
        }, (error, result) => {
            const defaults = getDefaultConfig();
            let config = defaults;
            if (!error && result?.data?.Data?.[`GuildConfig_${guildId}`]) {
                try {
                    const parsed = JSON.parse(result.data.Data[`GuildConfig_${guildId}`]);
                    config = {
                        ...defaults,
                        ...parsed,
                        logSettings: { ...defaults.logSettings, ...(parsed.logSettings || {}) }
                    };
                    delete config.loginsLogoutsChannelId;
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
    const sanitized = { ...config };
    delete sanitized.loginsLogoutsChannelId;
    guildSettingsCache.set(guildId, sanitized);
    console.log('[GuildConfig SAVE]', { guildId });

    return new Promise((resolve) => {
        PlayFabServer.SetTitleInternalData({
            Key: `GuildConfig_${guildId}`,
            Value: JSON.stringify(sanitized)
        }, (error) => {
            if (error) console.error('[PlayFab Guild Config Save Error]:', error);
            resolve(!error);
        });
    });
}

async function sendGuildLog(guild, logKey, embed) {
    if (!guild || !ALLOWED_GUILD_LOG_KEYS.has(logKey)) return;
    const config = await getGuildConfig(guild.id);
    if (!config.logsChannelId) return;
    if (config.logSettings?.[logKey] === false) return;

    const channel = await guild.channels.fetch(config.logsChannelId).catch(() => null);
    if (channel && channel.isTextBased()) {
        await channel.send({ embeds: [embed] }).catch((err) => console.error('[GuildLog] Send error:', err));
    }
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
    console.log('[Verify] Granting verified role', { guildId: guild?.id, userId: user?.id });
    const config = await getGuildConfig(guild.id);
    if (config.unverifiedRoleId && member) {
        await member.roles.remove(config.unverifiedRoleId).catch(() => {});
    }
    if (config.verifiedRoleId && member) {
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
    const fmtBool = (b) => (b ? '✅' : '❌');
    const embed = new EmbedBuilder().setColor('#00FF7F').setTimestamp();

    if (category === 'main') {
        embed
            .setTitle('⚙️ Server Settings & Configuration Hub')
            .setDescription('Select a category below using the buttons to view or modify your server setup, roles, channels, and event logging preferences.')
            .addFields(
                { name: '🌐 General', value: `• **Prefix:** \`${config.prefix}\``, inline: true },
                { name: '🛡️ Moderation', value: `• **Staff Role:** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : 'Not Set'}\n• **Mod Role:** ${config.modRoleId ? `<@&${config.modRoleId}>` : 'Not Set'}`, inline: true },
                { name: '✅ Verification', value: `• **Verified:** ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'Not Set'}\n• **Channel:** ${config.verificationChannelId ? `<#${config.verificationChannelId}>` : 'Not Set'}`, inline: true }
            );
    } else if (category === 'roles') {
        embed
            .setTitle('🛡️ Roles Configuration')
            .setDescription('Select a role from the dropdown menu below to assign or update it.')
            .addFields({
                name: 'Current Roles',
                value: [
                    `• **Verified Role:** ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'Not Set'}`,
                    `• **Unverified Role:** ${config.unverifiedRoleId ? `<@&${config.unverifiedRoleId}>` : 'Not Set'}`,
                    `• **Staff Role:** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : 'Not Set'}`,
                    `• **Moderation Role:** ${config.modRoleId ? `<@&${config.modRoleId}>` : 'Not Set'}`,
                    `• **On-Break Role:** ${config.onBreakRoleId ? `<@&${config.onBreakRoleId}>` : 'Not Set'}`
                ].join('\n'),
                inline: false
            });
    } else if (category === 'channels') {
        embed
            .setTitle('📺 Channels Configuration')
            .setDescription('Select a channel from the dropdown menu below to assign or update it.')
            .addFields({
                name: 'Current Channels',
                value: [
                    `• **Verification:** ${config.verificationChannelId ? `<#${config.verificationChannelId}>` : 'Not Set'}`,
                    `• **Welcome:** ${config.welcomeChannelId ? `<#${config.welcomeChannelId}>` : 'Not Set'}`,
                    `• **Levels:** ${config.levelsChannelId ? `<#${config.levelsChannelId}>` : 'Not Set'}`,
                    `• **Reports:** ${config.reportsChannelId ? `<#${config.reportsChannelId}>` : 'Not Set'}`,
                    `• **Staff Breaks:** ${config.staffBreaksChannelId ? `<#${config.staffBreaksChannelId}>` : 'Not Set'}`,
                    `• **Logs:** ${config.logsChannelId ? `<#${config.logsChannelId}>` : 'Not Set'}`
                ].join('\n'),
                inline: false
            });
    } else if (category === 'ingame_logs') {
        const s = config.logSettings || {};
        embed.setTitle('🎮 In-Game Event Logs').addFields({
            name: 'Toggles',
            value: [
                `Login: ${fmtBool(s.playerLoggedIn)} | Logout: ${fmtBool(s.playerLoggedOff)}`,
                `Ban: ${fmtBool(s.playerBanned)} | Kick: ${fmtBool(s.playerKicked)} | VC Ban: ${fmtBool(s.playerVcBanned)}`,
                `Unban: ${fmtBool(s.playerUnbanned)} | VC Unmute: ${fmtBool(s.playerVcUnmuted)}`,
                `Ban Updated: ${fmtBool(s.playerBanUpdated)} | Ban Expired: ${fmtBool(s.playerBanExpired)}`,
                `Mute Updated: ${fmtBool(s.playerMuteUpdated)} | Mute Expired: ${fmtBool(s.playerMuteExpired)}`,
                `Linked: ${fmtBool(s.accountLinked)} | Unlinked: ${fmtBool(s.accountUnlinked)} | Conflict: ${fmtBool(s.linkConflict)}`,
                `Disconnect Streak: ${fmtBool(s.disconnectStreak)} | Anti-Cheat: ${fmtBool(s.anticheatFlag)}`
            ].join('\n'),
            inline: false
        });
    }

    return embed;
}

function generateSettingsActionRows() {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('settings_cat_main').setLabel('Hub').setStyle(ButtonStyle.Primary).setEmoji('🏠'),
            new ButtonBuilder().setCustomId('settings_cat_ingame_logs').setLabel('In-Game Logs').setStyle(ButtonStyle.Secondary).setEmoji('🎮')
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
                { label: 'General Logs Channel', value: 'logs', emoji: '📋' }
            ])
    );
}

async function checkPermission(interaction, requiredType) {
    if (!interaction.guild || !interaction.member) return false;

    const config = await getGuildConfig(interaction.guild.id);
    const member = interaction.member;

    if (interaction.guild.ownerId === member.id) return true;
    if (requiredType === 'owner') return false;

    if (requiredType === 'mod') {
        return member.permissions.has(PermissionFlagsBits.Administrator)
            || member.permissions.has(PermissionFlagsBits.BanMembers)
            || Boolean(config.modRoleId && member.roles.cache.has(config.modRoleId));
    }

    if (requiredType === 'staff') {
        return member.permissions.has(PermissionFlagsBits.Administrator)
            || member.permissions.has(PermissionFlagsBits.ModerateMembers)
            || Boolean(config.staffRoleId && member.roles.cache.has(config.staffRoleId))
            || Boolean(config.modRoleId && member.roles.cache.has(config.modRoleId));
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
        const title = reason === 'ACCOUNT_NOT_FOUND' ? '❓ Account Not Found' : '⚠️ Account Not Linked';
        const description = reason === 'ACCOUNT_NOT_FOUND'
            ? `Linked PlayFab ID \`${playFabId}\` could not be retrieved.`
            : isSelf
                ? 'You have not linked your Discord account yet! Use `/link` to link your account.'
                : `**${userToVerify.username}** has not linked their Discord account yet.`;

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

async function getGuildLevelLeaderboardEntries(guildId, maxHydrate = 100) {
    const entriesByUser = new Map();

    userXPCache.forEach((val, key) => {
        const [gId, uId] = key.split('_');
        if (gId === guildId && uId) {
            entriesByUser.set(uId, {
                userId: uId,
                xp: Number(val.xp) || 0,
                level: Number(val.level) || 0,
                pendingAeroCoins: Number(val.pendingAeroCoins) || 0
            });
        }
    });

    const titleData = await new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({}, (err, res) => {
            if (err || !res?.data?.Data) return resolve({});
            resolve(res.data.Data);
        });
    });

    const prefix = `LevelData_${guildId}_`;
    let hydrated = 0;
    for (const [key, raw] of Object.entries(titleData)) {
        if (!key.startsWith(prefix)) continue;
        const uId = key.slice(prefix.length);
        if (!uId || entriesByUser.has(uId)) continue;
        if (hydrated >= maxHydrate) break;

        try {
            const parsed = JSON.parse(raw);
            const entry = {
                userId: uId,
                xp: Number(parsed.xp) || 0,
                level: Number(parsed.level) || 0,
                pendingAeroCoins: Number(parsed.pendingAeroCoins) || 0
            };
            entriesByUser.set(uId, entry);
            userXPCache.set(`${guildId}_${uId}`, {
                xp: entry.xp,
                level: entry.level,
                pendingAeroCoins: entry.pendingAeroCoins,
                claimedMilestones: Array.isArray(parsed.claimedMilestones) ? parsed.claimedMilestones : []
            });
            hydrated += 1;
        } catch (_) {}
    }

    return [...entriesByUser.values()].sort((a, b) =>
        b.level !== a.level ? b.level - a.level : b.xp - a.xp
    );
}

const PLAYFAB_ID_REGEX = /^[A-Fa-f0-9]{14,16}$/;

function isValidPlayFabId(value) {
    return PLAYFAB_ID_REGEX.test(String(value || '').trim());
}

function getUserAccountByPlayFabId(playFabId) {
    return new Promise((resolve) => {
        PlayFabServer.GetUserAccountInfo({ PlayFabId: String(playFabId).trim() }, (err, res) => {
            if (err || !res?.data?.UserInfo) return resolve(null);
            resolve(res.data.UserInfo);
        });
    });
}

function fetchLeaderboardCandidateIds(statName, maxResults = 100) {
    return new Promise((resolve) => {
        PlayFabServer.GetLeaderboard({
            StatisticName: statName,
            StartPosition: 0,
            MaxResultsCount: maxResults
        }, (err, res) => {
            if (err || !Array.isArray(res?.data?.Leaderboard)) return resolve([]);
            resolve(res.data.Leaderboard.map((entry) => ({
                playFabId: entry.PlayFabId,
                displayName: entry.DisplayName || null
            })));
        });
    });
}

function fetchMappedDiscordPlayFabIds() {
    return new Promise((resolve) => {
        PlayFabServer.GetTitleInternalData({}, (err, res) => {
            if (err || !res?.data?.Data) return resolve([]);
            const entries = [];
            for (const [key, val] of Object.entries(res.data.Data)) {
                if (key.startsWith('DiscordUserMap_') && val) {
                    const discordId = key.replace('DiscordUserMap_', '');
                    entries.push({ playFabId: String(val).trim(), discordId });
                }
            }
            resolve(entries);
        });
    });
}

async function searchPlayFabUsersByUsername(query, limit = 15) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];

    const statsToScan = ['PlayerElo', 'Kills', 'Wins', 'MVP', 'Blocks', 'Assists', 'AeroCoins_Stat'];
    const [boardLists, linkedMaps] = await Promise.all([
        Promise.all(statsToScan.map((stat) => fetchLeaderboardCandidateIds(stat, 100))),
        fetchMappedDiscordPlayFabIds()
    ]);

    const candidateMap = new Map();
    for (const list of boardLists) {
        for (const item of list) {
            if (!item.playFabId) continue;
            candidateMap.set(item.playFabId, {
                playFabId: item.playFabId,
                displayName: item.displayName,
                discordId: candidateMap.get(item.playFabId)?.discordId || null
            });
        }
    }
    for (const mapEntry of linkedMaps) {
        if (!mapEntry.playFabId) continue;
        const existing = candidateMap.get(mapEntry.playFabId) || { playFabId: mapEntry.playFabId, displayName: null };
        existing.discordId = mapEntry.discordId;
        candidateMap.set(mapEntry.playFabId, existing);
    }

    const candidates = [...candidateMap.values()];
    const matches = [];

    const needsAccountFetch = [];
    for (const c of candidates) {
        if (c.displayName && c.displayName.toLowerCase().includes(q)) {
            matches.push(c);
        } else {
            needsAccountFetch.push(c);
        }
    }

    const BATCH_SIZE = 10;
    for (let i = 0; i < needsAccountFetch.length && matches.length < limit; i += BATCH_SIZE) {
        const batch = needsAccountFetch.slice(i, i + BATCH_SIZE);
        const accounts = await Promise.all(batch.map((b) => getUserAccountByPlayFabId(b.playFabId)));
        accounts.forEach((acc, idx) => {
            if (!acc) return;
            const name = acc.TitleInfo?.DisplayName || acc.Username || '';
            if (name.toLowerCase().includes(q)) {
                matches.push({
                    playFabId: acc.PlayFabId,
                    displayName: name || 'Unknown',
                    discordId: batch[idx].discordId || null
                });
            }
        });
    }

    return matches.slice(0, limit);
}

async function buildLookupDetailMessage(pfUser, fallbackDiscordId = null) {
    const [stats, userData] = await Promise.all([
        getPlayerStats(pfUser.PlayFabId),
        getPlayerData(pfUser.PlayFabId)
    ]);

    const displayName = pfUser.TitleInfo?.DisplayName || 'Unknown Player';
    const linkedDiscordId = userData.DiscordUserId?.Value || fallbackDiscordId || null;
    const presence = userData.PresenceStatus?.Value || 'Offline';
    const createdTs = pfUser.Created ? Math.floor(new Date(pfUser.Created).getTime() / 1000) : null;

    const LINE_DIVIDER = { name: '\u200B', value: '────────────────────', inline: false };

    const embed = new EmbedBuilder()
        .setTitle(`🔍 Player Profile • ${displayName} (${pfUser.PlayFabId})`)
        .setColor('#00D4FF')
        .addFields(
            LINE_DIVIDER,
            { name: '📡 Presence', value: `**${presence}**`, inline: true },
            LINE_DIVIDER,
            {
                name: '🔗 Linked Discord',
                value: linkedDiscordId ? `<@${linkedDiscordId}> (\`${linkedDiscordId}\`)` : '*Not Linked*',
                inline: false
            },
            LINE_DIVIDER,
            {
                name: '📈 Competitive Stats',
                value: [
                    `• **ELO:** \`${stats.PlayerElo ?? 0}\``,
                    `• **Matches:** \`${stats.MatchesPlayed ?? 0}\``,
                    `• **Wins:** \`${stats.Wins ?? 0}\``,
                    `• **MVPs:** \`${stats.MVP ?? 0}\``
                ].join('\n'),
                inline: true
            },
            LINE_DIVIDER,
            {
                name: '🏐 Box Score',
                value: [
                    `• **Kills:** \`${stats.Kills ?? 0}\``,
                    `• **Blocks:** \`${stats.Blocks ?? 0}\``,
                    `• **Assists:** \`${stats.Assists ?? 0}\``
                ].join('\n'),
                inline: true
            }
        )
        .setFooter({ text: 'Volleyball Revengers • Staff Lookup' })
        .setTimestamp();

    if (createdTs) {
        embed.spliceFields(1, 0, { name: '📅 Created', value: `<t:${createdTs}:R>`, inline: true });
    }

    return { embeds: [embed] };
}

process.on('unhandledRejection', (error) => console.error('[Unhandled Rejection]:', error));
process.on('uncaughtException', (error) => console.error('[Uncaught Exception]:', error));

client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;

    const guildId = message.guild.id;
    const userId = message.author.id;
    const key = `${guildId}_${userId}`;

    if (!isOnCooldown(messageXpCooldowns, key, XP_CONFIG.message.cooldownMs)) {
        const member = message.member || await message.guild.members.fetch(userId).catch(() => null);
        await awardXP(
            message.guild,
            member,
            message.author,
            XP_CONFIG.message.min,
            XP_CONFIG.message.max,
            'chat'
        );
    }

    const config = await getGuildConfig(guildId);
    const prefix = config.prefix || '!';
    if (!message.content.startsWith(prefix)) return;

    const args = message.content.slice(prefix.length).trim().split(/\s+/);
    const commandName = (args.shift() || '').toLowerCase();
    console.log('[PrefixCmd]', { guildId, userId, commandName });

    if (commandName === 'help' || commandName === 'info') {
        const helpEmbed = new EmbedBuilder()
            .setTitle('🏐 VBR Assistant Coach • Commands Menu')
            .setDescription(`Current prefix: \`${prefix}\` (Change using \`/settings\`)\nUse slash commands (\`/\`) or prefix commands (\`${prefix}\`).`)
            .addFields(
                { name: '👥 Player Commands', value: '`/about`, `/info`, `/level`, `/leaderboard`, `/rewards`, `/account`, `/is-linked`, `/check-status`, `/online-players`, `/report`' },
                { name: '🛡️ Staff & Moderation', value: '`/ban-player`, `/mute-player`, `/lookup`, `/staff-break`' },
                { name: '⚙️ Server Management', value: '`/settings`, `/msg`' }
            )
            .setColor('#1E90D8');

        await message.reply({ embeds: [helpEmbed] }).catch(() => {});
    }
});

client.on('messageReactionAdd', async (reaction, user) => {
    if (user.bot) return;

    if (reaction.partial) {
        reaction = await reaction.fetch().catch(() => null);
        if (!reaction) return;
    }
    if (reaction.message.partial) {
        await reaction.message.fetch().catch(() => null);
    }

    const guild = reaction.message.guild;
    const author = reaction.message.author;
    if (!guild || !author || author.bot) return;
    if (author.id === user.id) return;
    console.log('[ReactionAdd]', { guildId: guild.id, reactorId: user.id, authorId: author.id });

    const reactorKey = `${guild.id}_${user.id}`;
    if (!isOnCooldown(reactionXpCooldowns, reactorKey, XP_CONFIG.reaction.cooldownMs)) {
        const reactorMember = await guild.members.fetch(user.id).catch(() => null);
        await awardXP(guild, reactorMember, user, XP_CONFIG.reaction.min, XP_CONFIG.reaction.max, 'reactions');
    }

    const authorKey = `${guild.id}_${author.id}`;
    if (!isOnCooldown(reactionXpCooldowns, authorKey, XP_CONFIG.reaction.cooldownMs)) {
        const authorMember = await guild.members.fetch(author.id).catch(() => null);
        await awardXP(guild, authorMember, author, XP_CONFIG.reaction.min, XP_CONFIG.reaction.max, 'reactions');
    }
});

client.once('clientReady', () => {
    console.log(`🤖 VBR Assistant Coach online as ${client.user.tag}!`);
});

client.on('guildMemberAdd', async (member) => {
    console.log('[GuildMemberAdd]', { guildId: member.guild.id, userId: member.id });
    const config = await getGuildConfig(member.guild.id);

    if (config.unverifiedRoleId) {
        await member.roles.add(config.unverifiedRoleId).catch((err) => console.error('[Role Add Error]:', err));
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

            const verifyMessage = await channel
                .send({ content: `${member}`, embeds: [verifyEmbed], components: [row] })
                .catch(() => null);

            if (verifyMessage) {
                pendingVerificationMessages.set(member.id, {
                    guildId: member.guild.id,
                    channelId: channel.id,
                    messageId: verifyMessage.id,
                    expiresAt: Date.now() + 24 * 60 * 60 * 1000
                });
            }
        }
    }

    const logEmbed = new EmbedBuilder()
        .setTitle('📥 Member Joined')
        .setDescription(`${member.user.tag} (\`${member.id}\`) joined the server.`)
        .setColor('#00FF7F')
        .setTimestamp();
    await sendGuildLog(member.guild, 'memberJoined', logEmbed);
});

client.on('guildMemberRemove', async (member) => {
    console.log('[GuildMemberRemove]', { guildId: member.guild.id, userId: member.id });
    const logEmbed = new EmbedBuilder()
        .setTitle('📤 Member Left')
        .setDescription(`${member.user.tag} (\`${member.id}\`) left the server.`)
        .setColor('#FF4B4B')
        .setTimestamp();
    await sendGuildLog(member.guild, 'memberLeft', logEmbed);
});

client.on('interactionCreate', async (interaction) => {
    console.log('[Interaction]', {
        type: interaction.type,
        userId: interaction.user?.id,
        guildId: interaction.guild?.id,
        commandName: interaction.commandName || null,
        customId: interaction.customId || null
    });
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
            return interaction.editReply({ content: '⏰ Your CAPTCHA expired. Click **Verify Account** to try again.' });
        }

        if (typed !== entry.code) {
            return interaction.editReply({ content: `❌ Incorrect CAPTCHA (\`${typed}\`). Click **Verify Account** to try again.` });
        }

        pendingCaptchas.delete(interaction.user.id);

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('verify_link_meta_btn').setLabel('Link with Meta').setStyle(ButtonStyle.Primary).setEmoji('🥽'),
            new ButtonBuilder().setCustomId('verify_skip_link_btn').setLabel('Skip Linking').setStyle(ButtonStyle.Secondary).setEmoji('⏭️')
        );

        return interaction.editReply({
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
            return interaction.reply({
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

        return interaction.update({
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
        await deleteVerificationMessageByUser(interaction.guild, interaction.user.id, 0);
        return interaction.editReply({ embeds: [successEmbed], components: [] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'lookup_pick_player') {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const playFabId = interaction.values[0];
        const pfUser = await getUserAccountByPlayFabId(playFabId);
        if (!pfUser) {
            return interaction.editReply({ content: `❌ Could not load PlayFab account \`${playFabId}\`.` });
        }
        const detail = await buildLookupDetailMessage(pfUser);
        return interaction.editReply(detail);
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'link_method_select') {
        const method = interaction.values[0];

        if (method === 'meta') {
            if (!process.env.META_APP_ID || !process.env.META_REDIRECT_URI) {
                return interaction.reply({
                    content: '❌ Meta OAuth is not configured (`META_APP_ID` / `META_REDIRECT_URI` missing).',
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
                new ButtonBuilder().setLabel('Sign in with Meta').setStyle(ButtonStyle.Link).setURL(authUrl)
            );

            return interaction.update({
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
            return interaction.showModal(modal);
        }
    }

    if (interaction.isModalSubmit() && interaction.customId === 'link_code_modal') {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const rawCode = interaction.fields.getTextInputValue('link_code_input').trim();
        const cleanCode = rawCode.replace(/\D/g, '');

        if (cleanCode.length !== 6) {
            return interaction.editReply({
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
            return interaction.editReply({
                embeds: [
                    new EmbedBuilder()
                        .setTitle('❌ Link Failed')
                        .setDescription(`Could not link code \`${cleanCode}\`.\n**Log:** \`${reason}\``)
                        .setColor('#FF4B4B')
                ]
            });
        }

        const embed = await finalizeDiscordLink(interaction.guild, interaction.member, interaction.user, result.linkedPlayerId, 'In-Game Code');
        return interaction.editReply({ embeds: [embed] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'settings_nav_select') {
        const selectedCat = interaction.values[0];
        const dashboardConfig = await getGuildConfig(interaction.guild.id);
        const embed = generateSettingsEmbed(dashboardConfig, selectedCat);
        const rows = generateSettingsActionRows();

        if (selectedCat === 'roles') rows.push(generateRoleSelectRow());
        else if (selectedCat === 'channels') rows.push(generateChannelSelectRow());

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

        const roleKeyMap = {
            verified: 'verifiedRoleId',
            unverified: 'unverifiedRoleId',
            staff: 'staffRoleId',
            mod: 'modRoleId',
            break: 'onBreakRoleId'
        };
        if (roleKeyMap[roleType]) settingsConfig[roleKeyMap[roleType]] = roleId;

        await saveGuildConfig(interaction.guild.id, settingsConfig);
        return interaction.editReply({ content: `✅ Successfully assigned role <@&${roleId}> to **${roleType}**!` });
    }

    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('save_channel_picker_')) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const channelType = interaction.customId.replace('save_channel_picker_', '');
        const channelId = interaction.values[0];
        const settingsConfig = await getGuildConfig(interaction.guild.id);

        const channelKeyMap = {
            verification: 'verificationChannelId',
            welcome: 'welcomeChannelId',
            levels: 'levelsChannelId',
            reports: 'reportsChannelId',
            breaks: 'staffBreaksChannelId',
            logs: 'logsChannelId'
        };
        if (channelKeyMap[channelType]) settingsConfig[channelKeyMap[channelType]] = channelId;

        await saveGuildConfig(interaction.guild.id, settingsConfig);
        return interaction.editReply({ content: `✅ Successfully assigned channel <#${channelId}> to **${channelType}**!` });
    }

    if (interaction.isButton() && (interaction.customId.startsWith('report_claim_') || interaction.customId.startsWith('report_resolve_'))) {
        if (!await checkPermission(interaction, 'staff')) {
            return interaction.reply({ content: '❌ Only staff/moderators can update report cases.', flags: [MessageFlags.Ephemeral] });
        }

        const isResolve = interaction.customId.startsWith('report_resolve_');
        const currentEmbed = EmbedBuilder.from(interaction.message.embeds[0]);
        const caseId = interaction.customId.replace(/^report_(claim|resolve)_/, '').slice(-8).toUpperCase();

        currentEmbed
            .setColor(isResolve ? '#2ECC71' : '#F1C40F')
            .setFooter({
                text: `Case #${caseId} • ${isResolve ? `Resolved by ${interaction.user.tag}` : `Claimed by ${interaction.user.tag}`}`
            });

        const updatedRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(interaction.customId.replace('claim', 'claimed_noop'))
                .setLabel(isResolve ? 'Resolved' : `Claimed by ${interaction.user.username.slice(0, 18)}`)
                .setStyle(isResolve ? ButtonStyle.Success : ButtonStyle.Secondary)
                .setDisabled(true)
        );

        return interaction.update({ embeds: [currentEmbed], components: isResolve ? [updatedRow] : interaction.message.components });
    }

    const EPHEMERAL_COMMANDS = new Set([
        'ban-player',
        'mute-player',
        'lookup',
        'staff-break',
        'settings',
        'msg',
        'online-players',
        'report',
        'nt-info',
        'club-info',
        'link',
        'unlink-meta',
        'customize-card',
        'website',
        'about',
        'info'
    ]);

    if (!interaction.isChatInputCommand()) return;

    const isEphemeral = EPHEMERAL_COMMANDS.has(interaction.commandName);
    await interaction.deferReply(isEphemeral ? { flags: [MessageFlags.Ephemeral] } : {}).catch(() => {});
    const { commandName } = interaction;
    console.log('[SlashCmd]', { commandName, userId: interaction.user.id, guildId: interaction.guild?.id });

    try {
        if (commandName === 'about') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const aboutEmbed = new EmbedBuilder()
                .setTitle('🏐 About Volleyball Revengers')
                .setDescription('**Volleyball Revengers** is an immersive VR Volleyball title developed in Unity.\n\n⚠️ **Development Status Update:** Currently, active game feature updates are on pause to allow @lizardyness to focus on advancing **3D Modeling & Animation** skills. Development will resume stronger soon!')
                .setColor('#FF9900');
            return interaction.editReply({ embeds: [aboutEmbed] });
        }

        if (commandName === 'info') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const infoEmbed = new EmbedBuilder()
                .setTitle('🏐 VBR Assistant Coach • Slash Command Directory')
                .setDescription(`The server prefix is set to \`${config.prefix}\`. Below is the complete catalog of commands:`)
                .addFields(
                    { name: '👥 Public & Levels', value: '• `/about` — Game overview\n• `/info` — Slash directory\n• `/level` — Check server rank card\n• `/leaderboard` — View Top 10 leaderboards\n• `/rewards` — Locker Room perks\n• `/link` — Link Discord to PlayFab' },
                    { name: '🎉 Competitive & Info', value: '• `/club-info` — Club overview\n• `/nt-info` — National Tournament info\n• `/online-players` — Live online counter' }
                )
                .setColor('#00D4FF');
            return interaction.editReply({ embeds: [infoEmbed] });
        }

        if (commandName === 'website') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            return interaction.editReply({ content: '🌐 **Official VBR Website:** https://fpzard-eng.github.io/Volleyball-Revengers/home' });
        }

        if (commandName === 'customize-card') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const baseUrl = (process.env.RANK_CARD_URL || 'https://fpzard-eng.github.io/Volleyball-Revengers/card.html')
                .replace(/\/+$/, '');
            const url = new URL(baseUrl);
            url.searchParams.set('discordId', interaction.user.id);
            if (interaction.guild?.id) {
                url.searchParams.set('guildId', interaction.guild.id);
            }

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setLabel('Customize Rank Card')
                    .setStyle(ButtonStyle.Link)
                    .setURL(url.toString())
            );

            const embed = new EmbedBuilder()
                .setTitle('🎨 Rank Card Customizer')
                .setDescription(
                    'Click the button below to open `card.html` with your Discord ID prefilled.\n' +
                    'All styles, colors, custom HTTPS backgrounds, fit, focal point, and scrim options are unlocked.'
                )
                .setColor('#00D4FF')
                .setFooter({ text: 'Volleyball Revengers • Rank Cards' });

            return interaction.editReply({ embeds: [embed], components: [row] });
        }

        if (commandName === 'level') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const targetUser = interaction.options.getUser('user') || interaction.user;
            const guildId = interaction.guild.id;
            const userId = targetUser.id;
            console.log('[/level]', { guildId, userId });

            const [data, rankedEntries, rawCardConfig] = await Promise.all([
                getUserXP(guildId, userId),
                getGuildLevelLeaderboardEntries(guildId),
                getRankCardConfig(guildId, userId)
            ]);

            const cardConfig = {
                ...rawCardConfig,
                style: normalizeRankCardStyle(rawCardConfig?.style, rawCardConfig?.bgColor)
            };

            const neededXP = getXPForLevel(data.level);
            const rankPos = rankedEntries.findIndex((e) => e.userId === userId);
            const rankText = rankPos !== -1 ? `#${rankPos + 1}` : 'Unranked';

            const cardBuffer = await renderLevelRankCard({
                user: targetUser,
                level: data.level,
                xp: data.xp,
                neededXP,
                rankText,
                cardConfig
            });

            const rankCardAttachment = new AttachmentBuilder(cardBuffer, { name: `vbr-rank-${userId}.png` });
            return interaction.editReply({ embeds: [], files: [rankCardAttachment] });
        }

        if (commandName === 'leaderboard') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const boardType = interaction.options.getString('type');
            let rows = [];

            if (boardType === 'Level') {
                const ranked = await getGuildLevelLeaderboardEntries(interaction.guild.id);
                const top10 = ranked.slice(0, 10);

                rows = await Promise.all(top10.map(async (e) => {
                    const member = interaction.guild.members.cache.get(e.userId)
                        || await interaction.guild.members.fetch(e.userId).catch(() => null);
                    const userObj = member?.user
                        || client.users.cache.get(e.userId)
                        || await client.users.fetch(e.userId).catch(() => null);

                    return {
                        name: userObj?.username || `player_${e.userId.slice(-4)}`,
                        avatarUrl: userObj?.displayAvatarURL({ extension: 'png', size: 128 }) || null,
                        level: Number(e.level) || 0,
                        xp: Number(e.xp) || 0,
                        neededXP: getXPForLevel(Number(e.level) || 0)
                    };
                }));
            } else {
                const statName = boardType === 'Aero-Coins' ? 'AeroCoins_Stat' : boardType;
                const [entries, mappedLinks] = await Promise.all([
                    fetchPlayFabLeaderboard(statName),
                    fetchMappedDiscordPlayFabIds()
                ]);
                const pfToDiscord = new Map(mappedLinks.map((m) => [m.playFabId, m.discordId]));

                rows = await Promise.all(entries.slice(0, 10).map(async (entry) => {
                    const linkedDiscordId = pfToDiscord.get(entry.PlayFabId);
                    const discordUser = linkedDiscordId
                        ? (client.users.cache.get(linkedDiscordId) || await client.users.fetch(linkedDiscordId).catch(() => null))
                        : null;
                    const statVal = Number(entry.StatValue) || 0;

                    return {
                        name: entry.DisplayName || discordUser?.username || entry.PlayFabId,
                        avatarUrl: discordUser?.displayAvatarURL({ extension: 'png', size: 128 }) || null,
                        valueText: `${statVal.toLocaleString()} ${boardType}`
                    };
                }));
            }

            const lbBuffer = await renderLeaderboardImage({
                boardType,
                rows
            });

            const fileName = `vbr-leaderboard-${boardType.toLowerCase()}.png`;
            const lbAttachment = new AttachmentBuilder(lbBuffer, { name: fileName });

            const boardColors = {
                Level: '#00D4FF',
                PlayerElo: '#FFD700',
                'Aero-Coins': '#FFE066',
                Kills: '#FF4B4B',
                MVP: '#F5B700',
                Wins: '#00FF7F',
                Blocks: '#1E90D8',
                Assists: '#38BDF8'
            };

            const lbEmbed = new EmbedBuilder()
                .setTitle(`🏆 ${boardType} Leaderboard`)
                .setColor(boardColors[boardType] || '#FFD700')
                .setImage(`attachment://${fileName}`);
            return interaction.editReply({ embeds: [lbEmbed], files: [lbAttachment] });
        }

        if (commandName === 'rewards') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const rewardsEmbed = new EmbedBuilder()
                .setTitle('🏆 Locker Room | Official Level Rewards')
                .setDescription(
                    '**Level 10 Perks:** None. You just look cool!\n\n' +
                    '**Level 20 Perks:** Grants Image & Reaction permissions.\n\n' +
                    '**Level 30 Perks:** Grants a greater chance of being selected to become a part of the Support Team. Support Team members have a chance of being promoted to moderator.\n\n' +
                    '**Level 40 Perks:** Grants a greater chance of being selected to become a part of the Testing Squad.\n\n' +
                    '**Level 50 Perks:** Grants a greater chance of being selected to become a part of the Moderation Team & you get 1k Aero-Coins.\n\n' +
                    '**Level 60–100 Perks:** *Coming Soon*'
                )
                .setColor('#1E90D8')
                .setFooter({ text: 'Volleyball Revengers • Level Rewards' });

            return interaction.editReply({ embeds: [rewardsEmbed] });
        }

        if (commandName === 'link') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const existing = await getPlayFabUserByDiscordId(interaction.user.id);
            if (existing.user) {
                return interaction.editReply({
                    content: `✅ **Status:** Already linked to PlayFab ID \`${existing.user.PlayFabId}\` (${existing.user.TitleInfo?.DisplayName || 'Unknown'}).`
                });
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

            return interaction.editReply({
                content: '🔗 ❌ **Status:** Not linked yet.\nSelect a linking method below:',
                components: [row]
            });
        }

        if (commandName === 'unlink-meta') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const existing = await getPlayFabUserByDiscordId(interaction.user.id);
            if (!existing.user) {
                return interaction.editReply({
                    content: '❌ Your Discord account is not currently linked to a VBR / Meta account.'
                });
            }

            const playFabId = existing.user.PlayFabId;
            await unlinkDiscordAccount(playFabId, interaction.user.id, interaction.guild?.id || null);

            await sendGameLog(interaction.guild, 'account_unlinked', {
                playFabId,
                discordId: interaction.user.id,
                displayName: interaction.user.username,
                source: 'discord-cmd'
            });

            return interaction.editReply({
                embeds: [
                    new EmbedBuilder()
                        .setTitle('⛓️‍💥 Account Unlinked')
                        .setDescription(`Unlinked **${interaction.user.username}** from PlayFab ID \`${playFabId}\`. You can now link again using \`/link\`.`)
                        .setColor('#FFA500')
                        .setFooter({ text: 'Volleyball Revengers • Profile Linker' })
                ]
            });
        }

        if (commandName === 'is-linked') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const isSelf = targetDiscordUser.id === interaction.user.id;
            const { user } = await getPlayFabUserByDiscordId(targetDiscordUser.id);

            const isLinkedEmbed = new EmbedBuilder().setTimestamp();
            if (user) {
                isLinkedEmbed
                    .setTitle('🔗 Account Linked')
                    .setColor('#00FF7F')
                    .setDescription(isSelf ? 'Your Discord account is linked to PlayFab!' : `**${targetDiscordUser.username}**'s Discord account is linked to PlayFab.`)
                    .addFields(
                        { name: '👤 Discord User', value: `${targetDiscordUser}`, inline: true },
                        { name: '🎮 Display Name', value: user.TitleInfo?.DisplayName || 'Not Set', inline: true },
                        { name: '🆔 PlayFab ID', value: `\`${user.PlayFabId}\``, inline: false }
                    )
                    .setFooter({ text: 'Volleyball Revengers • Account Verification' });
            } else {
                isLinkedEmbed
                    .setTitle('❌ Account Not Linked')
                    .setColor('#FF4B4B')
                    .setDescription(isSelf ? 'Your Discord account is not linked to PlayFab yet. Use `/link` to link your account.' : `**${targetDiscordUser.username}** has not linked their Discord account yet.`)
                    .setFooter({ text: 'Volleyball Revengers • Account Verification' });
            }
            return interaction.editReply({ embeds: [isLinkedEmbed] });
        }

        if (commandName === 'check-status') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const targetDiscordUser = interaction.options.getUser('target');
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const userData = await getPlayerData(user.PlayFabId);
            const rawStatus = (userData.PresenceStatus?.Value || 'Offline').toLowerCase();
            let statusColor = '#E0E0E0';
            let statusEmoji = '⚪';
            let formattedStatus = 'Offline';

            if (rawStatus.includes('in-game') || rawStatus.includes('ingame')) {
                statusColor = '#00D4FF';
                statusEmoji = '🔵';
                formattedStatus = 'In-Game';
            } else if (rawStatus === 'online') {
                statusColor = '#00FF7F';
                statusEmoji = '🟢';
                formattedStatus = 'Online';
            }

            const statusEmbed = new EmbedBuilder()
                .setTitle(`${statusEmoji} Player Status: ${user.TitleInfo?.DisplayName || targetDiscordUser.username}`)
                .setColor(statusColor)
                .setThumbnail(targetDiscordUser.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '👤 Discord User', value: `${targetDiscordUser}`, inline: true },
                    { name: '🆔 PlayFab ID', value: `\`${user.PlayFabId}\``, inline: true },
                    { name: '📡 Status', value: `**${formattedStatus}**`, inline: false }
                )
                .setFooter({ text: 'Volleyball Revengers • Status Checker' })
                .setTimestamp();

            return interaction.editReply({ embeds: [statusEmbed] });
        }
        
        if (commandName === 'account') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const targetDiscordUser = interaction.options.getUser('target') || interaction.user;
            const user = await enforceAccountLink(interaction, targetDiscordUser);
            if (!user) return;

            const displayName = user.TitleInfo?.DisplayName || 'Unknown Player';
            const [stats, userData, rawCardConfig] = await Promise.all([
                getPlayerStats(user.PlayFabId),
                getPlayerData(user.PlayFabId),
                getRankCardConfig(interaction.guild.id, targetDiscordUser.id)
            ]);
            const cardConfig = {
                ...rawCardConfig,
                style: normalizeRankCardStyle(rawCardConfig?.style, rawCardConfig?.bgColor)
            };
            const cardBuffer = await renderAccountCard({
                user: targetDiscordUser,
                playFabId: user.PlayFabId,
                displayName,
                stats,
                userData,
                cardConfig
            });
            const fileName = `vbr-account-${targetDiscordUser.id}.png`;
            const accountAttachment = new AttachmentBuilder(cardBuffer, { name: fileName });

            return interaction.editReply({ embeds: [], files: [accountAttachment] });
        }

        if (commandName === 'club-info') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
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
            return interaction.editReply({ embeds: [embed] });
        }

        if (commandName === 'nt-info') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const embed = new EmbedBuilder()
                .setTitle('🏆 NATIONAL TOURNAMENT (NT)')
                .setDescription('**The Premier Championship for Volleyball Revengers**')
                .addFields(
                    { name: '🥇 QUALIFICATION ROUND', value: '>>> • **Format:** Single-Elimination Knockout (Best of 3)\n• **Entrants:** Open Entrant Pool\n• **Advancement Goal:** Top **36 Teams** reach the League Stage', inline: false },
                    { name: '🏐 LEAGUE STAGE (36 TEAMS)', value: '>>> • **Structure:** 6 Pools of 6 Teams (Round-Robin)\n• **Match Length:** Best 2-out-of-3 sets\n• **Scoring System:** 3 pts (2-0) | 2 pts (2-1) | 1 pt (1-2) | 0 pts (0-2)\n• **Advancement:** Top 2 per pool (12) + Top 4 Wildcards (**16 total**)', inline: false },
                    { name: '👑 FINALS — NT PLAYOFFS (16 TEAMS)', value: '>>> • **Format:** Single-Elimination Bracket (Random Seeding)\n• **Match Length:** Best 3-out-of-5 sets\n• **Podium:** 🥉 3rd Place Match & 🏆 Grand Final', inline: false }
                )
                .setColor('#FFD700')
                .setFooter({ text: 'Volleyball Revengers • National Tournament Information' })
                .setTimestamp();
            return interaction.editReply({ embeds: [embed] });
        }

        if (commandName === 'online-players') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }
            const cloudResult = await executeCloudScript('getGlobalOnlinePlayerCount');
            const count = cloudResult.success ? (cloudResult.onlineCount || 0) : 0;

            const onlineEmbed = new EmbedBuilder()
                .setTitle('🌐 Online Players')
                .setColor('#00D4FF')
                .setDescription(`There are currently **${count}** player${count === 1 ? '' : 's'} online in **Volleyball Revengers**!`)
                .setFooter({ text: 'Volleyball Revengers • Live Server Monitor' })
                .setTimestamp();

            return interaction.editReply({ embeds: [onlineEmbed] });
        }

        if (commandName === 'ban-player') {
            if (!await checkPermission(interaction, 'mod')) {
                return interaction.editReply({ content: '❌ You require Moderation permissions to use this command.' });
            }
            const targetPlayFabId = interaction.options.getString('player').trim();
            const durationHours = parseInt(interaction.options.getString('duration'), 10) || 24;
            const reason = interaction.options.getString('reason');

            if (!isValidPlayFabId(targetPlayFabId)) {
                return interaction.editReply({
                    content: '❌ `/ban-player` only accepts a valid **PlayFab ID** (Discord mentions and usernames are not supported).'
                });
            }

            const banResult = await new Promise((resolve) => {
                PlayFabServer.BanUsers({
                    Bans: [{ PlayFabId: targetPlayFabId, DurationInHours: durationHours, Reason: reason }]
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

            if (banResult.success) {
                await sendGameLog(interaction.guild, 'ban', {
                    playFabId: targetPlayFabId,
                    duration: `${durationHours} Hours`,
                    reason,
                    moderator: interaction.user.tag
                });
            }
            return interaction.editReply({ embeds: [gameBanEmbed] });
        }

        if (commandName === 'mute-player') {
            if (!await checkPermission(interaction, 'staff')) {
                return interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }
            const targetPlayFabId = interaction.options.getString('player').trim();
            const duration = interaction.options.getString('duration');
            const reason = interaction.options.getString('reason');

            if (!isValidPlayFabId(targetPlayFabId)) {
                return interaction.editReply({
                    content: '❌ `/mute-player` only accepts a valid **PlayFab ID** (Discord mentions and usernames are not supported).'
                });
            }

            await executeCloudScript('blockPlayerSignal', { TargetId: targetPlayFabId });

            const muteEmbed = new EmbedBuilder()
                .setTitle('🎙️ In-Game Voice Chat Muted')
                .setColor('#FF9900')
                .addFields(
                    { name: 'Target PlayFab ID', value: `\`${targetPlayFabId}\``, inline: true },
                    { name: 'Duration', value: duration, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            await sendGameLog(interaction.guild, 'vc_ban', {
                playFabId: targetPlayFabId,
                duration,
                reason,
                moderator: interaction.user.tag
            });
            return interaction.editReply({ embeds: [muteEmbed] });
        }

        if (commandName === 'lookup') {
            if (!await checkPermission(interaction, 'staff')) {
                return interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }

            const rawInput = interaction.options.getString('player').trim();
            const mentionMatch = rawInput.match(/^<@!?(\d{17,20})>$/);
            const discordIdCandidate = mentionMatch ? mentionMatch[1] : (/^\d{17,20}$/.test(rawInput) ? rawInput : null);

            if (discordIdCandidate) {
                const linked = await getPlayFabUserByDiscordId(discordIdCandidate);
                if (!linked.user) {
                    return interaction.editReply({
                        content: `❌ No linked PlayFab account found for <@${discordIdCandidate}> (\`${discordIdCandidate}\`).`
                    });
                }
                const detail = await buildLookupDetailMessage(linked.user, discordIdCandidate);
                return interaction.editReply(detail);
            }

            if (isValidPlayFabId(rawInput)) {
                const pfUser = await getUserAccountByPlayFabId(rawInput);
                if (!pfUser) {
                    return interaction.editReply({ content: `❌ No PlayFab account found with ID \`${rawInput}\`.` });
                }
                const detail = await buildLookupDetailMessage(pfUser);
                return interaction.editReply(detail);
            }

            const matches = await searchPlayFabUsersByUsername(rawInput, 15);
            if (matches.length === 0) {
                return interaction.editReply({ content: `❌ No players matched username \`${rawInput}\`.` });
            }

            if (matches.length === 1) {
                const pfUser = await getUserAccountByPlayFabId(matches[0].playFabId);
                if (pfUser) {
                    const detail = await buildLookupDetailMessage(pfUser, matches[0].discordId);
                    return interaction.editReply(detail);
                }
            }

            const listLines = matches.map((m, i) => {
                const dcPart = m.discordId ? ` • <@${m.discordId}>` : '';
                return `**${i + 1}.** **${m.displayName || 'Unknown'}** — \`${m.playFabId}\`${dcPart}`;
            });

            const listEmbed = new EmbedBuilder()
                .setTitle(`🔎 Username Matches for "${rawInput}"`)
                .setDescription(listLines.join('\n'))
                .setColor('#1E90D8')
                .setFooter({ text: `Showing ${matches.length} match(es) • Select one below to view full profile` })
                .setTimestamp();

            const selectRow = new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('lookup_pick_player')
                    .setPlaceholder('Select a player to inspect full details...')
                    .addOptions(
                        matches.slice(0, 15).map((m, idx) => ({
                            label: `${idx + 1}. ${(m.displayName || 'Unknown').slice(0, 75)}`,
                            description: `PlayFab ID: ${m.playFabId}`,
                            value: m.playFabId
                        }))
                    )
            );

            return interaction.editReply({ embeds: [listEmbed], components: [selectRow] });
        }

        if (commandName === 'staff-break') {
            if (!await checkPermission(interaction, 'staff')) {
                return interaction.editReply({ content: '❌ You must be a Staff member to use this command.' });
            }
            const duration = interaction.options.getString('duration');
            const reason = interaction.options.getString('reason');

            if (config.onBreakRoleId && interaction.member) {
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

            return interaction.editReply({ content: '✅ Your break status has been logged and role applied.' });
        }

        if (commandName === 'settings') {
            if (!await checkPermission(interaction, 'owner')) {
                return interaction.editReply({ content: '❌ Only the Server Owner can manage server settings.' });
            }
            const settingsConfig = await getGuildConfig(interaction.guild.id);
            return interaction.editReply({
                embeds: [generateSettingsEmbed(settingsConfig, 'main')],
                components: generateSettingsActionRows()
            });
        }

        if (commandName === 'report') {
            if (!await checkPermission(interaction, 'verified')) {
                return interaction.editReply({ content: '❌ You must be Verified to use this command.' });
            }

            const targetUser = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason').trim();

            if (targetUser.id === interaction.user.id) {
                return interaction.editReply({ content: '❌ You cannot file a report against yourself.' });
            }

            if (!reason) {
                return interaction.editReply({ content: '❌ Please enter a reason for the report.' });
            }

            const staffChannelId = config.reportsChannelId || process.env.DISCORD_STAFF_CHANNEL_ID;
            const modRoleId = config.modRoleId || process.env.DISCORD_MOD_ROLE_ID;

            if (!staffChannelId) {
                return interaction.editReply({ content: '❌ Configuration error: Reports channel is not configured.' });
            }

            const staffChannel = await client.channels.fetch(staffChannelId).catch(() => null);
            if (!staffChannel || !staffChannel.isTextBased()) {
                return interaction.editReply({ content: '❌ Unable to find or access the designated Reports Channel.' });
            }

            const [targetMember, linkedPf] = await Promise.all([
                interaction.guild.members.fetch(targetUser.id).catch(() => null),
                getPlayFabUserByDiscordId(targetUser.id)
            ]);

            const caseId = interaction.id.slice(-8).toUpperCase();
            const joinedText = targetMember?.joinedTimestamp
                ? `<t:${Math.floor(targetMember.joinedTimestamp / 1000)}:R>`
                : '*Not in guild cache*';
            const pfSummary = linkedPf?.user
                ? `\`${linkedPf.user.PlayFabId}\` (${linkedPf.user.TitleInfo?.DisplayName || 'Unknown'})`
                : '*Unlinked*';

            const reportEmbed = new EmbedBuilder()
                .setTitle('🛡️ Community Report Submitted')
                .setColor('#FF6B35')
                .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: '👤 Reported Member', value: `${targetUser}\n\`${targetUser.id}\``, inline: true },
                    { name: '📩 Submitted By', value: `${interaction.user}\n\`${interaction.user.id}\``, inline: true },
                    { name: '📅 Member Joined', value: joinedText, inline: true },
                    { name: '🎮 Linked PlayFab', value: pfSummary, inline: false },
                    { name: '📝 Reason', value: `> ${reason.replace(/\n/g, '\n> ')}`, inline: false }
                )
                .setFooter({ text: `Discord Report System • Report: ${interaction.id}` })
                .setTimestamp();

            const pingMention = modRoleId ? `<@&${modRoleId}>` : '**@Moderation Team**';
            await staffChannel.send({
                content: `🚨 ${pingMention}`,
                embeds: [reportEmbed]
            });

            const confirmEmbed = new EmbedBuilder()
                .setTitle('✅ Report Sent')
                .setDescription(`Your report against ${targetUser} has been sent to the moderation team.`)
                .setColor('#00FF7F')
                .addFields(
                    { name: 'Case ID', value: `\`#${caseId}\``, inline: true },
                    { name: 'Reason', value: reason, inline: false }
                );

            return interaction.editReply({ embeds: [confirmEmbed] });
        }

        if (commandName === 'msg') {
            if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
                return interaction.editReply({ content: '❌ Administrator permission required.' });
            }
            const channelOption = interaction.options.getChannel('channel');
            const messageText = interaction.options.getString('message');
            const targetChannel = interaction.guild.channels.cache.get(channelOption.id);

            if (!targetChannel || !targetChannel.isTextBased()) {
                return interaction.editReply({ content: '❌ Selected channel is not a valid text channel.' });
            }

            try {
                await targetChannel.send(messageText);
                return interaction.editReply({ content: `✅ Sent to ${targetChannel}!` });
            } catch (sendErr) {
                console.error('[MSG Command Error]:', sendErr);
                return interaction.editReply({ content: `❌ Failed to send message to ${targetChannel}. Check bot permissions.` });
            }
        }

        console.warn(`[Command Handler Missing] /${commandName} was registered but has no handler.`);
        return interaction.editReply({
            content: `⚠️ The /${commandName} command is registered, but its functionality is not implemented in this bot version yet.`
        });
    } catch (cmdErr) {
        console.error(`[Command Error] ${commandName}:`, cmdErr);
        await interaction.editReply({ content: 'An unexpected error occurred while executing this command.' }).catch(() => {});
    }
});

console.log('[Discord] Logging in...');
client.login(process.env.DISCORD_BOT_TOKEN);
