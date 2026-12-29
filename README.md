# Codeforces Companion

A single-page web app that keeps a TODO list of Codeforces problems for you and for the people you follow. It reads the public Codeforces API, files every submission as solved or not solved, and turns the unsolved pile into a list you can actually work through.

There is no backend, no sign-up, and nothing leaves your device.

## What it does

- **Your TODO.** Every problem you submitted and never got accepted, with its rating and tags, easiest first.
- **A list per followed handle**, with two tabs: what they solved that you have not, and what they tried and did not solve, so you can pick up where they got stuck.
- **A general list** for problems you want to keep by hand, separate from the automatic ones.
- **Live refresh** every 60 seconds while the page is open, so a new submission appears without reloading.

## How it works

For your handle and every handle you follow, the app calls `user.status` on the public Codeforces API. Each submission is filed by its verdict: `OK` means solved, any other verdict means not solved yet. Problems are keyed by contest id and index, so one problem is never counted twice. The first sync pulls your full history; after that the app asks only for the newest submissions and falls back to a full pull when it has to. Requests are spaced at least two seconds apart to stay inside Codeforces' rate limit. Every list is sorted by rating, and each row links straight to the problem.

## Your data

There is no server and no account. Everything stays on your own device.

- Chrome or Edge on a computer: pick a JSON file once and the app saves there. If the browser asks again, choose "Allow on every visit".
- Other browsers and phones: data lives in the browser's storage; use Export and Import to move it between devices.
- Clearing browser data does not delete a file you saved; reopen it with "Open my existing file".

## Running it

Hosted at https://ahmedabass4801-glitch.github.io/cf-companion/

Any static host works for your own copy: put the five files in one folder and serve it.

## Files

- `index.html`: page shell and navigation
- `app.js`: Codeforces API calls, the solved/not-solved split, and the views
- `style.css`: styling
- `icon.png`: app icon
