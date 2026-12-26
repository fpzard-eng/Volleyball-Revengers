const PLAYFAB_TITLE_ID = "1E90D8";
const DISCORD_CLIENT_ID = "1547808053078925332";
const DISCORD_SESSION_KEY = "vbr_discord_session_user";
const BOT_SERVER_URL = "https://vbr-assistant-coach.onrender.com";

function clearLegacySessionData() {
    localStorage.removeItem("vbr_guest_custom_id");
}

function redirectToDiscordLogin() {
    const redirectUri = encodeURIComponent(window.location.origin + window.location.pathname);
    const discordAuthUrl = `https://discord.com/api/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&redirect_uri=${redirectUri}&response_type=token&scope=identify`;
    window.location.href = discordAuthUrl;
}

function logoutDiscordUser(onSuccess) {
    localStorage.removeItem(DISCORD_SESSION_KEY);
    clearLegacySessionData();
    if (typeof PlayFab !== "undefined" && PlayFab._internalSettings) {
        PlayFab._internalSettings.sessionTicket = null;
    }
    if (onSuccess) onSuccess({ isGuest: true, linked: false, mode: "guest" }, "guest", null);
}

function loginWithDiscordCustomId(user, onSuccess, onError) {
    const customId = `DISCORD_${user.id}`;

    fetch(`${BOT_SERVER_URL}/api/login-server-custom-id`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordId: user.id, customId })
    })
        .then(async (res) => {
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success || !data.sessionTicket) {
                const err = new Error(data.error || `No PlayFab account found for ${customId}.`);
                err.code = "NOT_LINKED";
                throw err;
            }
            return data;
        })
        .then((data) => {
            if (typeof PlayFab !== "undefined" && PlayFab._internalSettings) {
                PlayFab._internalSettings.sessionTicket = data.sessionTicket;
            }
            if (onSuccess) onSuccess({ ...data, isGuest: false, linked: true }, "discord", user);
        })
        .catch((err) => {
            if (onError) onError(err, user);
        });
}

function initPlayFabSession(onSuccess, onError) {
    clearLegacySessionData();
    if (typeof PlayFab !== "undefined") {
        PlayFab.settings.titleId = PLAYFAB_TITLE_ID;
    }

    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get("access_token");

    if (accessToken) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
        fetch("https://discord.com/api/users/@me", {
            headers: { authorization: `Bearer ${accessToken}` }
        })
            .then((res) => res.json())
            .then((user) => {
                if (!user || !user.id) throw new Error("Invalid Discord user payload.");
                localStorage.setItem(DISCORD_SESSION_KEY, JSON.stringify(user));
                loginWithDiscordCustomId(user, onSuccess, onError);
            })
            .catch((err) => {
                if (onError) onError(err, null);
            });
        return;
    }

    const saved = localStorage.getItem(DISCORD_SESSION_KEY);
    if (saved) {
        try {
            const user = JSON.parse(saved);
            if (user && user.id) {
                loginWithDiscordCustomId(user, onSuccess, onError);
                return;
            }
        } catch {
            localStorage.removeItem(DISCORD_SESSION_KEY);
        }
    }

    if (onSuccess) onSuccess({ isGuest: true, linked: false, mode: "guest" }, "guest", null);
}
