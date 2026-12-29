# Contributing

Issues and pull requests are welcome.

## Before you open a pull request

- Run `npm test` and `npm run build:public`. Both must pass.
- Test patterns must stay pixel-exact. If you change a test, say what changed on screen and why.
- Anything that flashes faster than 3 times a second needs `needs: ["flash"]` in its manifest, so it opens behind the photosensitivity warning.
- No media files in pull requests. Test media is built by `media/tools` from sources with a licence that allows it, and every file is listed in `media/LICENSES.json`.
- Don't copy other test tools' code, sprites or layouts. The motion tests use original shapes.

## Sign-off (DCO)

Every commit must be signed off, which certifies the [Developer Certificate of Origin 1.1](https://developercertificate.org/): you wrote the change, or otherwise have the right to submit it under the GPL-3.0.

```powershell
git commit -s -m "Fix the cadence clip timing"
```

This adds a line like `Signed-off-by: Your Name <you@example.com>` to the commit. Pull requests with unsigned commits can't be merged.

## Licence grant for contributions

By signing off a contribution you agree that:

1. It is licensed under the GNU General Public License v3.0 only, like the rest of the code (`LICENSE`).
2. You also grant Gamers' Generation a perpetual, worldwide, non-exclusive, royalty-free, irrevocable licence to use, copy, modify and distribute the contribution under any terms, including outside the GPL, in its own builds of the HPDL. That includes builds that are not public.

You keep the copyright in your contribution.

## Names and logos

Contributions don't change who owns the HPDL and GGXR names, the GG logo or the crown: see `TRADEMARKS.md`.
