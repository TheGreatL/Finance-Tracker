# TikTok AVP Branding Intro & Feature Updates Design Specification

**Created:** 2026-11-17 11:14 (Local Time)

## 1. Overview & Objective

Enhance the 35-second rapid-fire TikTok AVP to:

1. **Eliminate the Blank Start:** Place the official App Logo and App Name ("Finance Tracker") immediately at the start of the video with 100% opacity at frame 0. This gives the video an instant visual hook and a branded, attractive thumbnail for TikTok / social video players.
2. **Incorporate Recent Feature Fixes:** Update the callouts and badges to showcase the newly implemented app features (Partial Payday Settlement breakdown & one-time job status tracking, Auto-Healing Loan settlement, and sidebar cleanup).

---

## 2. Intro Branding Hook Architecture

- **Problem:** Previously, all entrance animations used spring progress starting at 0, leaving Frame 0 (and the initial ~0.3s) as an empty dark green background.
- **Solution:**
    - Introduce an **Intro Brand Hook** in Scene 1 that is **100% visible at Frame 0**:
        - **App Logo:** `app-icon.png` in a sleek squircle (140×140px) with green ambient glow (`rgba(187, 213, 131, 0.3)`).
        - **App Name:** `Finance Tracker` (52px, font-weight 900, `#FFFFFF`).
        - **Tagline Badge:** `100% OFFLINE • PH MONEY TRACKER` (`#BBD583`, pill background).
        - **Trust Pill:** `Private • Zero Cloud Leaks • Philippine Built`.
    - **Motion Timeline in Scene 1 (Frames 0 – 105):**
        - **Frames 0 – 30 (0.0s – 1.0s):** Full-focus centered branding hero card. Guaranteed 100% opacity at Frame 0.
        - **Frames 30 – 45 (1.0s – 1.5s):** Smoothly transitions / translates up into the top brand header while the phone mockup and `₱197,041.00 Net Worth` card glide into focus.
        - **Frames 45 – 105 (1.5s – 3.5s):** Full dashboard feature display with real-time cashflow badge and atomic transaction callout.

---

## 3. Feature Callout Updates

### A. Scene 5: Salary Streams

- **New Feature Added in Codebase:** Commits `67e8814`, `4c8e560`, `ee78440`: Partial payment breakdown & settlement UI in `RecordPaydayModal`, one-time income history retention, and settled badges.
- **Updated Callouts:**
    - Header Badge: `SALARY & PAYROLL` ➔ `PARTIAL PAYDAY SETTLEMENTS`
    - Subtitle: `Track cutoffs, partial payouts & automated one-time job settlements`
    - Callout Card: `PARTIAL PAYOUT BREAKDOWN` with `₱15,700 Deposited • ₱15,700 Remaining` and `● SETTLED BADGE`.

### B. Scene 7: Loans & Cashback

- **New Feature Added in Codebase:** Commit `2dbd321`: Auto-healing loan status when balance reaches zero and cleaner partial due logic.
- **Updated Callouts:**
    - Header Badge: `AUTO-HEALING LOAN TRACKER`
    - Subtitle: `Auto-heals status upon full settlement • Track utang & early payoff rebates`
    - Callout Card: Highlights auto-healing debt resolution + `₱680.00 Early Settlement Rebate`.

### C. Scene 2: Sidebar Privacy

- **New Feature Added in Codebase:** Commits `da6ecac`, `3dfd4e4`, `da49b15`: Removed redundant time format link and added in-app seed demo data button.
- **Updated Callouts:**
    - Badge: `100% ON-DEVICE PRIVACY`
    - Subtitle: `Encrypted local SQLite storage • In-app demo seed • Zero cloud linking`

---

## 4. Verification & Output

- **Unit Tests:** Ensure all 8 unit tests in `apps/avp/tests/` pass with zero errors.
- **Typecheck:** Zero TypeScript errors in `@finance-tracker/avp`.
- **Render Output:** Re-render `apps/avp/out/finance-tracker-tiktok-avp.mp4` (35.0s, 1080×1920, 30fps).
- **Preview Frame 0:** Extract a preview at `t = 0.0s` (`intro-hook-frame0.png`) to verify frame 0 is fully branded.
