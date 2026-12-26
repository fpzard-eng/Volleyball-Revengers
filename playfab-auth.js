const PLAYFAB_TITLE_ID = "1E90D8";
const DISCORD_CLIENT_ID = "1547808053078925332";
const GUEST_ID_KEY = "vbr_guest_custom_id";
const DISCORD_SESSION_KEY = "vbr_discord_session_user";
const BOT_SERVER_URL = "https://vbr-assistant-coach.onrender.com";

function clearLegacyGuestId() {
    localStorage.removeItem(GUEST_ID_KEY);
}

function redirectToDiscordLogin() {
    const redirectUri = encodeURIComponent(window.location.origin + window.location.pathname);
    const discordAuthUrl = `https://discord.com/api/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&redirect_uri=${redirectUri}&response_type=token&scope=identify`;
    window.location.href = discordAuthUrl;
}

function logoutDiscordUser(onSuccess) {
    localStorage.removeItem(DISCORD_SESSION_KEY);
    clearLegacyGuestId();
    enterGuestUiMode(onSuccess);
}

function enterGuestUiMode(onSuccess) {
    clearLegacyGuestId();
    if (typeof PlayFab !== "undefined" && PlayFab._internalSettings) {
        PlayFab._internalSettings.sessionTicket = null;
    }

    const guestSession = {
        isGuest: true,
        PlayFabId: null,
        SessionTicket: null,
        DisplayName: "Guest"
    };

    console.log("[PlayFab Auth] UI-only guest mode active (no PlayFab account created).");
    if (onSuccess) onSuccess(guestSession, "guest", null);
}

function executePlayFabDiscordLogin(user, onSuccess, onError) {
    const discordId = user.id;

    fetch(`${BOT_SERVER_URL}/api/login-server-custom-id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discordId })
    })
    .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            const message = data.error || data.message || `Discord login failed (HTTP ${res.status}).`;
            throw new Error(message);
        }
        return data;
    })
    .then((data) => {
        if (typeof PlayFab !== "undefined" && PlayFab._internalSettings) {
            PlayFab._internalSettings.sessionTicket = data.sessionTicket;
        }

        console.log(`[PlayFab Auth] Successfully authenticated DISCORD_${discordId} via ServerCustomID!`);
        if (onSuccess) onSuccess(data, "discord", user);
    })
    .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error(`[PlayFab Auth] Discord login failed for ${discordId}:`, error);
        if (onError) onError(error, user);
    });
}

function initPlayFabSession(onSuccess, onError) {
    if (typeof PlayFab === "undefined") {
        if (onError) onError(new Error("PlayFab SDK not loaded."), null);
        return;
    }

    clearLegacyGuestId();
    PlayFab.settings.titleId = PLAYFAB_TITLE_ID;

    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get('access_token');
    const oauthError = fragment.get('error_description') || fragment.get('error');

    if (oauthError) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
        const err = new Error(`Discord OAuth error: ${oauthError}`);
        console.error("[PlayFab Auth]", err);
        if (onError) onError(err, null);
        return;
    }

    if (accessToken) {
        history.replaceState(null, "", window.location.pathname + window.location.search);

        fetch('https://discord.com/api/users/@me', {
            headers: { authorization: `Bearer ${accessToken}` }
        })
        .then(async (res) => {
            const user = await res.json().catch(() => null);
            if (!res.ok || !user || !user.id) {
                throw new Error("Failed to fetch Discord profile.");
            }
            return user;
        })
        .then((user) => {
            localStorage.setItem(DISCORD_SESSION_KEY, JSON.stringify(user));
            executePlayFabDiscordLogin(user, onSuccess, onError);
        })
        .catch((err) => {
            const error = err instanceof Error ? err : new Error(String(err));
            console.error("[PlayFab Auth] Discord profile fetch failed:", error);
            if (onError) onError(error, null);
        });
        return;
    }

    const savedSession = localStorage.getItem(DISCORD_SESSION_KEY);
    if (savedSession) {
        try {
            const user = JSON.parse(savedSession);
            if (user && user.id) {
                executePlayFabDiscordLogin(user, onSuccess, onError);
                return;
            }
        } catch (e) {
            console.error("[PlayFab Auth] Corrupted local session found. Clearing.");
            localStorage.removeItem(DISCORD_SESSION_KEY);
            if (onError) onError(new Error("Saved Discord session was corrupted and cleared."), null);
            return;
        }
    }

    enterGuestUiMode(onSuccess);
}
