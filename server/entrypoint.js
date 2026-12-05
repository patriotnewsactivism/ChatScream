const relayOnly = String(process.env.RELAY_ONLY || "").toLowerCase() === "true";

if (relayOnly) {
  await import("./relay.js");
} else {
  // Cloud Run and other full API deployments load the Express app through
  // server/index.js. Patch app.handle before index creates the HTTP server so
  // the shared Google callback can distinguish a YouTube streaming-destination
  // OAuth state from ChatScream account-login state, and so the Cloud Run
  // job status callback can authenticate with its per-job token before the
  // normal Express route table (and its requireAuth gate) sees the request.
  // Ordinary login callbacks fall through untouched.
  const [
    { default: app },
    { maybeForwardYouTubeDestinationOAuth },
    { maybeHandleCloudJobCallback },
  ] = await Promise.all([
    import("./app.js"),
    import("./youtubeDestinationOAuthCallback.js"),
    import("./commercial/cloudJobCallback.js"),
  ]);
  const originalHandle = app.handle.bind(app);
  app.handle = (req, res, done) => {
    // A malformed request URL (e.g. scanner probes like //%2e%2e%2f%2eenv)
    // throws inside the OAuth/job pre-handlers and used to crash the whole
    // process (uncaught ERR_INVALID_URL, Dec 4 20:37 CST, self-healed by
    // Docker restart). Answer 400 instead of dying.
    try {
      if (maybeForwardYouTubeDestinationOAuth(req, res)) return;
      if (maybeHandleCloudJobCallback(req, res)) return;
    } catch (err) {
      console.error('[entrypoint] pre-handler error:', err.message);
      // NOTE: res here is the raw Node ServerResponse (Express has not
      // decorated it yet at this point), so res.status/res.json do not
      // exist. Use the raw API.
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Bad request' }));
      }
      return;
    }
    return originalHandle(req, res, done);
  };
  await import("./index.js");
}
