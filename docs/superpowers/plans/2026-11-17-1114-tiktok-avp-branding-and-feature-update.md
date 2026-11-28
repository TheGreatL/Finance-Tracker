# TikTok AVP Branding Intro & Feature Updates Implementation Plan

**Created:** 2026-11-17 11:14 (Local Time)

## Goal

Add the official App Logo and Name intro hook at Frame 0 to prevent the blank start, update callouts for recently fixed features (Partial Payday Settlements, Auto-Healing Loans, Clean Sidebar), and re-render the final 35.0s MP4 deliverable.

---

## Tasks

### 1. Build Intro Brand Hook in Scene 1

- Copy `app-icon.png` from mobile assets into `apps/avp/public/app-icon.png` (already copied).
- Create `apps/avp/src/components/IntroBrandHook.tsx`:
    - Renders the App Icon, "Finance Tracker", and brand tagline.
    - Guaranteed 100% opacity at Frame 0 (no spring delay on base visibility).
    - Smoothly morphs from centered intro hero (frames 0–30) into the top header (frames 30–45).
- Integrate `IntroBrandHook` into `Scene1Dashboard.tsx`.
- Update `TikTokAVP.tsx` progress bar to use `AVP_CONFIG.durationInFrames`.

### 2. Update Feature Callouts Across Scenes

- `apps/avp/src/constants/timeline.ts`:
    - Update Scene 5 title/subtitle to emphasize Partial Payday Settlements.
    - Update Scene 7 subtitle to emphasize Auto-Healing Loan status.
    - Update Scene 2 subtitle to mention in-app demo seed.
- `apps/avp/src/scenes/Scene5SalaryStreams.tsx`:
    - Add partial payout breakdown (`₱15,700 Deposited • ₱15,700 Remaining`) and settled badge callout.
- `apps/avp/src/scenes/Scene7LoansCashback.tsx`:
    - Update loan callout to highlight auto-healing settlement status on zero balance.
- `apps/avp/src/scenes/Scene2SidebarPrivacy.tsx`:
    - Mention in-app demo data seeding.

### 3. Automated Tests & Typecheck

- Update any timeline unit test expectations if titles/badges were modified.
- Run `npx vitest run --dir apps/avp/tests`.
- Run `npm run typecheck --workspace=@finance-tracker/avp`.

### 4. Render & Verify Output

- Render video via `npm run build:video --workspace=@finance-tracker/avp` with `BypassSandbox: true`.
- Run `ffprobe` to verify 1080×1920, 30fps, 35.0s duration.
- Extract `intro-hook-frame0.png` at 0.0s and updated scene previews via `extract-previews.ts`.
- Deliver updated video to user.
