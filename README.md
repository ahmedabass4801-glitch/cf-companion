# Codeforces Companion

A single-page upsolve list and problem tracker for Codeforces, for you and for the handles you follow. It reads the public Codeforces API, files every submission as solved or not solved, and turns the problems you never solved into a list you can work through, with the rating and tags of each one. It also keeps your solved problems history and shows what the people you follow solved or got stuck on, which makes it a simple tracker for competitive programming and ICPC training.

بالعربي: لستة upsolve فيها كل مسألة جربتها على كودفورسيس ومعرفتهاش، مرتبة بالريتنج والتاجز، مع تاريخ حلولك، والمسائل اللي الحسابات اللي بتتابعها حلوها أو اتلخبطوا فيها. مفيش تسجيل ولا سيرفر.

Live at **https://ahmedabass4801-glitch.github.io/cf-companion/**. No backend, no sign-up, nothing leaves your device.

![The dashboard: the next unsolved problem, activity, solved by difficulty, and the handles you follow](screenshots/dashboard.png)

![The handles you follow, with the size of each of their two lists](screenshots/followed.png)

![Solved history, with a link to your accepted submission on every problem](screenshots/solved.png)

## What it does

- **Your TODO.** Every problem you submitted and never got accepted, with its rating and tags, easiest first.
- **A list per followed handle**, with two tabs: what they solved that you have not, and what they tried and did not solve, so you can pick up where they got stuck.
- **Open the solution.** Every solved problem, yours or theirs, links to the accepted submission on Codeforces, and later accepted passes sit behind a small count.
- **A general list** for problems you want to keep by hand, separate from the automatic ones.
- **Quiet syncing.** The page draws from the data saved on your device and only asks Codeforces when that data is more than ten minutes old, and only while the tab is in front. The header shows when it last synced, so nothing is fetched twice for opening the page again.

## How it works

For your handle and every handle you follow, the app calls `user.status` on the public Codeforces API. Each submission is filed by its verdict: `OK` means solved, any other verdict means not solved yet. Problems are keyed by contest id and index, so one problem is never counted twice. The first sync pulls your full history; after that the app asks only for the newest submissions and falls back to a full pull when it has to. Requests are spaced at least two seconds apart to stay inside Codeforces' rate limit, and after a failed call the app waits longer each time (twenty minutes at first, up to six hours) instead of retrying. A failure says what happened, offline or blocked or limited, rather than a bare "Failed to fetch". Every list is sorted by rating, and each row links straight to the problem.

## Your data

There is no server and no account. Everything stays on your own device.

- Chrome or Edge on a computer: pick a JSON file once and the app saves there. If the browser asks again, choose "Allow on every visit".
- Phones and browsers without the file picker: the same data is kept in the browser's own storage.
- Clearing browser data removes that copy; a JSON file you saved is untouched, reopen it with "Open my existing file".

## The Android app

The phone build is the same page, bundled inside an APK: `mobile.html` is the phone layout (bottom bar, one column, no sideways scrolling), `mobile.css` is the layout itself, and `mobile.js` only adds the bar's icons and short labels. Every list, filter and action is still `app.js`.

`android/` is a WebView shell around those files. The build copies `mobile.html`, `mobile.css`, `mobile.js`, `app.js`, `style.css` and `icon.png` into the APK's assets, so the app is never a fork of the site: a change to the site's code reaches the app on the next build. It serves them from `https://appassets.androidplatform.net/` so the phone's browser engine keeps the app's data between launches, and it opens with no network at all. There is no file to pick on a phone: `mobile-storage.js` removes the file pickers and keeps the data in the app's own store (IndexedDB, falling back to localStorage), so the app opens straight into it.

Download: https://github.com/ahmedabass4801-glitch/cf-companion/releases/latest

That is a debug build, signed with the Android debug key, so the phone asks once to allow installing from this source. Build it yourself with `gradle -p android assembleDebug` (JDK 17 and the Android SDK, platform 34).

## Running it

Hosted at https://ahmedabass4801-glitch.github.io/cf-companion/

Any static host works for your own copy: put the files in one folder and serve it.

## Files

- `index.html`: page shell, head metadata, and navigation
- `app.js`: Codeforces API calls, the solved/not-solved split, and the views
- `style.css`: styling
- `icon.png`: app icon
- `og-image.png`: the preview image a shared link shows
- `robots.txt`, `sitemap.xml`: crawl rules and the one page in the sitemap
- `screenshots/`: the images at the top of this file
