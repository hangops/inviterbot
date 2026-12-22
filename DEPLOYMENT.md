# Deployment Guide

## For admins: change or pause the invite link

Slack's free plan has no invite API, so the signup page sends people to a
shared invite link once they have agreed to the Code of Conduct and passed the
captcha. A shared link lasts 30 days or 400 joins, whichever comes first.

The link lives in the Secret Manager secret `inviterbot-invite-url`. The bot
reads the newest version about once a minute, so **no redeploy is needed**.

**From Slack (easiest):** in the admin channel, any workspace admin or owner can type

```
/invite-link https://join.slack.com/t/...   # set a new link
/invite-link pause                           # pause invites
/invite-link status                          # what's live, and how old it is
```

The bot answers in the channel with who changed it and the last few characters
of the link. Signups use the new link within a minute. Status replies are only
visible to you. The command refuses anyone who isn't an admin or owner, and
any channel but the admin channel.

**Or change the link in the Google Cloud console**
(when it expires, hits 400 joins, or has leaked):

1. In Slack, open **Invite people → Copy invite link → Edit link settings** and
   create a new link. Deactivate the old one there if it leaked.
2. Open the secret:
   <https://console.cloud.google.com/security/secret-manager/secret/inviterbot-invite-url/versions?project=hangops-jobbot>
3. Click **+ New version**, paste the link (it starts with
   `https://join.slack.com/t/`), and click **Add new version**.

**Pause invites:** do the same, but paste the word `paused`. The page then
shows "Invites are paused" instead of the form. To reopen, add a version with
a link again.

**Stop invites immediately, even if the link leaked:** deactivate the link in
Slack. That works whether or not the bot is running.

Or from a terminal:

```bash
printf '%s' 'https://join.slack.com/t/...' |
  gcloud secrets versions add inviterbot-invite-url --data-file=- --project hangops-jobbot
```

Anything that is not a `https://join.slack.com/t/.../shared_invite/...` link is
treated as `paused`, so a bad paste pauses invites rather than sending people
somewhere else. Secret Manager keeps every version, and the project's audit log
records who added each one.

### One-time setup

```bash
# The secret, starting paused
printf 'paused' | gcloud secrets create inviterbot-invite-url \
  --data-file=- --replication-policy=automatic --project hangops-jobbot

# The service can read it
gcloud secrets add-iam-policy-binding inviterbot-invite-url --project hangops-jobbot \
  --member=serviceAccount:526089887735-compute@developer.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor

# Each admin can add versions (and see the secret in the console). Nothing else.
for role in roles/secretmanager.secretVersionAdder roles/secretmanager.viewer; do
  gcloud secrets add-iam-policy-binding inviterbot-invite-url --project hangops-jobbot \
    --member=user:ADMIN_EMAIL --role="$role"
done

# Point the service at it
gcloud run services update inviterbot --region us-west1 --project hangops-jobbot \
  --update-env-vars SLACK_INVITE_MODE=link,SLACK_INVITE_URL_SECRET=projects/hangops-jobbot/secrets/inviterbot-invite-url,SLACKIN_COC_SOURCE=https://raw.githubusercontent.com/hangops/code-of-conduct/master/README.md
```

### One-time setup for `/invite-link`

1. At <https://api.slack.com/apps>, open the bot's Slack app.
   - **Slash Commands → Create New Command**: command `/invite-link`, request
     URL `https://signup.hangops.com/slack/commands`, short description
     "Change or pause the signup invite link". Tick **Escape channels, users,
     and links** (either way works).
   - **OAuth & Permissions**: the bot token needs `users:read` (it already
     uses `users.list`). Reinstall the app if Slack asks.
   - **Basic Information → Signing Secret**: copy it for the next step.
2. Store the signing secret, and let the service write and date the link:

```bash
pbpaste | gcloud secrets create inviterbot-slack-signing-secret \
  --data-file=- --replication-policy=automatic --project hangops-jobbot

SA=serviceAccount:526089887735-compute@developer.gserviceaccount.com
gcloud secrets add-iam-policy-binding inviterbot-slack-signing-secret --project hangops-jobbot \
  --member="$SA" --role=roles/secretmanager.secretAccessor
for role in roles/secretmanager.secretVersionAdder roles/secretmanager.viewer; do
  gcloud secrets add-iam-policy-binding inviterbot-invite-url --project hangops-jobbot \
    --member="$SA" --role="$role"
done
```

3. Turn it on. The channel ID is under the admin channel's name → **About**
   (it starts with `C` or `G`):

```bash
gcloud run services update inviterbot --region us-west1 --project hangops-jobbot \
  --update-env-vars SLACK_ADMIN_CHANNEL_ID=CXXXXXXXX \
  --update-secrets SLACK_SIGNING_SECRET=inviterbot-slack-signing-secret:latest
```

Without both settings, `/slack/commands` does not exist and the command is off.
Each change adds a secret version. Old versions can be disabled or destroyed in
the console. Secret Manager charges a few cents a month per active version
beyond the first six.

## Cloud Run Deployment

### Prerequisites

- GCP project: `hangops-jobbot`
- Region: `us-west1`
- Docker image: `gcr.io/hangops-jobbot/inviterbot`

### Secrets

The following secrets must be configured in Secret Manager:
- `inviterbot-slack-api-key` - Slack API token
- `inviterbot-captcha-sitekey` - reCAPTCHA site key
- `inviterbot-captcha-secret` - reCAPTCHA secret key
- `inviterbot-invite-url` - the shared invite link, or `paused` (see the top of this file)
- `inviterbot-slack-signing-secret` - the Slack app's signing secret, for `/invite-link`

### Manual Deployment

1. **Build and push the Docker image:**
   ```bash
   gcloud builds submit --config cloudbuild.yaml --project hangops-jobbot
   ```

2. **Deploy to Cloud Run:**
   ```bash
   gcloud run services update inviterbot \
     --image gcr.io/hangops-jobbot/inviterbot:latest \
     --region us-west1 \
     --project hangops-jobbot
   ```

3. **Or deploy using the service YAML:**
   ```bash
   gcloud run services replace cloudrun/service.yaml \
     --region us-west1 \
     --project hangops-jobbot
   ```

### Environment Variables

The service uses the following environment variables:

#### Slack Configuration
- `SLACK_SUBDOMAIN` - Slack workspace subdomain
- `SLACK_API_TOKEN` - Slack API token (from Secret Manager)
- `SLACK_CHANNELS` - Comma-separated list of channels for single-channel guests

#### Application Configuration
- `SLACKIN_PORT` or `PORT` - Port to listen on (default: 3000)
- `SLACKIN_HOSTNAME` or `HOSTNAME` - Hostname to bind to (default: 0.0.0.0)
- `SLACKIN_INTERVAL` - How frequently (ms) to poll Slack (default: 60000)
- `SLACKIN_COC` - Full URL to Code of Conduct that needs to be agreed to
- `SLACKIN_COC_SOURCE` - URL of the CoC as raw Markdown. When set, the full CoC
  is shown on the page and the checkbox unlocks once it has been scrolled to the end
- `SLACKIN_CSS` - Full URL to custom CSS file

#### Invites
- `SLACK_INVITE_MODE` - `link` (default; free/Pro plans) or `api` (Enterprise Grid only)
- `SLACK_INVITE_URL_SECRET` - Secret Manager secret holding the shared invite link,
  as `projects/PROJECT/secrets/NAME`. Read at runtime, cached for a minute
- `SLACK_INVITE_URL` - A fixed shared invite link, used when no secret is set
- `INVITES_PAUSED` - `true` shows "Invites are paused" and refuses invites,
  whatever the link says
- `SLACK_SIGNING_SECRET` - The Slack app's signing secret. Together with
  `SLACK_ADMIN_CHANNEL_ID`, turns on the `/invite-link` slash command
- `SLACK_ADMIN_CHANNEL_ID` - The only channel `/invite-link` works in

In link mode with no link set, invites are paused.

#### reCAPTCHA Configuration
- `RECAPTCHA_SITEKEY` - reCAPTCHA site key (from Secret Manager)
- `RECAPTCHA_SECRET` - reCAPTCHA secret (from Secret Manager)
- `RECAPTCHA_INVISIBLE` - Use invisible reCAPTCHA (true/false)

#### Domain Blocking
- `BLOCKDOMAINS_SLACK_LIST` - Path to blocklist file or comma-separated domains
  - Use `file:///blockdomains.txt` to read from the included file

### Local Development

1. **Build the Docker image:**
   ```bash
   docker build -t inviterbot .
   ```

2. **Run locally:**
   ```bash
   docker run -p 3000:3000 \
     -e SLACK_SUBDOMAIN=your-workspace \
     -e SLACK_API_TOKEN=your-token \
     -e RECAPTCHA_SITEKEY=your-sitekey \
     -e RECAPTCHA_SECRET=your-secret \
     inviterbot
   ```

3. **Or run with npm:**
   ```bash
   npm install
   npm run build
   SLACK_SUBDOMAIN=your-workspace SLACK_API_TOKEN=your-token npm start
   ```

### Health Checks

The application exposes a `/data` endpoint that returns the current Slack user count. Cloud Run uses a TCP health check on port 3000.

### Notes

- The container runs as a non-root user (`appuser`) for security
- Production dependencies have 0 vulnerabilities
- Min instances: 1 (no cold starts)
- Max instances: 100 (auto-scaling)
- Resources: 1 CPU / 512Mi memory
