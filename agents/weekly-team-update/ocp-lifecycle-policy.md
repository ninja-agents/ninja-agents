# OCP Lifecycle Policy — Snapshot 2026-12-17

Source of truth for `backport.*.supported_versions` in the gitignored
`agents/weekly-team-update/data/team-config.json`. Backport targets must
follow this document. See [Configuration](#configuration) below.

## Sources

- [Red Hat OpenShift Life Cycle Dates](https://access.redhat.com/support/policy/updates/openshift) (OCP GA / Full support ends / Maintenance ends / EUS)
- [Red Hat OpenShift Operators Life Cycle Dates](https://access.redhat.com/support/policy/updates/openshift_operators) (Platform Aligned Operators — OpenShift Virtualization and others)
- Snapshot date: **2026-12-17**

## Phase Meanings

- **Full Support** — security errata as available; urgent and selected high-priority RHBAs as available; other fixes via periodic updates; customers must be on the latest z-stream release.
- **Maintenance Support** — security errata as available; urgent/high-priority RHBAs may be released; other RHBA/RHEA at Red Hat's discretion, not to be expected.
- **Extended Support (ELC)** — optional phase after Maintenance, up to 36 extra months (60 months from GA total); provides technical support, security backports meeting standard errata criteria, and urgent-priority bug fixes.

## Phase by Version as of 2026-12-17

| Phase               | Versions                                  |
| ------------------- | ----------------------------------------- |
| Full Support        | 5.0, 4.22, 4.23 (upcoming)                |
| Maintenance Support | 4.21, 4.20 (until 2027-04-21)             |
| Extended Support    | 4.18, 4.16, 4.14, 4.12 (until 2027-01-17) |

4.19 left Maintenance support on **2026-12-17** (maintenance end 2026-12-17) and is no longer supported.

## OCP Table (GA / Full Support Ends / Maintenance Ends / EUS T1 / T2 / T3)

| Minor | GA         | Full Support Ends | Maintenance Ends | EUS T1     | EUS T2     | EUS T3     |
| ----- | ---------- | ----------------- | ---------------- | ---------- | ---------- | ---------- |
| 5.0   | 2026-11-03 | 2027-11-30        | 2028-11-30       | N/A        | —          | —          |
| 4.22  | 2026-06-09 | 2026-12-31        | 2027-12-31       | 2028-06-30 | 2029-06-30 | N/A        |
| 4.21  | 2026-02-03 | 2026-09-09        | 2027-08-03       | N/A        | —          | —          |
| 4.20  | 2025-10-21 | 2026-05-03        | 2027-04-21       | 2027-10-21 | 2028-10-21 | N/A        |
| 4.19  | 2025-06-17 | 2026-01-21        | 2026-12-17       | N/A        | —          | —          |
| 4.18  | 2025-02-25 | 2025-09-17        | 2026-08-25       | 2027-02-25 | 2028-02-25 | N/A        |
| 4.16  | 2024-06-27 | 2025-01-01        | 2025-12-27       | 2026-06-27 | 2027-06-27 | N/A        |
| 4.14  | 2023-10-31 | 2024-05-27        | 2025-05-01       | 2025-10-31 | 2026-10-31 | 2027-10-31 |
| 4.12  | 2023-01-17 | 2023-08-17        | 2024-07-17       | 2025-01-17 | 2026-01-17 | 2027-01-17 |

## OpenShift Virtualization (Platform Aligned Operators)

Latest: **5.0**. Aligned with OCP minors; the GA table on the operators page differs by days from the OCP page — both are recorded here, OCP table governs OCP minors.

| Minor | GA         | Full Support Ends | Maintenance Ends | EUS T1     | EUS T2     | EUS T3     |
| ----- | ---------- | ----------------- | ---------------- | ---------- | ---------- | ---------- |
| 5.0   | 2026-11-03 | 2027-11-30        | 2028-11-30       | —          | —          | —          |
| 4.22  | 2026-06-16 | 2026-12-31        | 2027-12-31       | 2028-06-30 | 2029-06-30 | —          |
| 4.21  | 2026-02-12 | 2026-09-09        | 2027-08-03       | —          | —          | —          |
| 4.20  | 2025-10-21 | 2026-05-03        | 2027-04-21       | 2027-10-21 | 2028-10-21 | —          |
| 4.19  | 2025-06-17 | 2026-01-21        | 2026-12-17       | —          | —          | —          |
| 4.18  | 2025-02-25 | 2025-09-17        | 2026-08-25       | 2027-02-25 | 2028-02-25 | —          |
| 4.16  | 2024-07-09 | 2025-01-15        | 2026-01-09       | 2026-07-09 | 2027-07-09 | —          |
| 4.14  | 2023-11-08 | 2024-05-28        | 2025-05-01       | 2025-10-31 | 2026-10-31 | 2027-10-31 |
| 4.12  | 2023-01-24 | 2023-08-17        | 2024-07-24       | 2025-01-24 | 2026-01-24 | 2027-01-17 |

Estimated cadence: **4 months** between minors.

## Configuration

### Backport Rule for This Repo

Backport targets for OCPBUGS/CNV/CONSOLE are the **Full + Maintenance minors only**:

```
4.20.z, 4.21.z, 4.22.z, 4.23.z, 5.0.z
```

- Extended-support minors (4.18, 4.16, 4.14, 4.12) are intentionally excluded — urgent/security fixes only, handled outside the weekly report.
- Drop a minor from `supported_versions` the day its Maintenance ends.
- Add a minor when it GAs / enters Full Support.
- MTV (`2.11.z`, `2.12.z`) is a separate product line and is unaffected.

### Where It Lives

`backport.<PREFIX>.supported_versions` in gitignored `agents/weekly-team-update/data/team-config.json`, read by `scripts/generate-weekly-report.ts` and `scripts/finalize-report.ts`. No code change is needed when updating targets — edit the config.
