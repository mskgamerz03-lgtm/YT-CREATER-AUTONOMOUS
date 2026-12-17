# TinyTales Studio

A parent-first planning dashboard and free-first automation for Hindi kids'
2D cartoon Shorts. It includes a static PWA, Supabase email sign-in and private
draft sync, a scheduled Gemini story/video workflow, YouTube publishing, and a
weekly YouTube Analytics report.

## What it does

- Saves drafts in the browser; optionally syncs them between devices after
  Supabase email sign-in.
- Runs `.github/workflows/daily-shorts.yml` every day at **12:00 UTC**. It
  requests an original Hindi story from Gemini, renders three simple illustrated
  scenes with Hindi text-to-speech, runs keyword/schema checks, and uploads a
  public Short marked **Made for Kids**. It skips a date already recorded as
  published. If a network failure leaves the upload result uncertain, it stops
  and requires you to check YouTube before retrying.
- Runs `.github/workflows/weekly-report.yml` every Monday at **09:00 UTC** and
  stores the preceding seven days of YouTube Analytics in Supabase.
- Shows the latest channel-report metrics in the signed-in dashboard.

Daily publishing is automatic once configured, as requested. The generated
story is not sent to a human approval queue. Automated content checks are
best-effort safeguards, not a guarantee that every generated story is suitable;
check the channel and uploaded videos regularly. The workflow currently creates
simple still-scene cartoons with narrated captions, not advanced character
animation. It generates imaginative stories, not fact videos.

## Setup

### 1. Create Supabase tables and account

1. Create a Supabase project and run [`supabase/schema.sql`](supabase/schema.sql)
   in its SQL editor.
2. In **Authentication → Providers**, enable email sign-in. Set the site URL and
   allowed redirect URLs for your hosted site (and `http://localhost:8000` for
   local development).
3. In the dashboard's **Connect account** dialog, enter the project URL and
   **public anon/publishable key**, then request a magic link. Never enter a
   service-role key in the browser.
4. After signing in, find your user UUID under **Authentication → Users**. Use
   this UUID as `SUPABASE_OWNER_USER_ID` for the scheduled reports and upload
   status shown in your dashboard.

Draft rows are protected by row-level security so a signed-in user can access
only their own drafts. The GitHub Actions service-role key bypasses RLS and must
be kept only in GitHub Actions secrets.

### 2. Configure Google and Gemini

1. Create a Google Cloud project, enable **YouTube Data API v3** and
   **YouTube Analytics API**, and configure OAuth consent for your channel.
2. Create OAuth credentials and authorize the channel with these scopes:
   `https://www.googleapis.com/auth/youtube.upload`,
   `https://www.googleapis.com/auth/youtube.readonly`, and
   `https://www.googleapis.com/auth/yt-analytics.readonly`.
3. Obtain a refresh token for that account using a trusted local OAuth flow. Do
   not paste it in issues, chats, the repository, or browser settings. One
   option is to run `python3 scripts/get_youtube_refresh_token.py` locally with
   a Google **Desktop app** OAuth client; the script uses PKCE and does not
   write credentials to disk.
4. Create a Gemini API key. The workflow uses the Gemini free tier where
   available; quotas, model access, and free-tier terms can change. There is no
   paid fallback.

YouTube API projects that have not completed Google's required audit may be
restricted from publishing public videos. Google OAuth consent/testing status,
account eligibility, API quota, and channel settings can also prevent uploads
or reports; the workflow reports an error instead of bypassing those limits.
If a daily job remains `uploading`, inspect the YouTube channel before retrying.
If the video exists, set that `shorts_jobs` row to `published` and record its
video ID in Supabase; only set it to `failed` when you have confirmed no video
was created.

### 3. Add repository Actions secrets

In **Repository → Settings → Secrets and variables → Actions**, add:

| Secret | Value |
| --- | --- |
| `GEMINI_API_KEY` | Gemini API key |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key; Actions only |
| `SUPABASE_OWNER_USER_ID` | UUID of the account that owns this channel |
| `YOUTUBE_CLIENT_ID` | Google OAuth client ID |
| `YOUTUBE_CLIENT_SECRET` | Google OAuth client secret |
| `YOUTUBE_REFRESH_TOKEN` | Channel owner's OAuth refresh token |

Optionally set the Actions variable `GEMINI_MODEL` to a Gemini model enabled for
your API key. Never commit credentials. Since this repository is public, only
source code and public Supabase configuration belong here.

Enable GitHub Actions for the repository. Schedules use UTC. Scheduled jobs do
not run until the secrets, Supabase schema, OAuth consent, channel, and API
access are correctly configured. The jobs are intentionally gated while
`AUTOMATION_ENABLED` is unset. After all of the above is configured, add the
Actions **repository variable** `AUTOMATION_ENABLED` with value `true`; that
activates both schedules, including public daily publishing. A first manual run
is available from the Actions tab after setup.

### 4. Host and open the web app

For local use:

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. To use on Android or sync across devices, host the
static files over HTTPS (for example, GitHub Pages from the `main` branch root),
then add that exact site URL to Supabase's allowed auth redirect URLs. Install
the site from the Android browser menu to use it as a PWA.

## Local checks

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests
node --check app.js
```

The automation runners install FFmpeg, espeak-ng and Hindi fonts themselves.
