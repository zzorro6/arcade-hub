# Third-Party License & Asset Inventory

Prepared for legal review. Every game shipped to players is listed with its
code provenance, license, bundled assets, and any remaining external requests.

## Active games (paid play)

| Game (display) | Internal ID | Upstream code | License | Assets | External requests |
|---|---|---|---|---|---|
| Pro Golf | `pro-golf` | Adapted from `jackiedeng0/browser-golf-game` @ `92a3954` | MIT — `games/golf-3d/LICENSE`, `THREE-LICENSE` | Generated at runtime (no art files) | None — built `dist/` bundle only |
| Prime Shot | `prime-shot` | Original code | N/A (ours) | Generated at runtime | None — Three.js r160 vendored at `vendor/` (MIT, `three.LICENSE`) |
| Marsh Hunt | `kill-the-bird` | `RickyKleinhempel/killthebird` | MIT — `KILLTHEBIRD-LICENSE` | MIT models (generated) + CC0 audio, inventoried in `assets/ASSET-LICENSES.md` | None |
| Paper Glide | `paper-glide` | `kcq101/Paper-Plane` | MIT — `PAPER-PLANE-LICENSE` | Painted in-code; Three.js r128 vendored (MIT) | None |
| Midnight Bowling | `midnight-bowling` | Original code | N/A (ours) | Generated at runtime | None — Three.js r160 vendored at `vendor/` (MIT, `three.LICENSE`) |
| Metro Rush | `velocity-run` | `ALEXalesha/RailRunner` | MIT — `games/velocity-run/railrunner/LICENSE` | Bundled with upstream repo; Three.js vendored (`vendor/three.LICENSE`) | None |
| Street Drift | `rainline` | `marginsystems/rainline` | MIT — `games/rainline/LICENSE` | CC0 / CC BY 4.0 / project-made, inventoried in `ASSETS.md` | None — built `dist/` bundle only |

## Hub and platform pages

- `index.html` — loads Google Fonts (Inter, Orbitron) and `@supabase/supabase-js`
  from unpkg. Fonts and client library only; no game code.
- `admin.html`, `verify.html` — load `@supabase/supabase-js` from jsdelivr.
- Supabase project `wokarixqtacrqkupudom` receives gameplay and account data;
  `chyhilxjcjjzeragkkoq` hosts the Bitcoin checkout edge function.

## Retired / inactive content (still in the repo)

- `night-shift`, `neon-drone`, `avoid-germs`, `flappy-race`, `geometry-rush`,
  `color-rush`, `speed-minesweeper`, `speed-dash` race tables, `pro-golf`
  (old flat version) — present in the codebase but not in the active catalog.
  `neon-drone` and `night-shift` still reference CDN scripts/fonts; they are
  unreachable from the UI and the cash-match allowlist rejects them.

## Third-party services

- **Supabase** — auth, database, RPC settlement.
- **Bitcoin checkout provider** — edge function `create-btc-checkout`
  (hosted Supabase function) + Lightning invoices for withdrawals.
- **Google Fonts / jsdelivr / unpkg** — fonts and the Supabase JS client on
  hub pages only (not inside any paid game iframe).

## Notes for counsel

- All adapted games are MIT-licensed; notices and attribution are preserved
  in the files listed above.
- Audio in Marsh Hunt is CC0 (public domain) — no attribution legally
  required, documented anyway in `ASSET-LICENSES.md`.
- Rainline media is CC0 or CC BY 4.0 per `games/rainline/ASSETS.md`.
- No game art, music, or fonts are pulled from Splice, Mixamo, or any source
  that forbids redistribution.
- The remaining CDN usage on hub pages (fonts, Supabase client) sends player
  IP addresses to Google/unpkg/jsdelivr — worth disclosing in the privacy
  policy.
