// Use the local backend only during local development. Production falls back to the deployed API in api.js and auth.js.
(function () {
    const host = window.location.hostname;
    const local = host === "localhost" || host === "127.0.0.1";
    if (local) window.VIRASAT_API_BASE_URL = "http://127.0.0.1:8000";
})();
