# Smart Browser Assistant — Release Notes (`v1.0.0`)

**Product:** Smart Browser Assistant (Chrome Extension)  
**Version:** `1.0.0`  
**Release Date:** December 17, 2026

---

## Overview

Smart Browser Assistant `1.0.0` delivers automated **Templates & Scheduling** and **Utopia Guide** publishing workflows for managing daily model schedules, template creation, bulk post scheduling, and forum reply drafting.

---

## Features

### 1. Templates & Scheduling (`Schedules`)

The default workspace brings together daily schedule syncing, automated template preparation, and bulk post scheduling:

- **Model Schedule Sync & Template Preparation**
  - Connects to a configurable schedule API (with customizable URL, timezone defaulting to `America/New_York`, and optional Bearer token authentication) and checks automatically every day at `06:00` in the configured timezone.
  - Prepares Skipthegames templates from reference posts by rewriting ad copy while preserving exact rates, durations, contact details, links, and booking instructions, and cycling through 13 title styles.
  - Includes the scheduled city on both templates and splits verified nearby cities between them, with up to five cities per template. A new template skips nearby cities already used by its saved counterpart. The extension uses the location mapping first, validates cities against the posting picker, and searches the resolved state within a 60-minute drive when more coverage is needed.
  - Selects sequential numbered model photos from a linked local folder while automatically excluding private ID and verification files.

- **Bulk Post Scheduler**
  - Scans saved Skipthegames templates and filters them by **Never posted**, **Created on** date, and search query.
  - Opens up to **4 scheduling tabs** per template with up to **15 time slots per tab** (spanning `08:00`–`20:00` in 15-minute intervals), fills time slots, and publishes the scheduled posts.

- **Scheduled Workflows**
  - Shows scheduled runs (defaulting to today's view) along with run status, results, and cancellation controls.

### 2. Utopia Guide Automation (`Utopia Guide`)

- Scans contributed threads on Utopia Guide over a selectable history window (`1`, `2`, `3`, or `6` months), automatically skipping discussion threads.
- Drafts reply posts containing current model schedule blocks, rates, first-time client specials, and screening instructions.
- Uses on-device pose detection to verify and select front-facing model photos from the linked local photo folder before attaching them.
- Supports both manual **Draft Post** runs and configurable daily scheduled drafting at a chosen local time.
