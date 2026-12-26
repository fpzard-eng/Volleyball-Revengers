const PLAYFAB_TITLE_ID = "1E90D8";
const GUEST_ID_KEY = "vbr_guest_custom_id";
const DISCORD_SESSION_KEY = "vbr_discord_session_user";

function clearLegacySessionData() {
    localStorage.removeItem(GUEST_ID_KEY);
    localStorage.removeItem(DISCORD_SESSION_KEY);
}

function enterGuestUiMode(onSuccess) {
    clearLegacySessionData();

    if (typeof PlayFab !== "undefined" && PlayFab._internalSettings) {
        PlayFab._internalSettings.sessionTicket = null;
    }

    const guestSession = {
        isGuest: true,
        mode: "guest",
        PlayFabId: null,
        SessionTicket: null,
        DisplayName: "Guest"
    };

    console.log("[PlayFab Auth] UI-only guest mode active (no PlayFab account created).");
    if (onSuccess) onSuccess(guestSession, "guest", null);
    return guestSession;
}

function initPlayFabSession(onSuccess) {
    if (typeof PlayFab !== "undefined") {
        PlayFab.settings.titleId = PLAYFAB_TITLE_ID;
    }
    return enterGuestUiMode(onSuccess);
}
