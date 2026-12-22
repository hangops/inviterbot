# Deployment Guide

## For admins: change or pause the invite link

Slack's free plan has no invite API, so the signup page sends people to a
shared invite link once they have agreed to the Code of Conduct and passed the
captcha. A shared link lasts 30 days or 400 joins, whichever comes first.

The link lives in the Secret Manager secret `inviterbot-invite-url`. The bot
reads the newest version about once a minute, so **no redeploy is needed**.

**Change the link** (when it expires, hits 400 joins, or has leaked):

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
