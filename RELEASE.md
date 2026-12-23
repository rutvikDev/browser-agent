# Smart Browser Assistant — Release Notes (`v2.0.0`)

**Product:** Smart Browser Assistant (Chrome Extension)  
**Version:** `2.0.0`  
**Release Date:** December 23, 2026

---

## Overview

Smart Browser Assistant `2.0.0` delivers automated **Templates & Scheduling** and **Utopia Guide** publishing workflows for managing daily model schedules, template creation, bulk post scheduling, and forum reply drafting.

---

## Features

### 1. Templates & Scheduling (`Schedules`)

The default workspace brings together daily schedule syncing, automated template preparation, and bulk post scheduling:

- **Model Schedule Sync & Template Preparation**
  - Connects to a configurable schedule API (with customizable URL, timezone defaulting to `America/New_York`, and optional Bearer token authentication) and checks automatically every day at `06:00` in the configured timezone.
  - Prepares Skipthegames templates from reference posts by rewriting ad copy while preserving exact rates, durations, contact details, links, and booking instructions, and cycling through 13 title styles.
  - Uses five verified cities per template. Both templates share the scheduled city and the two highest-ranked nearby cities. Template 1 gets nearby ranks 3 and 5, while Template 2 gets ranks 4 and 6. For a saved counterpart, the extension fills any overlapping exclusive slots with the next verified unused cities.
  - Uses a 100 km road-distance limit for nearby locations. When the mapping needs more cities, Ollama ranks catalog candidates by estimated market popularity before the extension checks the posting picker and applies the same template split.
  - Tries Westchester, New York first for Tarrytown. If the preferred posting city is unavailable, both templates promote the highest-ranked verified nearby city to the first slot and fill its vacated shared slot from the next available city. The split cities keep their original assignments.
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
