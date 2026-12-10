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
3. Open the app → **Settings → Set up sync** → repo `tylerhinton65-source/baby-data` + paste the token → **Connect**.
4. Settings → "Your name" → `Tyler` or `Lauren`, so the log shows who did what.

On the first phone, add Caleb, then connect sync. On the second phone, tap **Set up sync** on the welcome screen instead of adding him again — he'll come over.

## Friends using Sprout (same repo, separate kids)
Friends can share the `baby-data` repo and token. Each family picks a **family code** (their last name, like `smiths`) in Set up sync; their data saves under `families/<code>/` and they only see their own kids. The code box starts as `hinton`, which is Tyler & Lauren (their files stay at the top of the repo), so other families change it to their own.
1. Send them the app link, the repo name and the token, plus their family code.
2. They Add to Home Screen, open it, and tap **Set up sync** (not Start tracking) → fill in all three → **Connect**.
3. They can add their kid in Settings → Add child after connecting.
Everyone shares one token: if it ever leaks, make a new one and send it to every family.

## Notes
- Works with no signal; changes upload when you're back online (the dot top-right: green = synced, orange = waiting, red = problem).
- The data lives in the private `baby-data` repo (one file per month). The public app repo has no personal data in it.
- If sync shows a token error, the token expired: make a new one (step 2) and paste it in Settings → Sync → Edit on both phones.
- Settings → Backup → Export saves a full copy any time.
