# PROJECT_STATUS.md

> **⚠️ CORRECTION NOTE — 2026-11-29 audit:** most of this file describes the
> project as it was in early development and is now stale. Phase 1–10
> registers, the Clerk/QM/Commander modules listed below as "Pending", and
> the collections listed as "Planned" all exist and are routed in
> `src/App.tsx` (61 routes). The live version is `v2.6.0 · RelID Relegation`
> (Sidebar), not `v0.1 Alpha`. The file is kept for history; see
> `~/workspace/projects/Fcoy-analysis/ANALYSIS.md` (Nov 2026 audit) for the
> current state. Only the sections marked "Corrected 2026-11-29" below were
> updated; the rest is the original stale text.

# BSF TRAINING COMMAND ERP

Last Updated: 2026 (stale — see correction note above)

---

# PROJECT STATUS

Current Phase:

Phase 1–10 (registers built and routed — see correction note; the "Phase 1
IN PROGRESS" status below is stale)

Core System Development

Status:

BUILT — see correction note (remaining known gaps per the 2026-11-29 audit:
Ustad dashboard is still a placeholder; subscription enforcement is
client-side only; backup system is dead code)

---

# PROJECT OVERVIEW

Company Type:

Single Company Deployment

Example:

F Coy

Architecture:

Each Company Independent

No Data Sharing Between Companies

Technology:

React

TypeScript

Tailwind CSS

Firebase

Firestore

Firebase Authentication

Firebase Storage

---

# COMPLETED

## Project Planning

✔ ERP Architecture Defined

✔ User Roles Defined

✔ Firebase Selected

✔ Single Company Model Finalized

✔ Dynamic Inventory Model Finalized

✔ Dynamic Recovery Model Finalized

✔ Dynamic Expense Model Finalized

---

## Firebase

✔ Firebase Project Created

✔ Firebase Authentication Setup

✔ Firestore Connected

✔ Environment Variables Configured

---

## Authentication

✔ Login System

✔ Role Based Access Design

✔ User Structure Finalized

Roles:

Company Commander

Quarter Master

Clerk

Ustad

---

## UI

✔ Main Layout

✔ Sidebar

✔ Dashboard UI

✔ Commander Dashboard UI

✔ Quarter Master Dashboard UI

✔ Clerk Dashboard UI

✔ Ustad Dashboard UI

✔ Inventory Screens UI

✔ Finance Screens UI

✔ Settings UI

---

# CURRENTLY IN DEVELOPMENT

## Clerk Module

Status:

COMPLETED (Corrected 2026-11-29 — the "Pending" items below all exist and
are routed in `src/App.tsx`)

Completed:

Batch Creation (`/batches`)

Trainee CRUD (`/trainee-management`, `/profile`)

Document Verification (`/documents`)

Weekly Program (`/weekly-program`)

Hospital Records (`/medical-register`)

Leave Records (`/leave-management`, `/staff-leave`)

Detailed Ustad Records (staff module, `/staff` and related routes)

---

## Quarter Master Module

Status:

COMPLETED (Corrected 2026-11-29 — the "Pending" items below all exist and
are routed in `src/App.tsx`)

Completed:

Item Master Basic

Inventory List Basic

Inventory Transactions (`/inventory`)

Issue Records (`/issue-kit`)

Recovery System (fund screens)

Expense System (fund screens)

Fund System (4 funds: Mess / Training / General / Company Assets)

Bill Upload System (`/bills` storage path + bill upload widget)

Reports (`/reports`)

---

## Commander Module

Status:

PARTIAL (Corrected 2026-11-29 — Reports, User Management and Monitoring
below all exist and are routed; only Analytics has no dedicated screen)

Completed:

Dashboard UI

Reports (`/reports`)

User Management (`/users`)

Monitoring Screens (`/company-monitor`, `/mismatch-dashboard`, `/audit-log`)

Pending:

Analytics (no dedicated analytics screen)

---

# NEXT PRIORITY

> Corrected 2026-11-29: the priorities below are stale — the Clerk module,
> inventory issue system, recovery system and expense system are all built
> (see module sections above). Current priorities per the Nov 2026 audit:
> Ustad dashboard build, server-side subscription enforcement, backup
> wiring + restore, trainee uid↔chest scoping, AI confirmation handshake.

Priority 1

Complete Clerk Module

Reason:

All other modules depend on trainee data.

---

Priority 2

Complete Inventory Issue System

Reason:

Links Trainees and Inventory.

---

Priority 3

Complete Recovery System

Reason:

Links Trainees and Finance.

---

Priority 4

Complete Expense System

Reason:

Creates Actual Fund Management.

---

# DATABASE COLLECTIONS

> Corrected 2026-11-29: `firestore.rules` has 78 `match` blocks covering 75
> top-level collections (plus the `databases` wrapper and the `sizes`
> subcollection match). The 3-collection list below is stale; the "Planned"
> collections below all exist as rules. See `AUDIT_03_FIREBASE_ARCHITECTURE.md`
> for the full list (itself corrected 2026-11-29).

Current Collections (examples — full list in firestore.rules)

users

trainees

item_master

issue_records

recoveries

collections

expenses

fund_transfers

weeklyPrograms

batches

subscription

inspections

findings

… (75 top-level collections in total)

---

# IMPORTANT BUSINESS RULES

Rule 1

Chest Number is the primary identity.

Every module must connect through Chest Number.

---

Rule 2

No hardcoded items.

All inventory items must be dynamic.

---

Rule 3

No hardcoded recoveries.

All recoveries must be dynamic.

---

Rule 4

No hardcoded expenses.

All expenses must be dynamic.

---

Rule 5

Commander is highest authority.

Commander can access all modules.

---

Rule 6

Quarter Master manages:

Inventory

Issue System

Recoveries

Expenses

Funds

---

Rule 7

Clerk manages:

Trainees

Documents

Weekly Program

Hospital Records

Leave Records

---

Rule 8

Ustad manages:

Training Information Only

---

# CURRENT BOTTLENECK

Main Development Blocker:

Quarter Master Finance Workflow

Pending Decisions:

Recovery Flow

Fund Flow

Expense Flow

Balance Calculation Flow

---

# IMMEDIATE NEXT TASK

Complete Clerk Module First

Then:

Inventory Issue System

Then:

Recovery System

Then:

Expense System

Then:

Commander Monitoring

---

# VERSION

Project Version:

v2.6.0 · RelID Relegation (Sidebar, `src/components/layout/Sidebar.tsx`) —
the `v0.1 Alpha` label below is stale (Corrected 2026-11-29)

Status:

Internal Development

Not Production Ready

---

END OF FILE
