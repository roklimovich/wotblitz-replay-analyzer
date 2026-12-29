# BlitzScrim Clan Wars

Adapted from the supplied Blitz League CW Trainings bot. The Flask application and bot are separate processes. Run one polling bot per database. Confirm reuse terms with the original owner before publishing.

## Server setup

Use an existing, dedicated PostgreSQL database. The application role needs permission to create tables and indexes for initialization. Install wotbreplay-inspector on PATH as for the normal analyzer. Copy the following settings into the server environment or root .env.

```dotenv
CW_DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE
CW_BOT_SECRET=REPLACE_WITH_RANDOM_SECRET
PUBLIC_MODE=1
```

Generate a fresh secret with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Put the same value in bot/.env. Keep both files private. The Flask app requires at least 32 characters. Leave these settings unset to disable the Clan Wars API.

From the repository root in PowerShell, with the virtual environment active, run

```powershell
python -m pip install -r requirements.txt
python -m flask --app app1 cw init
python app1.py
```

For production, initialize once before starting Gunicorn. Use HTTPS and allow multipart uploads up to 51 MiB including overhead for the bot route. Set the worker timeout above the parser timeout of 60 seconds. Keep the analyzer's larger batch limit in mind. The site routes start at /clan-wars/training.

## Discord

1. Create a dedicated Discord application with a bot. Invite it with bot and applications.commands scopes, View Channel, Read Message History, Send Messages, Manage Channels and Manage Roles. Make the notification role mentionable if using role pings.
2. Copy bot/.env.example to bot/.env. Fill TOKEN, CLIENT_ID, SITE_URL (public origin without a trailing path), CW_BOT_SECRET, CW_REQUESTS_CHANNEL_ID and optionally CW_ROLE_ID. The token belongs only on the bot host.
3. In bot/ use Node 22.12+ and run the following commands.

```powershell
npm.cmd ci
npm.cmd test
node --test contract.test.js
npm.cmd run register
npm.cmd start
```

For a bot-only deployment, run `python bot/deploy.py user@host` from the local repository root after setting bot/.env. This requires SSH, Node 22.12+ with npm and a working user systemd session on the target. It transfers only the bot package and bot/.env over SSH. It runs tests and installs blitzscrim-bot.service under the SSH user, without modifying the website or database. Registration is separate. Run npm run register from bot/ once to publish the French and Russian command descriptions. Discord interactions use the client locale. Set BOT_LANG=en, fr or ru in bot/.env for background messages, including training rooms, results and scheduled notifications. The default is English.

The service checks the production whoami endpoint once per minute until the site is ready. Check `systemctl --user status blitzscrim-bot` and `journalctl --user -u blitzscrim-bot -n 20 --no-pager`. If Linger=no ask the administrator to enable lingering for your account to keep services running after logout. Stop with `systemctl --user disable --now blitzscrim-bot`.

## Workflow

- Run /blitzscrim for a private single-use link valid for five minutes. It signs the browser tab in for up to 24 hours. Never share the link. Post requests, express interest, then arrange details in DMs. The role is pinged at most once per poster per six hours.
- Players verify their game account with Wargaming in My team. The Admin menu handles changes to existing links only.
- Run /submit-training and send up to 40 training-room replays as DM attachments, each up to 50 MiB. Select the training or enter both tags. Review the sides and score before sending. Clan tags and manual side selections are self-reported. The service does not certify clan membership or replay authenticity.
- Files are parsed separately and removed immediately after each parse attempt. Discord manages the original attachments independently. The bot retains pending tokens in memory for three hours. PostgreSQL holds the parsed battle JSON, never the replay archive. Expired drafts are rejected and purged on bot polls. If polling is suspended, schedule cleanup of expired cw_pending and cw_codes rows or resume the bot.
- Submission rechecks age (48 hours), span (six hours), ownership, side continuity and unique arena IDs. Confirmed JSON remains available for metric recalculation. Click a clan or score on the leaderboard for statistics. Withdraw within 24 hours from Results to remove the battles and release their arena IDs. A withdrawn match header remains. The bot removes the associated result message on its next poll.

## Private training rooms

Run one poller. The requests channel determines the Discord server. New private rooms are created only under ACTIVE SCRIM (`1587611354267918377`) on that server. If this category is unavailable, the bot retries without creating a room elsewhere. Existing rooms stay in place. Give the bot Manage Channels and Manage Roles for creating rooms and maintaining permission overwrites, plus View Channel, Read Message History and Send Messages. Do not grant Administrator. Check the category permissions and ensure participants are members of this server.

Booking creates a private text channel. Both squads, including confirmed trial players, are mentioned. Discord notification settings still apply. Users absent from the server cannot be granted access and appear in the missing list. Server administrators can access private channels. The bot manages the channel topic and permissions, so avoid manual edits. Failed room updates retry on the next poll after 60 seconds. The bot locks ordinary participant posting after cancellation, result submission or two hours past the end. Channels are retained for manual cleanup.

Captains can propose a new time from Find training. The old booking holds until the other captain accepts. Each captain can invite up to two linked game IDs from the same region for a single booking. The invite is confirmed in Find training until 15 minutes after the start or the end, whichever comes first. Trial players remain guests. Unregistered guests send the result to manual review.

Run `python check_cw.py` from the repository root with dependencies installed for read-only connectivity checks. Use WG_REGION=EU,NA,ASIA for tank import. Account lookup always targets the selected server.

## Checks

From the repository root run `python -m unittest test_cw -v`. Set CW_TEST_URL to a separate test PostgreSQL DSN to run integration tests. They create and drop a random schema in that database. Optionally point CW_TEST_REPLAY at a completed training room replay to replace the synthetic fixture with the installed parser. Only the test clock is adjusted for historical files.

## Teams, verification and training calendar

Run `python -m flask --app app1 cw init` again after updating an existing database. Existing links default to EU. Check these assignments before enabling registration. Existing recorded results retain their standings. Old free-text requests cannot be booked and should be reposted with a date.

Set CW_ADMIN_IDS in the server environment to the comma-separated Discord user IDs of trusted reviewers. Never put secrets in frontend files. For direct sign-in set CW_DISCORD_CLIENT_ID, CW_DISCORD_CLIENT_SECRET and CW_DISCORD_REDIRECT_URI. Register the exact same callback on the Discord application, for example `https://your-site.example/api/clan-wars/discord/callback`. The client secret is distinct from TOKEN and CW_BOT_SECRET. Without OAuth use /blitzscrim. WG_APP_ID enables regional nickname lookup. Players may also supply numeric account IDs.

For Wargaming verification, configure WG_APP_ID and set CW_PUBLIC_ORIGIN to the public HTTPS origin if it differs from the Discord callback origin. Route `/clan-wars/wg/*` to Flask. Exclude query strings on that route from reverse proxy, application access logs and analytics because Wargaming returns a temporary token. Test the redirect with the registered application before enabling public use.

1. In My team, choose the server and verify with Wargaming. Players must contact an administrator on Discord for account changes. Check ownership independently before making changes. Admins can also search linked accounts by Discord or game ID and replace a link. Finish scheduled training and close open posts first. Affected squads return to review and captain squads become inactive.
2. Captains register a squad under TAG.SQUAD.REGION. Select 7–12 members. The creator is Captain. Other members can be Player or Trial. Trial labels apply to that squad only and do not bypass confirmation or replace single-booking trial invitations. Every invited player signs in, links their account and confirms in My team. The admin reviews the roster. Edits reset confirmations and require approval again.
3. A captain can register up to ten squads. Verified captains can post up to three open requests per squad for the next 14 days. Choose a local start and end, 15 minutes to 6 hours apart. The server stores Unix timestamps. Captains in the same region can send offers. Any signed-in player can contact the poster. Accepting an offer reserves both squads, freezes the rosters and removes the request from public search. The polling bot queues reminders during the last 30 minutes.
4. Any booked roster member can report the training through /submit-training. Games outside the scheduled window plus 15 minutes on either end, fewer than five roster players on either side, or more than two guests require admin review. Unscheduled matches are also held for review. Unrated matches appear in history but do not count in standings or team statistics. Admins can approve or void a pending result.


Booked results are posted only in the matching private training channel. Unscheduled results have no channel and are not broadcast. Detailed match reports expire 24 hours after submission. Keep the bot polling to remove its result message at the deadline or on withdrawal. Scores and aggregate statistics remain available. Update the bot before enabling the new backend events.
