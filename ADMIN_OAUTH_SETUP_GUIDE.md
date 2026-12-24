# OAuth setup for ChatScream on Hermes

Set the provider credentials in `/opt/chatscream/infrastructure/hermes/.env`
on `hermes-contabo`. The `chatscream-app` container reads this file when it
is created. Use the [Hermes deployment notes](DEPLOY.md) to apply the
configuration. Keep client secrets in that server environment.

## YouTube

1. In the Google console, select the project that owns the ChatScream YouTube
   client and enable **YouTube Data API v3**. Configure the consent screen and
   add your Google account as a test user if the app is in testing.
   [YouTube authorization](https://developers.google.com/youtube/data/guides/authentication)
2. In **Google Auth Platform → Clients**, open the **Web application** client
   for YouTube streaming. Register this authorized redirect URI exactly:
   `https://chatscream.donmatthews.live/api/auth/oauth/google/callback`.
3. Set `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` on Hermes. The
   separate Google account sign-in client uses `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`.
4. In Studio, open **Destinations → Connect YouTube**. Choose the Google
   account and YouTube channel, then select a visibility. **Unlisted** is
   selected by default. When you click **Go Live**, ChatScream creates or
   reuses its broadcast and sends the program feed to its bound stream.
   [YouTube broadcast creation](https://developers.google.com/youtube/data/reference/rest/v3/liveBroadcasts/insert)

## Facebook Pages

1. In the Meta app dashboard, open the app whose ID matches `FACEBOOK_APP_ID`
   on Hermes. Open **Use cases → Manage everything on your Page → Customize**.
   If the use case is available under **Add use cases**, add it first.
2. In **Permissions and features**, add `pages_show_list`,
   `pages_read_engagement`, and `pages_manage_posts`. Meta's **Invalid Scopes**
   message can appear when the app's use case lacks these permissions, even
   though they're valid Graph API permissions. Test with a Meta app admin,
   developer, or tester who can create content on the Page. Obtain the
   appropriate Advanced Access for users outside the app team.
   [Meta App Review](https://developers.facebook.com/docs/development/release/tech-providers/)
3. In the Facebook Login settings, register
   `https://chatscream.donmatthews.live/oauth/callback` under **Valid OAuth Redirect URIs**.
4. Set `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` on Hermes. In Studio,
   select **Destinations → Connect Facebook**, grant Page access, and pick
   the Page. That selection saves the destination. **Go Live** creates the
   published Live Video and requests its RTMPS URL. Use a test Page for the
   first broadcast.
   [Facebook Page Live Video API](https://developers.facebook.com/docs/graph-api/reference/page/live_videos/)

## Twitch and TikTok

- **Twitch**. Register `https://chatscream.donmatthews.live/oauth/callback` in the
  Twitch Developer Console and set `TWITCH_CLIENT_ID` and
  `TWITCH_CLIENT_SECRET` on Hermes. Use **Connect Twitch** in Studio. The
  authorized stream key is fetched at broadcast start.
  [Twitch API reference](https://dev.twitch.tv/docs/api/reference/streams)
- **TikTok**. Configure `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` for
  an approved LIVE integration. Creators with a TikTok LIVE stream key can
  enter it manually under Destinations. Kick, Rumble and other services also
  offer manual RTMP setup when the platform supplies an ingest URL and key.

## Verify on Hermes

1. Check `https://chatscream.donmatthews.live/api/public/capabilities`. A provider
   must appear as enabled before its connect button is offered. This check
   verifies server configuration. Complete OAuth consent in Studio to verify
   the redirect and granted permissions.
2. Choose the channel or Page in **Destinations**. On a phone, the OAuth
   callback returns you to Destinations to finish choosing the target.
3. In **Studio**, choose what should appear in the preview. For an avatar,
   use **AI talent → AI Anchor**, select a persona, then enter a script and
   select **Read script aloud**. Check the program before going live.
4. Start a short unlisted YouTube stream or use an eligible Facebook test Page.
   Confirm video and audio on the destination and then stop the stream.
