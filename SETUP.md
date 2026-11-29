# Baby Tracker setup

## 1. Put it online (GitHub Pages)
1. On GitHub, the repo `Baby` holds these files.
2. Repo **Settings → Pages** → Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)** → Save.
3. After a minute it's live at `https://tylerhinton65-source.github.io/Baby/`.

## 2. Make the private data repo + token (GitHub sync) — about 5 minutes
1. GitHub → **+ → New repository**. Name: `baby-data`. Choose **Private**. Check **Add a README**. Create.
2. Profile photo → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - Name: `Baby app`. Expiration: the longest option offered (set a reminder to renew if it has one).
   - Repository access: **Only select repositories → baby-data**.
   - Permissions → Repository permissions → **Contents: Read and write**.
   - Generate, then **copy the token right away** (GitHub only shows it once). It starts with `github_pat_`.
3. Keep the token private — anyone with it can edit the baby data repo (nothing else).

## 3. Each phone
1. Open the GitHub Pages link in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open the app → **Settings → Set up sync** → **GitHub** → repo `tylerhinton65-source/baby-data` + paste the token → **Connect**.
4. Settings → "Your name" → `Tyler` or `Lauren`, so the log shows who did what.

On the first phone, add Caleb, then connect sync. On the second phone, tap **Set up sync** on the welcome screen instead of adding him again — he'll come over.

## Notes
- Works with no signal; changes upload when you're back online (the dot top-right: green = synced, orange = waiting, red = problem).
- The data lives in the private `baby-data` repo (one file per month). The public app repo has no personal data in it.
- If sync shows a token error, the token expired: make a new one (step 2) and paste it in Settings → Sync → Edit on both phones.

## Optional: Supabase instead of GitHub
The app can also sync through a free Supabase database (Settings → Set up sync → Supabase):
1. supabase.com → New project. SQL Editor → paste `supabase-setup.sql` → Run.
2. Authentication → Users → Add user (family email + password, Auto Confirm). Turn off "Allow new users to sign up".
3. Project Settings → API Keys: copy the Project URL and Publishable key into the app.
A free Supabase project pauses after about a week with no use; hit Restore in its dashboard if that happens.
- Settings → Backup → Export saves a full copy any time.
